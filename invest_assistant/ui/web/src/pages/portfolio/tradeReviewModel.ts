import type { AdjustAdviceItem, AdjustAdviceReport, AdjustAdviceReviews, MarketReviewRow, PositionChangeReviewDetail } from "../../types/api";
import { buildAdviceReviewGroups, directionEffect, riskExcess, type ReviewGroup, type ReviewRecord } from "./adviceReviewPresentation";
import { positionChangeToDateAmount } from "./positionChangeReviewAmounts";

export type ReviewView = "changes" | "signals" | "risks" | "market";
export type SourceFilterKey = "ai_advice" | "personal" | "other";
export type ReviewFilter = {
  view: ReviewView;
  source?: SourceFilterKey;
  direction?: string;
  status?: string;
  subset?: "counted" | "adopted";
};
export type ReviewSort = {
  field: "date" | "amount" | "toDate" | "five" | "twenty" | "impact" | "status";
  ascending: boolean;
};
export const defaultSort: ReviewSort = { field: "date", ascending: false };
export const statusLabels: Record<string, string> = {
  pending: "待评估", wrong: "错误", neutral: "持平", correct: "正确", hit: "命中", miss: "未命中", excluded: "不评估"
};
const statusOrder: Record<string, number> = { pending: 0, wrong: 1, miss: 1, neutral: 2, correct: 3, hit: 3, excluded: 4 };

export type ReviewEntry = {
  id: number;
  date: string;
  direction?: string | null;
  status: string;
  five?: number | null;
  twenty?: number | null;
  impact?: number | null;
  change?: PositionChangeReviewDetail;
  report?: AdjustAdviceReport;
  item?: AdjustAdviceItem;
  inclusion?: ReviewRecord["inclusion"];
  market?: MarketReviewRow;
};

export function matchesSourceFilter(row: PositionChangeReviewDetail, filter: SourceFilterKey) {
  const source = row.researcher_code || row.reason_type === "ai_advice" ? "ai_advice" : row.reason_type === "personal" ? "personal" : "other";
  return source === filter;
}

// 短期按查询范围缓存复盘快照，切换页签或回看已查范围时避免重复请求。
export function createSnapshotCache<T>(ttlMs = 60_000, maxEntries = 12) {
  const entries = new Map<string, { value: T; expiresAt: number }>();
  return {
    get(key: string, now = Date.now()): T | undefined {
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (now >= entry.expiresAt) {
        entries.delete(key);
        return undefined;
      }
      entries.delete(key);
      entries.set(key, entry);
      return entry.value;
    },
    set(key: string, value: T, now = Date.now()) {
      entries.delete(key);
      entries.set(key, { value, expiresAt: now + ttlMs });
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
    delete(key: string) {
      entries.delete(key);
    },
    clear() {
      entries.clear();
    }
  };
}

// 每次刷新生成独立缓存，跨范围补查按日期和研究员合并，失败后允许重试。
export function createLinkedReportLoader(fetchReports: (date: string, researcher?: string) => Promise<AdjustAdviceReviews>) {
  const requests = new Map<string, Promise<AdjustAdviceReport[]>>();
  return (date: string, researcher?: string) => {
    const key = `${date}:${researcher ?? ""}`;
    let request = requests.get(key);
    if (!request) {
      request = fetchReports(date, researcher).then((data) => data.reports).catch((error) => {
        requests.delete(key);
        throw error;
      });
      requests.set(key, request);
    }
    return request;
  };
}

export function buildReviewView(view: ReviewView, changes: PositionChangeReviewDetail[], advice: AdjustAdviceReviews): {
  entries: ReviewEntry[];
  groups: ReviewGroup[];
} {
  if (view === "changes") {
    const byItem = new Map(advice.reports.flatMap((report) => report.items.map((item) => [item.id, { report, item }] as const)));
    const entries = changes.map((change) => ({
      id: change.id, date: change.change_date, direction: change.action, status: change.verdict ?? "pending",
      five: change.effect_5d, twenty: change.effect_20d, impact: change.impact_20d, change,
      ...(change.advice_item_id != null ? byItem.get(change.advice_item_id) : undefined)
    }));
    return { entries, groups: [] };
  }
  if (view === "market") {
    const byId = new Map(advice.reports.map((report) => [report.id, report]));
    const entries = advice.market_review.rows.map((market) => ({
      id: market.advice_id, date: market.target_trade_date, direction: market.position_direction,
      status: !market.position_direction || market.position_direction === "hold" ? "excluded" : market.verdict ?? "pending",
      five: market.index_return_5d, twenty: market.index_return_20d, market, report: byId.get(market.advice_id)
    }));
    return { entries, groups: [] };
  }

  const signal = view === "signals";
  const { groups } = buildAdviceReviewGroups(advice, signal ? "signal" : "risk");
  const entries = groups.flatMap((group) => group.records.map(({ report, item, inclusion }) => ({
    id: item.id, date: report.target_trade_date, direction: item.action, report, item, inclusion,
    status: (signal ? item.verdict : item.risk_verdict) ?? "pending",
    five: signal && item.return_5d != null ? item.return_5d * (item.action === "reduce" ? -1 : 1) : item.return_5d,
    twenty: signal ? directionEffect(item) : item.return_20d,
    impact: signal ? undefined : riskExcess(item)
  })));
  return { entries, groups };
}

function sortValue(entry: ReviewEntry, field: ReviewSort["field"]) {
  if (field === "amount") return entry.change?.amount;
  if (field === "toDate") return entry.change && positionChangeToDateAmount(entry.change);
  if (field === "status") return statusOrder[entry.status];
  return entry[field];
}

export function selectReviewEntries(entries: ReviewEntry[], filter: ReviewFilter, sort: ReviewSort) {
  return entries.filter((row) => {
    if (filter.source && row.change && !matchesSourceFilter(row.change, filter.source)) return false;
    if (filter.direction && filter.direction !== row.direction) return false;
    if (filter.status && filter.status !== row.status) return false;
    if (filter.subset === "adopted") return row.item?.execution_status === "executed" || row.item?.execution_status === "partial";
    if (filter.subset === "counted") {
      // 截断时仅能识别近期已触价且已评估的记录，不能推断跨报告去重结果。
      return row.market ? row.market.counted && row.market.verdict != null : row.inclusion === "counted" || row.inclusion === "unknown";
    }
    return true;
  }).sort((a, b) => {
    const left = sortValue(a, sort.field);
    const right = sortValue(b, sort.field);
    if (left == null && right != null) return 1;
    if (right == null && left != null) return -1;
    if (left != null && right != null && left !== right) return (left < right ? -1 : 1) * (sort.ascending ? 1 : -1);
    const tie = a.date.localeCompare(b.date) || a.id - b.id;
    return sort.field === "date" && sort.ascending ? tie : -tie;
  });
}

export function nextSort(sort: ReviewSort, field: ReviewSort["field"]): ReviewSort {
  const ascending = field === "status";
  if (field !== sort.field) return { field, ascending };
  return ascending === sort.ascending ? { field, ascending: !ascending } : defaultSort;
}

export function changeEffectPoints(change: PositionChangeReviewDetail) {
  const points = [{ label: "成交日", value: 0 }];
  const days = change.to_date_days;
  if (change.effect_5d != null) points.push({ label: "5 日", value: change.effect_5d });
  if (change.effect_20d != null) points.push({ label: "20 日", value: change.effect_20d });
  if (change.effect_to_date != null && days != null && days > 0 &&
      !(days === 5 && change.effect_5d != null) && !(days === 20 && change.effect_20d != null)) {
    points.push({ label: days >= 60 ? "60 日" : `至今 · ${days} 日`, value: change.effect_to_date });
  }
  return points;
}
