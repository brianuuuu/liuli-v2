import { Button, Pagination, Space, Switch, Table, Tag, Tooltip, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useEffect, useMemo, useState } from "react";
import { CountLabel } from "../../components/common/CountLabel";
import { DataPanel } from "../../components/common/DataPanel";
import { HintTitle } from "./HintTitle";
import { SampleCount } from "./SampleCount";
import {
  ADVICE_REPORT_PAGE_SIZE,
  buildReportDigest,
  hasMultipleReportScopes,
  matchesReportFilter,
  reportSignalCounts,
  summarizeAdviceReports,
  type ReportQuickFilter
} from "./adviceReviewPresentation";
import { adviceExecutionLabels } from "./positionChangeLabels";
import type { AdjustAdviceItem, AdjustAdviceReport, AdjustAdviceReviews, AdjustAdviceWinRateRow } from "../../types/api";

export const initialAdviceReviews: AdjustAdviceReviews = {
  rules: "",
  summary: { report_count: 0, advice_count: 0, executed_count: 0, tracked_count: 0, pending_count: 0, alert_count: 0 },
  reports: [],
  signal_stats: { by_signal: [], by_category: [] },
  risk_stats: [],
  market_review: { rows: [], stats: [] }
};

const regimeLabels: Record<string, { label: string; color?: string }> = {
  uptrend: { label: "上升", color: "red" },
  range: { label: "震荡" },
  downtrend: { label: "下降", color: "green" }
};

const valueZoneLabels: Record<string, string> = {
  deep_below: "深度偏低",
  below: "偏低",
  around: "中枢附近",
  above: "偏高",
  far_above: "显著偏高"
};

const directionLabels: Record<string, { label: string; color?: string }> = {
  add: { label: "净增持", color: "red" },
  reduce: { label: "净减持", color: "green" },
  hold: { label: "维持" }
};

const actionMeta: Record<string, { label: string; className: string }> = {
  add: { label: "↑ 增持", className: "review-dir-pill is-add" },
  reduce: { label: "↓ 减持", className: "review-dir-pill is-reduce" },
  hold: { label: "维持", className: "review-dir-pill is-neutral" },
  wait: { label: "等待", className: "review-dir-pill is-neutral" }
};

const verdictMeta: Record<string, { label: string; className: string }> = {
  correct: { label: "✓ 对", className: "review-verdict-pill is-correct" },
  wrong: { label: "× 错", className: "review-verdict-pill is-wrong" },
  neutral: { label: "· 平", className: "review-verdict-pill is-neutral" }
};

const riskLabels: Record<string, { label: string; color?: string }> = {
  watch: { label: "关注", color: "gold" },
  warning: { label: "警示", color: "orange" },
  severe: { label: "严重", color: "red" }
};

const triggerLabels: Record<string, string> = { touched: "触及", not_touched: "未触及" };

/** 没有样本时返回 null，由展示层写"待积累"，不和真实的 0% 混在一起 */
function ratio(numerator: number, denominator: number) {
  return denominator ? `${((numerator / denominator) * 100).toFixed(1)}%` : null;
}

function formatReturn(value?: number | null) {
  if (value === null || value === undefined) return <Typography.Text type="secondary">-</Typography.Text>;
  const roundedPct = Math.round(value * 10000) / 100;
  if (roundedPct === 0) return <span className="tabular-num">0.00%</span>;
  const color = roundedPct > 0 ? "var(--ll-up)" : "var(--ll-down)";
  const sign = roundedPct > 0 ? "+" : "−";
  return <span className="tabular-num" style={{ color }}>{`${sign}${Math.abs(roundedPct).toFixed(2)}%`}</span>;
}

function formatPrice(value: number) {
  return value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function renderVerdictPill(value?: string | null) {
  const meta = value ? verdictMeta[value] : undefined;
  return meta ? <span className={meta.className}>{meta.label}</span> : <Typography.Text type="secondary">-</Typography.Text>;
}

function labelTag(map: Record<string, { label: string; color?: string }>, value?: string | null) {
  if (!value || !map[value]) return <Typography.Text type="secondary">-</Typography.Text>;
  return <Tag color={map[value].color}>{map[value].label}</Tag>;
}

function actionWinRate(rows: AdjustAdviceWinRateRow[], action: string) {
  const matched = rows.filter((row) => row.action === action);
  const samples = matched.reduce((sum, row) => sum + row.samples, 0);
  const correct = matched.reduce((sum, row) => sum + row.correct, 0);
  return { samples, rate: ratio(correct, samples) };
}

function hasSignal(item: AdjustAdviceItem) {
  return item.action === "add" || item.action === "reduce" || item.risk_level === "warning" || item.risk_level === "severe";
}

/** 微操建议的汇总指标：调仓复盘页顶部指标条用 */
export function adviceKpis(data: AdjustAdviceReviews) {
  const riskSamples = data.risk_stats.reduce((sum, row) => sum + row.samples, 0);
  const riskHits = data.risk_stats.reduce((sum, row) => sum + row.hits, 0);
  return {
    addRate: actionWinRate(data.signal_stats.by_signal, "add"),
    reduceRate: actionWinRate(data.signal_stats.by_signal, "reduce"),
    executed: { rate: ratio(data.summary.executed_count, data.summary.tracked_count), note: `${data.summary.executed_count} / ${data.summary.tracked_count}` },
    risk: { rate: ratio(riskHits, riskSamples), samples: riskSamples },
    pending: { count: data.summary.pending_count, total: data.summary.advice_count },
    market: marketWinRate(data)
  };
}

function marketWinRate(data: AdjustAdviceReviews) {
  const samples = data.market_review.stats.reduce((sum, row) => sum + row.samples, 0);
  const correct = data.market_review.stats.reduce((sum, row) => sum + row.correct, 0);
  return { samples, rate: ratio(correct, samples) };
}

function formatRatio(value?: number | null) {
  return value === null || value === undefined ? "-" : `${Math.round(value * 100)}%`;
}

export const signalStatsHint = "只计触价且已评估的建议：从适用日收盘起20个交易日，增持后涨超1%或减持后跌超1%为有利，反向超1%为不利，其余持平。正确率=有利样本/全部样本；同组合、同研究员连续同向未采纳建议只计一次。方向收益不等于账户盈亏，触价不等于成交。";
export const riskStatsHint = "警示和严重风险逐条评估，20个交易日后跑输沪深300超过3个百分点为命中；观察级别不计入。后续风险级别变化不改变旧警示的评估结果。";

export const marketReviewHint =
  "净增持后沪深300 20日涨超1%、净减持后跌超1%为对。同组合、同研究员连续同向判断只计首份，灰色行不计入。";

/** 大盘判断：逐份报告列出状态、区间、方向与沪深300 之后的表现，表头下方按状态 × 方向汇总胜率 */
export function MarketReviewTable({ data }: { data: AdjustAdviceReviews }) {
  const { rows, stats } = data.market_review;
  return (
    <>
      <Table
        rowKey="advice_id"
        size="small"
        rowClassName={(row) => (row.counted || !row.position_direction || row.position_direction === "hold" ? "" : "market-review-uncounted")}
        dataSource={rows}
        pagination={{ defaultPageSize: 10, showSizeChanger: false, hideOnSinglePage: true }}
        locale={{ emptyText: "暂无大盘判断" }}
        scroll={{ x: 980 }}
        columns={[
          { title: "适用交易日", dataIndex: "target_trade_date", width: 108 },
          { title: "研究员", key: "researcher", width: 150, render: (_, row) => row.researcher_name || row.researcher_code || "未标注" },
          { title: "大盘状态", dataIndex: "market_regime", width: 88, render: (value) => labelTag(regimeLabels, value) },
          { title: "系统风险", dataIndex: "market_risk", width: 88, render: (value) => (value && value !== "none" ? labelTag(riskLabels, value) : "-") },
          { title: "沪深300位置", dataIndex: "value_zone", width: 100, render: (value?: string | null) => (value ? valueZoneLabels[value] || value : "-") },
          {
            title: "目标区间",
            key: "target",
            width: 96,
            render: (_, row) => (row.target_stock_ratio_low == null ? "-" : `${formatRatio(row.target_stock_ratio_low)}—${formatRatio(row.target_stock_ratio_high)}`)
          },
          {
            title: <Tooltip title="报告给出的调整前 → 调整后股票仓位（计划值）">股票仓位</Tooltip>,
            key: "ratio",
            width: 104,
            render: (_, row) => (row.stock_ratio_before == null ? "-" : `${formatRatio(row.stock_ratio_before)} → ${formatRatio(row.stock_ratio_after)}`)
          },
          { title: "方向", dataIndex: "position_direction", width: 80, render: (value) => labelTag(directionLabels, value) },
          { title: "沪深300 5日", dataIndex: "index_return_5d", width: 96, align: "right", render: formatReturn },
          { title: "20日", dataIndex: "index_return_20d", width: 80, align: "right", render: formatReturn },
          { title: "60日", dataIndex: "index_return_60d", width: 80, align: "right", render: formatReturn },
          { title: "对错", dataIndex: "verdict", width: 70, align: "center", render: renderVerdictPill }
        ]}
      />
      {stats.length ? (
        <div className="market-review-stats">
          {stats.map((row) => (
            <span key={`${row.market_regime}-${row.direction}`}>
              {regimeLabels[row.market_regime]?.label || "未标注"} · {directionLabels[row.direction]?.label}：
              <b>{(row.win_rate * 100).toFixed(1)}%</b>（<SampleCount value={row.samples} /> 次）
            </span>
          ))}
        </div>
      ) : null}
    </>
  );
}

/** 尚未评估且未明确采纳：评估列合成一格说明，不铺一排横线 */
function notEvaluated(item: AdjustAdviceItem) {
  return item.trigger_status == null && (item.execution_status == null || item.execution_status === "not_executed") && item.return_5d == null && item.verdict == null;
}

const EVAL_COLUMNS = 6;
// 评估列合并：第一列占满 6 格写说明，其余 5 列让出位置
const evalLead = (row: AdjustAdviceItem) => ({ colSpan: notEvaluated(row) ? EVAL_COLUMNS : 1 });
const evalRest = (row: AdjustAdviceItem) => ({ colSpan: notEvaluated(row) ? 0 : 1 });

const itemColumns: ColumnsType<AdjustAdviceItem> = [
  {
    title: "标的",
    key: "stock",
    width: 146,
    render: (_, row) => (
      <span className="advice-stock">
        {row.stock_name}
        <small>{row.stock_code}</small>
      </span>
    )
  },
  {
    title: "方向",
    dataIndex: "action",
    width: 78,
    align: "center",
    render: (value: string) => {
      const meta = actionMeta[value];
      return meta ? <span className={meta.className}>{meta.label}</span> : <Typography.Text type="secondary">-</Typography.Text>;
    }
  },
  {
    title: "推荐",
    dataIndex: "rating",
    width: 84,
    align: "center",
    render: (value?: number | null) => (value ? <span className="advice-rating">{"★".repeat(value) + "☆".repeat(5 - value)}</span> : "-")
  },
  {
    title: "数量",
    dataIndex: "quantity",
    width: 70,
    align: "right",
    render: (value?: number | null) => (value != null ? <span className="tabular-num">{value.toLocaleString("zh-CN")}</span> : <Typography.Text type="secondary">-</Typography.Text>)
  },
  {
    title: "价格区间",
    key: "price",
    width: 120,
    align: "right",
    render: (_, row) =>
      row.price_low !== null && row.price_low !== undefined && row.price_high !== null && row.price_high !== undefined ? (
        <span className="tabular-num">{`${formatPrice(row.price_low)} — ${formatPrice(row.price_high)}`}</span>
      ) : (
        <Typography.Text type="secondary">-</Typography.Text>
      )
  },
  {
    title: "触及",
    dataIndex: "trigger_status",
    width: 62,
    align: "center",
    onCell: evalLead,
    render: (value: string | null | undefined, row) =>
      notEvaluated(row) ? (
        <span className="advice-eval-pending">{row.action === "add" || row.action === "reduce" ? "待评估" : "不评估"}</span>
      ) : (
        (value && triggerLabels[value]) || "-"
      )
  },
  { title: "明确采纳", dataIndex: "execution_status", width: 82, align: "center", onCell: evalRest, render: (value?: string | null) => (value && adviceExecutionLabels[value]) || "-" },
  { title: "5日", dataIndex: "return_5d", width: 74, align: "right", onCell: evalRest, render: formatReturn },
  { title: "20日", dataIndex: "return_20d", width: 74, align: "right", onCell: evalRest, render: formatReturn },
  { title: "60日", dataIndex: "return_60d", width: 74, align: "right", onCell: evalRest, render: formatReturn },
  {
    title: <HintTitle title="对错" hint={signalStatsHint} />,
    dataIndex: "verdict",
    width: 70,
    align: "center",
    onCell: evalRest,
    render: renderVerdictPill
  },
  {
    title: "风险",
    key: "risk",
    width: 96,
    align: "center",
    render: (_, row) =>
      riskLabels[row.risk_level] ? (
        <Tooltip title={row.risk_summary || undefined}>
          <Space size={4}>
            {labelTag(riskLabels, row.risk_level)}
            {row.risk_verdict ? <Typography.Text type="secondary">{row.risk_verdict === "hit" ? "命中" : "未中"}</Typography.Text> : null}
          </Space>
        </Tooltip>
      ) : (
        <Typography.Text type="secondary">-</Typography.Text>
      )
  },
  {
    title: "核心逻辑",
    dataIndex: "core_logic",
    render: (value?: string | null, row?: AdjustAdviceItem) => (
      <Tooltip title={row?.history_note ? `历史：${row.history_note}` : undefined}>
        <Typography.Paragraph style={{ marginBottom: 0 }} ellipsis={{ rows: 2, expandable: true, symbol: "展开" }}>
          {value || "-"}
        </Typography.Paragraph>
      </Tooltip>
    )
  }
];

function renderReportDigest(report: AdjustAdviceReport) {
  const digest = buildReportDigest(report);
  const shownAdjustments = digest.adjustments.slice(0, 3);
  const hiddenAdjustments = digest.adjustments.length - shownAdjustments.length;
  const hasAny = digest.adjustments.length > 0 || digest.alertTotal > 0;
  if (!hasAny) {
    return <span className="advice-count-zero">无操作建议</span>;
  }
  const alertPreview = digest.alertNames.slice(0, 2).join("、");
  const alertSuffix = digest.alertNames.length > 2 ? ` 等${digest.alertNames.length}只` : "";
  return (
    <span className="advice-digest">
      {shownAdjustments.map((item, idx) => (
        <span key={`${item.action}-${item.name}-${idx}`} className={`advice-digest-chip ${item.action === "add" ? "is-add" : "is-reduce"}`}>
          {item.action === "add" ? "↑" : "↓"} {item.name}
        </span>
      ))}
      {hiddenAdjustments > 0 ? <span className="advice-digest-more">+{hiddenAdjustments}</span> : null}
      {digest.alertTotal > 0 ? (
        <span className="advice-digest-alert">
          警示 {alertPreview}
          {alertSuffix}
        </span>
      ) : null}
    </span>
  );
}

function buildReportColumns(showScope: boolean): ColumnsType<AdjustAdviceReport> {
  const cols: ColumnsType<AdjustAdviceReport> = [
    {
      title: "适用交易日",
      dataIndex: "target_trade_date",
      width: 108,
      render: (value: string, row) => (
        <Tooltip title={row.data_as_of_date ? `日K截止 ${row.data_as_of_date}` : undefined}>
          <span className="position-change-date">{value}</span>
        </Tooltip>
      )
    },
    {
      title: "研究员",
      key: "researcher",
      width: 140,
      render: (_, row) => row.researcher_name || row.researcher_code || "未标注"
    }
  ];
  if (showScope) {
    cols.push({
      title: "组合口径",
      key: "scope",
      width: 112,
      render: (_, row) => (row.portfolio_id == null ? "全部组合合计" : row.portfolio_name || "组合已删除")
    });
  }
  cols.push(
    {
      title: "微操机会",
      dataIndex: "has_opportunity",
      width: 82,
      align: "center",
      // 三种状态同宽，列内上下对齐；只有"有"带底色
      render: (value?: boolean | null) =>
        value === true ? <span className="opportunity-badge is-yes">有</span>
          : value === false ? <span className="opportunity-badge is-no">无</span>
            : <span className="opportunity-badge is-no">待定</span>
    },
    {
      title: "调整",
      key: "advice",
      width: 60,
      align: "right",
      render: (_, row) => {
        const count = reportSignalCounts(row).adjustCount;
        return <span className={count > 0 ? "advice-count-active tabular-num" : "advice-count-zero tabular-num"}>{count}</span>;
      }
    },
    {
      title: "警示",
      key: "alert",
      width: 60,
      align: "right",
      render: (_, row) => {
        const count = reportSignalCounts(row).alertCount;
        return <span className={count > 0 ? "advice-count-warn tabular-num" : "advice-count-zero tabular-num"}>{count}</span>;
      }
    },
    {
      title: "持仓",
      key: "count",
      width: 60,
      align: "right",
      render: (_, row) => <span className="advice-count-muted tabular-num">{row.items.length}</span>
    },
    {
      title: "本期要点",
      key: "digest",
      render: (_, row) => renderReportDigest(row)
    }
  );
  return cols;
}

/** 微操报告：逐期明细，整行可展开查看持仓建议与完整连续性说明；采用与调仓来源表一致的单行一体化底栏 */
export function AdviceReportList({ data, loading }: { data: AdjustAdviceReviews; loading: boolean }) {
  const [showQuiet, setShowQuiet] = useState(false);
  const [quickFilter, setQuickFilter] = useState<ReportQuickFilter>("all");
  const [page, setPage] = useState(1);

  useEffect(() => {
    setPage(1);
  }, [quickFilter]);

  const allReports = data.reports;
  const showScope = useMemo(() => hasMultipleReportScopes(allReports), [allReports]);
  const reportColumns = useMemo(() => buildReportColumns(showScope), [showScope]);

  const filterCounts = useMemo(
    () => ({
      all: allReports.length,
      opportunity: allReports.filter((row) => matchesReportFilter(row, "opportunity")).length,
      alert: allReports.filter((row) => matchesReportFilter(row, "alert")).length
    }),
    [allReports]
  );

  const filteredReports = useMemo(
    () => (quickFilter === "all" ? allReports : allReports.filter((row) => matchesReportFilter(row, quickFilter))),
    [allReports, quickFilter]
  );

  const summary = useMemo(() => summarizeAdviceReports(filteredReports), [filteredReports]);
  const totalCount = filteredReports.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / ADVICE_REPORT_PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * ADVICE_REPORT_PAGE_SIZE;
  const pageRows = filteredReports.slice(startIdx, startIdx + ADVICE_REPORT_PAGE_SIZE);

  const filterOptions: { key: ReportQuickFilter; label: string; count: number }[] = [
    { key: "all", label: "全部报告", count: filterCounts.all },
    { key: "opportunity", label: "有机会", count: filterCounts.opportunity },
    { key: "alert", label: "有警示", count: filterCounts.alert }
  ];

  return (
    <DataPanel>
      <section className="tabbed-table-panel advice-report-panel">
        <div className="data-panel-toolbar tabbed-table-toolbar">
          <Space size={4} className="toolbar-status-buttons">
            {filterOptions.map((item) => (
              <Button
                key={item.key}
                size="small"
                className={quickFilter === item.key ? "toolbar-filter-button active" : "toolbar-filter-button"}
                onClick={() => setQuickFilter(item.key)}
              >
                <CountLabel label={item.label} count={item.count} />
              </Button>
            ))}
          </Space>
          <Space size={8} className="tabbed-table-actions">
            <Tooltip title="展开明细时也列出维持、等待的持仓">
              <span className="report-note-toggle">
                显示更多
                <Switch size="small" checked={showQuiet} onChange={setShowQuiet} />
              </span>
            </Tooltip>
          </Space>
        </div>
        <Table
          rowKey="id"
          size="small"
          className="advice-report-table"
          loading={loading}
          columns={reportColumns}
          dataSource={pageRows}
          pagination={false}
          locale={{ emptyText: quickFilter !== "all" && allReports.length > 0 ? "当前筛选下暂无微操报告" : "暂无微操报告" }}
          expandable={{
            expandRowByClick: true,
            expandedRowRender: (report) => {
              const visibleItems = showQuiet ? report.items : report.items.filter(hasSignal);
              return (
                <div className="advice-expanded-body">
                  {report.continuity_note?.trim() ? (
                    <div className="advice-expanded-note">{report.continuity_note}</div>
                  ) : null}
                  {visibleItems.length > 0 ? (
                    <Table
                      rowKey="id"
                      size="small"
                      className="advice-item-table"
                      columns={itemColumns}
                      dataSource={visibleItems}
                      pagination={false}
                      scroll={{ x: 1160 }}
                    />
                  ) : (
                    <div className="advice-expanded-empty">
                      <span>本期没有调仓建议和风险警示</span>
                      {!showQuiet && report.items.length > 0 ? (
                        <Button type="link" size="small" onClick={() => setShowQuiet(true)}>
                          显示全部 {report.items.length} 只持仓
                        </Button>
                      ) : null}
                    </div>
                  )}
                </div>
              );
            }
          }}
        />
        {totalCount > 0 ? (
          <div className="position-change-footer">
            <div className="position-change-footer-summary tabular-num">
              <span>
                共 <b>{summary.reportCount}</b> 份报告
              </span>
              <span>
                微操机会 <b>{summary.opportunityCount}</b> 份
              </span>
              <span>
                调整 <b>{summary.adjustCount}</b> 条
              </span>
              <span>
                警示 <b>{summary.alertCount}</b> 条
              </span>
            </div>
            {totalPages > 1 ? (
              <div className="position-change-footer-pager tabular-num">
                <span className="position-change-footer-range">
                  第 {startIdx + 1}–{Math.min(startIdx + ADVICE_REPORT_PAGE_SIZE, totalCount)} 份，共 {totalCount} 份
                </span>
                <Pagination
                  size="small"
                  current={safePage}
                  pageSize={ADVICE_REPORT_PAGE_SIZE}
                  total={totalCount}
                  showSizeChanger={false}
                  onChange={setPage}
                />
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
    </DataPanel>
  );
}
