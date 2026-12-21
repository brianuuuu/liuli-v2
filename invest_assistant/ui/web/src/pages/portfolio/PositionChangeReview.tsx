import { ArrowDownOutlined, ArrowUpOutlined, ThunderboltOutlined } from "@ant-design/icons";
import { Empty, Pagination, Tooltip } from "antd";
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { regimeLabels } from "./AdjustAdviceReview";
import { formatMoney } from "./portfolioOverviewChartModel";
import { adviceActionLabels, adviceTriggerLabel, marketDirectionLabels, reasonTypeLabels, riskLevelLabels } from "./positionChangeLabels";
import { positionChangeToDateAmount, summarizePositionChangeAmounts } from "./positionChangeReviewAmounts";
import { reviewAmount, reviewExcessPoints, reviewPercent, ReviewStatus } from "./ReviewValues";
import type { ReviewEntry, ReviewSort, ReviewView } from "./tradeReviewModel";

const pageSizes = [10, 20, 50, 100];

export const changeColumnNames = {
  date: "调仓日期", stock: "标的", portfolio: "组合", source: "来源", direction: "方向", quantity: "股数", price: "成交价",
  amount: "金额 (元)", toDate: "至今 (元)", five: "5 日", twenty: "20 日", impact: "20 日影响 (元)", status: "评估状态"
};
export const defaultColumns = ["date", "stock", "source", "direction", "amount", "toDate", "five", "twenty", "impact", "status"];

type Column = {
  key: string;
  title: string;
  width: number;
  sort?: ReviewSort["field"];
  align?: "right" | "center";
  render: (row: ReviewEntry) => ReactNode;
};

function source(row: ReviewEntry) {
  const { change, report, market } = row;
  const person = change ?? report ?? market;
  const name = person?.researcher_name || person?.researcher_code;
  const content = name ? <><ThunderboltOutlined />{name}</> : change ? reasonTypeLabels[change.reason_type] : "未标注";
  const label = name ? `AI 建议 · ${name}` : change ? reasonTypeLabels[change.reason_type] : "未标注";
  return <Tooltip title={[label, change?.note].filter(Boolean).join(" · ")}>
    <span className={change?.note ? "review-note-trigger" : undefined}>{content}</span>
  </Tooltip>;
}

function direction({ direction, market }: ReviewEntry) {
  const label = direction && (market ? marketDirectionLabels : adviceActionLabels)[direction];
  if (direction !== "add" && direction !== "reduce") return label || "—";
  return <span className="review-direction">{direction === "add" ? <ArrowUpOutlined /> : <ArrowDownOutlined />}{label}</span>;
}

function columnsFor(view: ReviewView, visible: string[], showPortfolio: boolean, aiOnly: boolean, maxImpact: number): Column[] {
  const date: Column = {
    key: "date", title: view === "changes" ? "调仓日期" : "适用日", width: 110, sort: "date",
    render: (row) => <time dateTime={row.date} title={row.date}><span>{row.date.slice(0, 5)}</span>{row.date.slice(5)}</time>
  };
  const portfolioColumn = view === "changes" && visible.includes("portfolio");
  const stock: Column = {
    key: "stock", title: "标的", width: 119, render: ({ change, item, report }) => {
      const stock = change ?? item;
      const portfolio = change?.portfolio_name || report?.portfolio_name;
      return <span title={[stock?.stock_name, stock?.stock_code, portfolio].filter(Boolean).join(" · ")}>
        <strong>{stock?.stock_name || stock?.stock_code || "—"}</strong>
        <small>{stock?.stock_code}{showPortfolio && portfolio && !portfolioColumn ? ` · ${portfolio}` : null}</small>
      </span>;
    }
  };
  const author: Column = { key: "source", title: aiOnly || view !== "changes" ? "研究员" : "来源", width: 92, render: source };
  const action: Column = { key: "direction", title: "方向", align: "center", width: 70, render: direction };
  const five: Column = { key: "five", title: "5 日", align: "right", width: 82, sort: "five", render: (row) => reviewPercent(row.five) };
  const twenty: Column = { key: "twenty", title: "20 日", align: "right", width: 92, sort: "twenty", render: (row) => reviewPercent(row.twenty) };
  const status: Column = { key: "status", title: "评估状态", align: "center", width: 110, sort: "status", render: (row) => <ReviewStatus value={row.status} /> };

  if (view === "signals") return [date, stock, author, action,
    { key: "trigger", title: "触价", width: 75, render: ({ item }) => item && adviceTriggerLabel(item) },
    { key: "execution", title: "明确采纳", width: 100, render: ({ item }) => item?.execution_status ? <ReviewStatus value={item.execution_status} /> : "—" },
    { ...five, title: "5 日效果", width: 96 }, { ...twenty, title: "20 日效果", width: 105 }, status];
  if (view === "risks") return [date, stock, author,
    { key: "risk", title: "级别", width: 72, render: ({ item }) => (item?.risk_level && riskLevelLabels[item.risk_level]) || item?.risk_level || "—" },
    { ...twenty, title: "标的 20 日", width: 113 },
    { key: "index", title: "沪深300", width: 101, align: "right", render: ({ item }) => reviewPercent(item?.benchmark_return_20d) },
    { key: "impact", title: "相对表现", width: 132, align: "right", sort: "impact", render: ({ impact }) => reviewExcessPoints(impact) }, status];
  if (view === "market") return [date, author,
    { key: "regime", title: "大盘状态", width: 90, render: ({ market }) => market?.market_regime ? regimeLabels[market.market_regime]?.label : "—" },
    { key: "ratio", title: "股票仓位", width: 122, render: ({ market }) => market?.stock_ratio_before == null || market.stock_ratio_after == null ? "—" :
      `${Math.round(market.stock_ratio_before * 100)}% → ${Math.round(market.stock_ratio_after * 100)}%` },
    { ...action, title: "仓位方向", width: 90 }, { ...five, title: "沪深300 5 日", width: 126 }, twenty, status];

  const all: Column[] = [date, stock,
    { key: "portfolio", title: "组合", width: 104, render: ({ change }) => change?.portfolio_name || "—" },
    author, action,
    { key: "quantity", title: "股数", width: 83, align: "right", render: ({ change }) => change?.quantity_delta.toLocaleString("zh-CN", { signDisplay: "always" }) },
    { key: "price", title: "成交价", width: 91, align: "right", render: ({ change }) => <>{formatMoney(change?.price)}{change?.price_source === "estimated" && <small>估算</small>}</> },
    { key: "amount", title: changeColumnNames.amount, width: 102, sort: "amount", align: "right", render: ({ change }) => reviewAmount(change?.amount) },
    { key: "toDate", title: changeColumnNames.toDate, width: 99, sort: "toDate", align: "right", render: ({ change }) => {
      const amount = change && positionChangeToDateAmount(change);
      return <>{reviewAmount(amount, true)}{amount != null && change?.to_date_days != null && change.to_date_days < 60 && <small>{change.to_date_days} 日</small>}</>;
    } },
    five, twenty,
    { key: "impact", title: changeColumnNames.impact, width: 143, align: "right", sort: "impact", render: ({ impact }) =>
      <span className="review-impact">
        {!!impact && <span className="review-impact-track" aria-hidden><i className={impact > 0 ? "positive" : "negative"} style={{ width: `${Math.abs(impact) / maxImpact * 50}%` }} /></span>}
        <b>{reviewAmount(impact, true)}</b>
      </span> },
    status
  ];
  return all.filter((column) => visible.includes(column.key));
}

const ReviewTotals = memo(function ReviewTotals({ rows, view }: { rows: ReviewEntry[]; view: ReviewView }) {
  if (view !== "changes") {
    const unit = view === "market" ? "次" : "条";
    return <><span>合计 <b>{rows.length}</b> {unit}</span><span>待评估 <b>{rows.filter((r) => r.status === "pending").length}</b> {unit}</span></>;
  }
  const totals = summarizePositionChangeAmounts(rows.flatMap((r) => r.change ? [r.change] : []));
  const missing = (n: number) => n ? `${n} 笔缺少数据，未计入合计` : undefined;
  const evaluated = rows.length - totals.impact20d.missing;
  return (
    <>
      <span>合计 <b>{rows.length}</b> 笔</span>
      <Tooltip title={missing(totals.amount.missing)}><span>调仓金额 <b>{reviewAmount(totals.amount.value, false, true)}</b>{totals.amount.value != null && Math.abs(totals.amount.value) < 10000 ? " 元" : null}</span></Tooltip>
      <Tooltip title={missing(totals.toDateAmount.missing)}><span>至今 <b>{reviewAmount(totals.toDateAmount.value, true)}</b>{totals.toDateAmount.value != null ? " 元" : null}</span></Tooltip>
      <Tooltip title={[missing(totals.impact20d.missing), "调仓金额乘以 20 日方向收益，不是已实现盈亏"].filter(Boolean).join("；")}><span>20 日影响 <b>{reviewAmount(totals.impact20d.value, true)}</b>{totals.impact20d.value != null ? " 元" : null}</span></Tooltip>
      <span>已评估 <b>{evaluated}</b> / {rows.length} 笔</span>
    </>
  );
});

export function PositionChangeTable({ rows, view, visible, showPortfolio, aiOnly, sort, onSort, selected, onSelect, onPageChange, detailsOpen }: {
  rows: ReviewEntry[];
  view: ReviewView;
  visible: string[];
  showPortfolio: boolean;
  aiOnly: boolean;
  sort: ReviewSort;
  onSort: (field: ReviewSort["field"]) => void;
  selected: number;
  onSelect: (index: number) => void;
  onPageChange: (firstRowId: number) => void;
  detailsOpen: boolean;
}) {
  const [pageSize, setPageSize] = useState(pageSizes[0]);
  const page = Math.floor(selected / pageSize) + 1;
  const start = (page - 1) * pageSize;
  const columns = useMemo(() => {
    const maxImpact = rows.reduce((max, row) => Math.max(max, Math.abs(row.impact ?? 0)), 1);
    return columnsFor(view, visible, showPortfolio, aiOnly, maxImpact);
  }, [rows, view, visible, showPortfolio, aiOnly]);
  const width = columns.reduce((sum, col) => sum + col.width, 0);
  const minWidth = width > 1050 ? width : Math.min(810, width);
  const table = useRef<HTMLTableElement>(null);
  const hasRows = rows.length > 0;

  // 仅在列宽超出容器时开启横向滚动，否则表头无法随页面吸顶。
  useEffect(() => {
    const box = table.current?.parentElement;
    if (!box) return;
    const observer = new ResizeObserver(([entry]) => {
      box.style.overflowX = entry.contentRect.width < minWidth ? "auto" : "";
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [minWidth, hasRows]);

  useEffect(() => {
    const records = table.current;
    if (!records || (!detailsOpen && records.getBoundingClientRect().top >= 0)) return;
    const detail = records.closest(".review-content")?.querySelector(".review-detail");
    const target = detail && getComputedStyle(detail).position === "static"
      ? detail : records.tBodies[0].rows[selected - start];
    target?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [detailsOpen, selected, start, pageSize, sort]);

  if (!hasRows) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前条件下暂无记录" />;
  return (
    <>
      <div className="review-table-scroll">
        <table ref={table} className="review-records" aria-label="复盘明细" style={{ minWidth }}>
          <colgroup>{columns.map((col) => <col key={col.key} style={{ width: `${100 * col.width / width}%` }} />)}</colgroup>
          <thead><tr>{columns.map(({ key, title, sort: field, align }) => {
            const sorted = field === sort.field;
            return <th key={key} scope="col" className={`col-${key}`} style={{ textAlign: align }}
              aria-sort={sorted ? (sort.ascending ? "ascending" : "descending") : undefined}>
              {field ? <button type="button" onClick={() => onSort(field)} className={sorted ? "active" : ""}>
                {title.endsWith(" (元)") ? <span>{title.slice(0, -4)}<span className="review-money-unit"> (元)</span></span> : title}{sorted ? sort.ascending ? <ArrowUpOutlined /> : <ArrowDownOutlined /> : <span className="review-sort-icon" aria-hidden />}
              </button> : title}
            </th>;
          })}</tr></thead>
          <tbody>{rows.slice(start, start + pageSize).map((row, i) =>
            <tr key={row.id} tabIndex={0} aria-selected={detailsOpen && start + i === selected}
              onClick={() => onSelect(start + i)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(start + i); }
              }}>
              {columns.map((col) => <td key={col.key} className={`col-${col.key}`} style={{ textAlign: col.align }}>{col.render(row)}</td>)}
            </tr>)}</tbody>
        </table>
      </div>
      <footer className="position-change-footer tabular-num">
        <div className="position-change-footer-summary"><ReviewTotals rows={rows} view={view} /></div>
        {rows.length > pageSizes[0] && (
          <Pagination size="small" current={page} total={rows.length} pageSize={pageSize}
            showLessItems showSizeChanger pageSizeOptions={pageSizes}
            onChange={(next, size) => {
              if (size !== pageSize) setPageSize(size);
              else {
                const target = rows[(next - 1) * pageSize];
                if (target) onPageChange(target.id);
              }
            }} />
        )}
      </footer>
    </>
  );
}
