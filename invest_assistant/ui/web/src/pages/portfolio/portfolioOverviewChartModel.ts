import type { PortfolioOverview, PortfolioOverviewAllocationRow, PortfolioValueSnapshot } from "../../types/api";

export type SnapshotRangeKey = "1m" | "3m" | "6m" | "year" | "all";

export const SNAPSHOT_RANGE_OPTIONS: { key: SnapshotRangeKey; label: string }[] = [
  { key: "1m", label: "近1月" },
  { key: "3m", label: "近3月" },
  { key: "6m", label: "近6月" },
  { key: "year", label: "今年" },
  { key: "all", label: "全部" }
];

function positionPercent(row: Pick<PortfolioValueSnapshot, "position_market_value" | "total_value">) {
  if (row.total_value <= 0 || !Number.isFinite(row.total_value) || !Number.isFinite(row.position_market_value)) return null;
  return (row.position_market_value / row.total_value) * 100;
}

export function buildValueCurveModel(rows: PortfolioValueSnapshot[]) {
  const positionPcts = rows.map(positionPercent);
  const positionPoints: [number, number][] = [];
  let maxPositionPct: number | null = null;
  for (const [i, pct] of positionPcts.entries()) {
    if (pct === null) continue;
    maxPositionPct = Math.max(maxPositionPct ?? pct, pct);
    // 隐藏常规折点时，断线之间的单日仓位也需要单独标记。
    if (i === rows.length - 1 || (positionPcts[i - 1] == null && positionPcts[i + 1] == null)) {
      positionPoints.push([i, pct]);
    }
  }
  return {
    rows,
    dates: rows.map((row) => row.snapshot_date),
    assets: rows.map((row) => row.total_value),
    positionPcts,
    positionPoints,
    maxPositionPct
  };
}

export function overviewRatios(summary?: PortfolioOverview["summary"]) {
  const total = summary?.total_value ?? 0;
  // 总资产减年度盈亏等于年初资产加年内净入金，按分取整避免浮点残差被当成投入。
  const yearBase = summary ? Math.round((total - summary.year_pnl) * 100) / 100 : 0;
  return {
    positionPct: summary ? positionPercent(summary) : null,
    cashPct: summary && total > 0 ? (summary.cash_amount / total) * 100 : null,
    netReturnPct: summary && yearBase > 0 ? (summary.year_pnl / yearBase) * 100 : null
  };
}

export const lightAllocationColors = [
  "#2563eb",
  "#0d9488",
  "#d97706",
  "#6d28d9",
  "#d14d3e",
  "#0284c7",
  "#65a30d",
  "#be4b82",
  "#64748b"
];

export const darkAllocationColors = [
  "#3b82f6",
  "#2aa89c",
  "#d99b38",
  "#8b7ce8",
  "#d6685a",
  "#4ba3c3",
  "#79ad55",
  "#c26e98",
  "#7b8794"
];

export function allocationColorsForMode(mode: "light" | "dark") {
  return mode === "dark" ? darkAllocationColors : lightAllocationColors;
}

export type AllocationSliceItem = {
  key: string;
  label: string;
  stockCode?: string | null;
  marketValue: number;
  weight: number;
  dayPct: number | null;
  isOther?: boolean;
  children?: { label: string; marketValue: number }[];
};

export type AllocationChartModel = {
  items: AllocationSliceItem[];
  total: number;
  count: number;
  top5Pct: number;
};

export type TrackExposureStock = {
  key: string;
  label: string;
  stockCode?: string | null;
  marketValue: number;
  weight: number;
  dayPct: number | null;
  otherTracks: { key: string; name: string }[];
};

export type TrackExposureItem = {
  key: string;
  trackId: number | null;
  name: string;
  isUnbound: boolean;
  marketValue: number;
  weight: number;
  dayPct: number | null;
  stockCount: number;
  stocks: TrackExposureStock[];
};

export type TrackExposureModel = {
  items: TrackExposureItem[];
  total: number;
  scaleBase: number;
  namedTrackCount: number;
  maxExposurePct: number;
  multiTrackStockCount: number;
  multiTrackStocks: string[];
  unboundStockCount: number;
};

const UNBOUND_TRACK_KEY = "__unbound__";

/** 按昨收市值还原赛道内持仓的合并当日涨跌幅（仅输出百分比，缺行情标的自动略过）。 */
function computeWeightedDayPct(
  stocks: { marketValue: number; dayPct: number | null }[]
): number | null {
  let prevTotal = 0;
  let currTotal = 0;
  for (const stock of stocks) {
    if (stock.dayPct === null || !Number.isFinite(stock.dayPct)) continue;
    const factor = 1 + stock.dayPct / 100;
    if (factor <= 0) continue;
    prevTotal += stock.marketValue / factor;
    currTotal += stock.marketValue;
  }
  return prevTotal > 0 ? ((currTotal - prevTotal) / prevTotal) * 100 : null;
}

/**
 * 赛道市值敞口整理：多赛道标的不做拆分，全额计入每个关联赛道，
 * 各赛道占比均以总持仓市值为分母（之和可超过 100%），未绑定赛道归入底部"未归类"。
 */
export function buildTrackExposureModel(
  rawItems: PortfolioOverviewAllocationRow[]
): TrackExposureModel {
  const holdings = rawItems.filter((item) => Number(item.market_value) > 0);
  const total = holdings.reduce((sum, item) => sum + Number(item.market_value), 0);
  if (total <= 0) {
    return {
      items: [],
      total: 0,
      scaleBase: 40,
      namedTrackCount: 0,
      maxExposurePct: 0,
      multiTrackStockCount: 0,
      multiTrackStocks: [],
      unboundStockCount: 0
    };
  }

  type Bucket = {
    key: string;
    trackId: number | null;
    name: string;
    isUnbound: boolean;
    marketValue: number;
    stocks: TrackExposureStock[];
  };

  const buckets = new Map<string, Bucket>();
  const multiTrackHoldings: { label: string; marketValue: number }[] = [];
  let unboundStockCount = 0;

  function pushStock(
    key: string,
    trackId: number | null,
    name: string,
    isUnbound: boolean,
    stock: TrackExposureStock
  ) {
    const bucket = buckets.get(key) ?? {
      key,
      trackId,
      name,
      isUnbound,
      marketValue: 0,
      stocks: []
    };
    bucket.marketValue += stock.marketValue;
    bucket.stocks.push(stock);
    buckets.set(key, bucket);
  }

  holdings.forEach((item, idx) => {
    const value = Number(item.market_value);
    const weight = (value / total) * 100;
    const stockBase = {
      key: String(item.stock_id ?? item.stock_code ?? `${item.label}-${idx}`),
      label: item.label,
      stockCode: item.stock_code,
      marketValue: value,
      weight,
      dayPct: item.day_pct ?? null
    };

    const seen = new Set<string>();
    const tracks: { key: string; id: number; name: string }[] = [];
    for (const raw of item.tracks ?? []) {
      const name = raw?.name?.trim();
      if (!name || raw?.id == null) continue;
      const key = String(raw.id);
      if (seen.has(key)) continue;
      seen.add(key);
      tracks.push({ key, id: Number(raw.id), name });
    }

    if (tracks.length > 1) multiTrackHoldings.push({ label: item.label, marketValue: value });
    if (!tracks.length) {
      unboundStockCount += 1;
      pushStock(UNBOUND_TRACK_KEY, null, "未归类", true, { ...stockBase, otherTracks: [] });
      return;
    }

    for (const track of tracks) {
      pushStock(track.key, track.id, track.name, false, {
        ...stockBase,
        otherTracks: tracks
          .filter((other) => other.key !== track.key)
          .map((other) => ({ key: other.key, name: other.name }))
      });
    }
  });

  const items: TrackExposureItem[] = [...buckets.values()]
    .map((bucket) => ({
      key: bucket.key,
      trackId: bucket.trackId,
      name: bucket.name,
      isUnbound: bucket.isUnbound,
      marketValue: bucket.marketValue,
      weight: (bucket.marketValue / total) * 100,
      dayPct: computeWeightedDayPct(bucket.stocks),
      stockCount: bucket.stocks.length,
      stocks: [...bucket.stocks].sort(
        (a, b) => b.marketValue - a.marketValue || a.label.localeCompare(b.label, "zh-CN")
      )
    }))
    .sort((a, b) => {
      if (a.isUnbound !== b.isUnbound) return a.isUnbound ? 1 : -1;
      return b.marketValue - a.marketValue || a.name.localeCompare(b.name, "zh-CN");
    });

  const namedTracks = items.filter((item) => !item.isUnbound);
  const maxWeight = items.reduce((max, item) => Math.max(max, item.weight), 0);
  const scaleBase = Math.min(100, Math.max(40, maxWeight * 1.12));

  const multiTrackStocks = [...multiTrackHoldings]
    .sort((a, b) => b.marketValue - a.marketValue || a.label.localeCompare(b.label, "zh-CN"))
    .map((item) => item.label);

  return {
    items,
    total,
    scaleBase,
    namedTrackCount: namedTracks.length,
    maxExposurePct: namedTracks[0]?.weight ?? 0,
    multiTrackStockCount: multiTrackStocks.length,
    multiTrackStocks,
    unboundStockCount
  };
}

/**
 * 标的市值占比数据整理：按市值降序；超过 maxDirect + 1 只时把尾部（至少 2 只）合并为"其他"，
 * 避免 10+ 持仓时色板循环和细条不可读，同时不会出现"其他 (1只)"的无意义折叠。
 */
export function buildAllocationModel(
  rawItems: PortfolioOverviewAllocationRow[],
  maxDirect = 8
): AllocationChartModel {
  const sorted = rawItems
    .filter((item) => Number(item.market_value) > 0)
    .sort((a, b) => Number(b.market_value) - Number(a.market_value));
  const total = sorted.reduce((sum, item) => sum + Number(item.market_value), 0);
  const top5Sum = sorted.slice(0, 5).reduce((sum, item) => sum + Number(item.market_value), 0);
  const top5Pct = total > 0 ? (top5Sum / total) * 100 : 0;

  const toSlice = (item: PortfolioOverviewAllocationRow, idx: number): AllocationSliceItem => {
    const value = Number(item.market_value);
    return {
      key: String(item.stock_id ?? item.stock_code ?? `${item.label}-${idx}`),
      label: item.label,
      stockCode: item.stock_code,
      marketValue: value,
      weight: total > 0 ? (value / total) * 100 : 0,
      dayPct: item.day_pct ?? null
    };
  };

  if (sorted.length <= maxDirect + 1) {
    return {
      items: sorted.map(toSlice),
      total,
      count: sorted.length,
      top5Pct
    };
  }

  const head = sorted.slice(0, maxDirect).map(toSlice);
  const tail = sorted.slice(maxDirect);
  const tailValue = tail.reduce((sum, item) => sum + Number(item.market_value), 0);
  const tailWithPct = tail.filter((item) => item.day_pct !== null && item.day_pct !== undefined);
  const tailPctDenom = tailWithPct.reduce((sum, item) => sum + Number(item.market_value), 0);
  const tailDayPct =
    tailPctDenom > 0
      ? tailWithPct.reduce((sum, item) => sum + Number(item.market_value) * Number(item.day_pct), 0) / tailPctDenom
      : null;

  head.push({
    key: "__other__",
    label: `其他 (${tail.length}只)`,
    stockCode: null,
    marketValue: tailValue,
    weight: total > 0 ? (tailValue / total) * 100 : 0,
    dayPct: tailDayPct,
    isOther: true,
    children: tail.map((item) => ({ label: item.label, marketValue: Number(item.market_value) }))
  });

  return {
    items: head,
    total,
    count: sorted.length,
    top5Pct
  };
}

/** 近1/3/6月共用 180 天请求，今年最多需要 366 个日快照。 */
export function snapshotRequestDays(range: SnapshotRangeKey): number {
  if (range === "all") return 3650;
  return range === "year" ? 366 : 180;
}

function parseIsoDayMs(dateStr: string): number {
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return Number.NaN;
  return Date.UTC(y, m - 1, d);
}

export function filterSnapshotsByRange(
  rows: PortfolioValueSnapshot[],
  range: SnapshotRangeKey,
  now?: Date
): PortfolioValueSnapshot[] {
  if (range === "year") {
    const year = new Intl.DateTimeFormat("en", { timeZone: "Asia/Shanghai", year: "numeric" }).format(now);
    return rows.filter((row) => row.snapshot_date.startsWith(year + "-"));
  }
  if (range === "all" || rows.length <= 2) return rows;
  const lastMs = parseIsoDayMs(rows[rows.length - 1].snapshot_date);
  if (Number.isNaN(lastMs)) return rows;
  const windowDays = range === "1m" ? 30 : range === "3m" ? 90 : 180;
  const cutoffMs = lastMs - windowDays * 86_400_000;
  const filtered = rows.filter((item) => parseIsoDayMs(item.snapshot_date) >= cutoffMs);
  if (filtered.length >= 2) return filtered;
  return rows.slice(-Math.min(2, rows.length));
}

/** 同年快照横轴只显示 MM-DD；跨年时紧凑显示 YY-MM-DD，避免依赖 ECharts 刻度索引 */
export function formatSnapshotAxisDate(
  dateStr: string,
  rows: PortfolioValueSnapshot[]
): string {
  if (!dateStr || dateStr.length < 10) return dateStr || "";
  if (rows.length <= 1) return dateStr.slice(5);
  const firstYear = rows[0].snapshot_date.slice(0, 4);
  const lastYear = rows[rows.length - 1].snapshot_date.slice(0, 4);
  return firstYear === lastYear ? dateStr.slice(5) : dateStr.slice(2);
}

export function formatMoney(value?: number | null): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "-";
  return value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatCompactWan(value?: number | null, digits = 2): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "-";
  if (Math.abs(value) < 1000) return `¥${Math.round(value).toLocaleString("zh-CN")}`;
  return `${(value / 10000).toFixed(digits)}万`;
}

export function formatWanAxisLabel(value: number): string {
  if (Math.abs(value) < 10000 && value !== 0) {
    return `${Math.round(value).toLocaleString("zh-CN")}`;
  }
  const wan = value / 10000;
  return `${Math.abs(wan - Math.round(wan)) < 1e-6 ? wan.toFixed(0) : wan.toFixed(1)}万`;
}

export function formatSignedMoney(value?: number | null): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "-";
  const roundedCents = Math.round(Math.abs(value) * 100);
  if (roundedCents === 0) return "0.00";
  return `${value > 0 ? "+" : "−"}${formatMoney(roundedCents / 100)}`;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
