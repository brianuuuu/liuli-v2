import { Pagination, Table, Tag, Tooltip, Typography } from "antd";
import type { ColumnsType, TableProps } from "antd/es/table";
import { useEffect, useMemo, useState } from "react";
import type {
  PositionChangeReview as PositionChangeReviewData,
  PositionChangeReviewDetail,
  PositionChangeReviewRow
} from "../../types/api";
import { reasonTypeLabels } from "./positionChangeLabels";
import { positionChangeToDateAmount, summarizePositionChangeAmounts } from "./positionChangeReviewAmounts";

export const initialPositionChangeReview: PositionChangeReviewData = { rules: "", rows: [] };

export const POSITION_CHANGE_PAGE_SIZE = 20;

export type SourceFilterKey = "all" | "ai_advice" | "personal" | "other";

export const SOURCE_FILTER_OPTIONS: { key: SourceFilterKey; label: string }[] = [
  { key: "all", label: "全部来源" },
  { key: "ai_advice", label: "AI建议" },
  { key: "personal", label: "个人判断" },
  { key: "other", label: "其他" }
];

type SortField = "change_date" | "amount" | "effect_to_date" | "effect_5d" | "effect_20d" | "impact_20d";
type SortDirection = "ascend" | "descend";

export function matchesSourceFilter(row: PositionChangeReviewDetail, filter: SourceFilterKey): boolean {
  if (filter === "all") return true;
  if (filter === "ai_advice") return row.reason_type === "ai_advice" || Boolean(row.researcher_code);
  if (filter === "personal") return row.reason_type === "personal" && !row.researcher_code;
  return row.reason_type !== "ai_advice" && row.reason_type !== "personal" && !row.researcher_code;
}

const directionMeta: Record<string, { label: string; className: string }> = {
  add: { label: "↑ 增持", className: "review-dir-pill is-add" },
  reduce: { label: "↓ 减持", className: "review-dir-pill is-reduce" }
};

const verdictMeta: Record<string, { label: string; className: string }> = {
  correct: { label: "✓ 对", className: "review-verdict-pill is-correct" },
  wrong: { label: "× 错", className: "review-verdict-pill is-wrong" },
  neutral: { label: "· 平", className: "review-verdict-pill is-neutral" }
};

function pnlColor(value?: number | null) {
  if (!value) return undefined;
  return value > 0 ? "var(--ll-up)" : "var(--ll-down)";
}

function formatPrice(value: number) {
  return value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatReturn(value?: number | null) {
  if (value === null || value === undefined) return null;
  const roundedPct = Math.round(value * 10000) / 100;
  if (roundedPct === 0) return <span>0.00%</span>;
  const sign = roundedPct > 0 ? "+" : "−";
  return <span style={{ color: pnlColor(roundedPct) }}>{`${sign}${Math.abs(roundedPct).toFixed(2)}%`}</span>;
}

/** 金额过万按"万"显示，表格里一眼能比大小；正负号统一用 + / −，避免 -0 */
function formatAmount(value?: number | null, signed = false) {
  if (value === null || value === undefined) return <Typography.Text type="secondary">-</Typography.Text>;
  const abs = Math.abs(value);
  if (abs < 10000) {
    const rounded = Math.round(abs);
    if (rounded === 0) return <span>0</span>;
    const sign = signed ? (value > 0 ? "+" : "−") : "";
    return <span style={signed ? { color: pnlColor(value) } : undefined}>{sign}{rounded.toLocaleString("zh-CN")}</span>;
  }
  const sign = signed ? (value > 0 ? "+" : "−") : "";
  return <span style={signed ? { color: pnlColor(value) } : undefined}>{sign}{(abs / 10000).toFixed(2)}万</span>;
}

function compareNullable(a: number | null | undefined, b: number | null | undefined, dir: SortDirection): number {
  const aValid = a !== null && a !== undefined && Number.isFinite(a);
  const bValid = b !== null && b !== undefined && Number.isFinite(b);
  if (!aValid && !bValid) return 0;
  if (!aValid) return 1;
  if (!bValid) return -1;
  return dir === "ascend" ? a - b : b - a;
}

function sortMetricValue(row: PositionChangeReviewDetail, field: Exclude<SortField, "change_date">): number | null {
  if (field === "effect_to_date") return positionChangeToDateAmount(row);
  return row[field] ?? null;
}

export function sourceWinRate(rows: PositionChangeReviewRow[], reasonType: string) {
  const matched = rows.filter((row) => row.reason_type === reasonType);
  const samples = matched.reduce((sum, row) => sum + row.samples, 0);
  const correct = matched.reduce((sum, row) => sum + row.correct, 0);
  return { samples, rate: samples ? `${((correct / samples) * 100).toFixed(1)}%` : null };
}

export const positionChangeHint = "每笔按自身成交价独立评估：增持看涨幅，减持看跌幅。调仓金额=股数变化绝对值×调仓价；至今金额、20日影响=调仓金额×对应方向收益，不是已实现盈亏。表底汇总筛选范围内全部记录，跨分页累计。";

// 至今收益算到满 60 个交易日为止，与后端 TO_DATE_CAP_DAYS 一致
const TO_DATE_CAP_DAYS = 60;

const impactTitle = (
  <Tooltip title="调仓金额 × 按方向折算的 20 日收益：增持后赚亏、减持后避开或错过的金额（估算）">20日影响</Tooltip>
);

// 没满 20 个交易日的调仓：20日、20日影响、对错合成一个空格子，不铺一排横线；"至今"不在其中，刚调完也有数
const EVAL_COLUMNS = 3;
const evalLead = (row: PositionChangeReviewDetail) => ({ colSpan: row.effect_20d == null ? EVAL_COLUMNS : 1 });
const evalRest = (row: PositionChangeReviewDetail) => ({ colSpan: row.effect_20d == null ? 0 : 1 });

type PositionChangeTableProps = {
  data: PositionChangeReviewData;
  loading: boolean;
  showPortfolio?: boolean;
  sourceFilter?: SourceFilterKey;
};

/** 调仓来源对比：逐笔展示每次调仓的来源、标的、股数、金额和事后效果，默认按日期倒序、每页 20 条，底部单行整合汇总与分页 */
export function PositionChangeTable({
  data,
  loading,
  showPortfolio = false,
  sourceFilter = "all"
}: PositionChangeTableProps) {
  const [sortField, setSortField] = useState<SortField>("change_date");
  const [sortOrder, setSortOrder] = useState<SortDirection>("descend");
  const [page, setPage] = useState(1);

  useEffect(() => {
    setPage(1);
  }, [sourceFilter, sortField, sortOrder]);

  const allChanges = useMemo(() => data.rows.flatMap((row) => row.changes), [data.rows]);
  const filteredChanges = useMemo(
    () => (sourceFilter === "all" ? allChanges : allChanges.filter((row) => matchesSourceFilter(row, sourceFilter))),
    [allChanges, sourceFilter]
  );

  const sortedChanges = useMemo(() => {
    return [...filteredChanges].sort((a, b) => {
      if (sortField === "change_date") {
        const cmp = a.change_date.localeCompare(b.change_date) || a.id - b.id;
        return sortOrder === "ascend" ? cmp : -cmp;
      }
      const cmp = compareNullable(sortMetricValue(a, sortField), sortMetricValue(b, sortField), sortOrder);
      if (cmp !== 0) return cmp;
      return b.change_date.localeCompare(a.change_date) || b.id - a.id;
    });
  }, [filteredChanges, sortField, sortOrder]);

  const totals = useMemo(() => summarizePositionChangeAmounts(filteredChanges), [filteredChanges]);
  const totalCount = sortedChanges.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / POSITION_CHANGE_PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * POSITION_CHANGE_PAGE_SIZE;
  const pageRows = sortedChanges.slice(startIdx, startIdx + POSITION_CHANGE_PAGE_SIZE);
  const evaluated20d = totalCount - totals.impact20d.missing;

  const columns: ColumnsType<PositionChangeReviewDetail> = useMemo(
    () => [
      {
        title: "日期",
        dataIndex: "change_date",
        key: "change_date",
        width: 102,
        sorter: true,
        sortOrder: sortField === "change_date" ? sortOrder : null,
        render: (value: string) => <span className="position-change-date">{value}</span>
      },
      {
        // 来源用普通文字，只有"未标注"给标签提醒补标；关联建议并入本列，有调仓理由时悬浮可看
        title: "来源",
        dataIndex: "reason_type",
        key: "reason_type",
        width: 164,
        render: (value: string, row) => {
          const baseLabel = row.researcher_code
            ? row.researcher_name || row.researcher_code
            : value === "unlabeled"
              ? <Tag>未标注</Tag>
              : reasonTypeLabels[value] || value;
          const noteText = row.note?.trim();
          const labelNode = noteText ? (
            <Tooltip title={noteText}>
              <span className="review-note-trigger">{baseLabel}</span>
            </Tooltip>
          ) : (
            baseLabel
          );
          const adviceDate = row.advice_target_trade_date;
          const adviceNode = adviceDate ? (
            <Tooltip title={`关联 ${adviceDate} 建议${adviceDate === row.change_date ? "（与调仓日同日）" : ""}`}>
              <span className="review-advice-badge">建议</span>
            </Tooltip>
          ) : null;
          return (
            <span className="review-source-cell">
              {labelNode}
              {adviceNode}
            </span>
          );
        }
      },
      {
        title: "标的",
        key: "stock",
        render: (_, row) => (
          <span className="review-stock">
            {row.stock_name || row.stock_code}
            <small>
              {row.stock_code}
              {showPortfolio && row.portfolio_name ? ` · ${row.portfolio_name}` : ""}
            </small>
          </span>
        )
      },
      {
        title: "方向",
        dataIndex: "action",
        key: "action",
        width: 78,
        align: "center",
        render: (value: string) => {
          const meta = directionMeta[value];
          return meta ? <span className={meta.className}>{meta.label}</span> : value;
        }
      },
      {
        // 方向已由标签表达，股数只留正负号、用正文色，不再重复红绿
        title: "股数",
        dataIndex: "quantity_delta",
        key: "quantity_delta",
        width: 84,
        align: "right",
        render: (value: number) => (
          <span className="tabular-num">{`${value > 0 ? "+" : "−"}${Math.abs(value).toLocaleString("zh-CN")}`}</span>
        )
      },
      {
        title: <Tooltip title="灰色为未填成交价、按调仓日收盘价估算">成交价</Tooltip>,
        dataIndex: "price",
        key: "price",
        width: 84,
        align: "right",
        render: (value: number | null | undefined, row) => {
          if (value === null || value === undefined) return <Typography.Text type="secondary">-</Typography.Text>;
          const formatted = formatPrice(value);
          return row.price_source === "estimated" ? (
            <Tooltip title="未填成交价，按调仓日收盘价估算">
              <span className="estimated-price tabular-num">{formatted}</span>
            </Tooltip>
          ) : (
            <span className="tabular-num">{formatted}</span>
          );
        }
      },
      {
        title: "金额",
        dataIndex: "amount",
        key: "amount",
        width: 90,
        align: "right",
        sorter: true,
        sortOrder: sortField === "amount" ? sortOrder : null,
        render: (value?: number | null) => <span className="tabular-num">{formatAmount(value)}</span>
      },
      {
        // 同一列里各行算的天数不同，右侧固定宽天数槽让所有行的金额严格垂直对齐
        title: <Tooltip title="调仓金额 × 至今效果，单位元；增持看赚亏，减持看避开或错过的金额。按最新收盘计算，当天收盘后可显示 0 日，满 60 个交易日后固定；只作过程参考，不参与对错">至今</Tooltip>,
        dataIndex: "effect_to_date",
        key: "effect_to_date",
        width: 136,
        align: "right",
        sorter: true,
        sortOrder: sortField === "effect_to_date" ? sortOrder : null,
        render: (_: number | null | undefined, row) => {
          const amount = positionChangeToDateAmount(row);
          const showDays = amount != null && row.to_date_days != null && row.to_date_days < TO_DATE_CAP_DAYS;
          return (
            <span className="position-change-todate tabular-num">
              <span>{formatAmount(amount, true)}</span>
              <span className="position-change-todate-days">{showDays ? `${row.to_date_days}日` : ""}</span>
            </span>
          );
        }
      },
      {
        title: "5日",
        dataIndex: "effect_5d",
        key: "effect_5d",
        width: 82,
        align: "right",
        sorter: true,
        sortOrder: sortField === "effect_5d" ? sortOrder : null,
        render: (value?: number | null) => <span className="tabular-num">{formatReturn(value)}</span>
      },
      {
        title: "20日",
        dataIndex: "effect_20d",
        key: "effect_20d",
        width: 82,
        align: "right",
        sorter: true,
        sortOrder: sortField === "effect_20d" ? sortOrder : null,
        onCell: evalLead,
        render: (value: number | null | undefined) => (value == null ? null : <span className="tabular-num">{formatReturn(value)}</span>)
      },
      {
        title: impactTitle,
        dataIndex: "impact_20d",
        key: "impact_20d",
        width: 96,
        align: "right",
        sorter: true,
        sortOrder: sortField === "impact_20d" ? sortOrder : null,
        onCell: evalRest,
        render: (value?: number | null) => <span className="tabular-num">{formatAmount(value, true)}</span>
      },
      {
        title: <Tooltip title="满 20 个交易日后判定：增持后涨超 1% 或减持后跌超 1% 为对，反向超过 1% 为错，其余为平">对错</Tooltip>,
        dataIndex: "verdict",
        key: "verdict",
        width: 70,
        align: "center",
        onCell: evalRest,
        render: (value?: string | null) => {
          const meta = value ? verdictMeta[value] : undefined;
          return meta ? <span className={meta.className}>{meta.label}</span> : null;
        }
      }
    ],
    [showPortfolio, sortField, sortOrder]
  );

  const handleTableChange: TableProps<PositionChangeReviewDetail>["onChange"] = (_pagination, _filters, sorter) => {
    const active = Array.isArray(sorter) ? sorter[0] : sorter;
    if (active?.order && active.columnKey) {
      setSortField(active.columnKey as SortField);
      setSortOrder(active.order);
    } else {
      setSortField("change_date");
      setSortOrder("descend");
    }
  };

  return (
    <div className="position-change-table-wrap">
      <Table
        rowKey="id"
        size="small"
        loading={loading}
        columns={columns}
        dataSource={pageRows}
        pagination={false}
        showSorterTooltip={false}
        onChange={handleTableChange}
        locale={{ emptyText: sourceFilter !== "all" && allChanges.length > 0 ? "当前来源下暂无调仓记录" : "暂无调仓记录" }}
      />
      {totalCount > 0 ? (
        <div className="position-change-footer">
          <div className="position-change-footer-summary tabular-num">
            <span>
              筛选汇总 <b>{totalCount}</b> 笔
            </span>
            <Tooltip title={totals.amount.missing ? `仅汇总有价格的记录，${totals.amount.missing} 笔缺少价格未计入` : undefined}>
              <span>
                调仓金额 <b>{formatAmount(totals.amount.value)}</b>
              </span>
            </Tooltip>
            <Tooltip title={totals.toDateAmount.missing ? `仅汇总有至今数据的记录，${totals.toDateAmount.missing} 笔缺少数据未计入` : undefined}>
              <span>
                至今 <b>{formatAmount(totals.toDateAmount.value, true)}</b>
              </span>
            </Tooltip>
            <Tooltip title={totals.impact20d.missing ? `仅汇总已满 20 个交易日且有价格的记录，其余 ${totals.impact20d.missing} 笔未计入` : undefined}>
              <span>
                20日影响 <b>{formatAmount(totals.impact20d.value, true)}</b>
                <span className="position-change-footer-eval">
                  （已评 {evaluated20d}/{totalCount} 笔）
                </span>
              </span>
            </Tooltip>
          </div>
          {totalPages > 1 ? (
            <div className="position-change-footer-pager tabular-num">
              <span className="position-change-footer-range">
                第 {startIdx + 1}–{Math.min(startIdx + POSITION_CHANGE_PAGE_SIZE, totalCount)} 笔，共 {totalCount} 笔
              </span>
              <Pagination
                size="small"
                current={safePage}
                pageSize={POSITION_CHANGE_PAGE_SIZE}
                total={totalCount}
                showSizeChanger={false}
                onChange={setPage}
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
