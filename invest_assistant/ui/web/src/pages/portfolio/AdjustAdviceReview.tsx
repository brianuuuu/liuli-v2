import { Button, Pagination, Space, Switch, Table, Tag, Tooltip, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useEffect, useMemo, useRef, useState } from "react";
import { CountLabel } from "../../components/common/CountLabel";
import { DataPanel } from "../../components/common/DataPanel";
import { reviewPercent as formatReturn, ReviewStatus } from "./ReviewValues";
import { formatMoney as formatPrice } from "./portfolioOverviewChartModel";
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
import { adviceActionLabels, adviceTriggerLabel, marketDirectionLabels } from "./positionChangeLabels";
import { ReportReader } from "./AdviceStatsReview";
import type { AdjustAdviceItem, AdjustAdviceReport, AdjustAdviceReviews } from "../../types/api";

function formatRatio(value?: number | null) {
  return value == null ? "—" : `${Math.round(value * 100)}%`;
}

export const regimeLabels: Record<string, { label: string; color?: string }> = {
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

const riskLabels: Record<string, { label: string; color?: string }> = {
  watch: { label: "关注", color: "gold" },
  warning: { label: "警示", color: "orange" },
  severe: { label: "严重", color: "red" }
};

function labelTag(map: Record<string, { label: string; color?: string }>, value?: string | null) {
  if (!value || !map[value]) return <Typography.Text type="secondary">-</Typography.Text>;
  return <Tag color={map[value].color}>{map[value].label}</Tag>;
}

function hasSignal(item: AdjustAdviceItem) {
  return item.action === "add" || item.action === "reduce" || item.risk_level === "warning" || item.risk_level === "severe";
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
          { title: "方向", dataIndex: "position_direction", width: 80, render: (value) => value && marketDirectionLabels[value]
            ? <Tag color={value === "add" ? "red" : value === "reduce" ? "green" : undefined}>{marketDirectionLabels[value]}</Tag> : "—" },
          { title: "沪深300 5日", dataIndex: "index_return_5d", width: 96, align: "right", render: formatReturn },
          { title: "20日", dataIndex: "index_return_20d", width: 80, align: "right", render: formatReturn },
          { title: "60日", dataIndex: "index_return_60d", width: 80, align: "right", render: formatReturn },
          { title: "对错", dataIndex: "verdict", width: 70, align: "center", render: (value) => value ? <ReviewStatus value={value} /> : "—" }
        ]}
      />
      {stats.length ? (
        <div className="market-review-stats">
          {stats.map((row) => (
            <span key={`${row.market_regime}-${row.direction}`}>
              {regimeLabels[row.market_regime]?.label || "未标注"} · {marketDirectionLabels[row.direction]}：
              <b>{(row.win_rate * 100).toFixed(1)}%</b>（<SampleCount value={row.samples} /> 次）
            </span>
          ))}
        </div>
      ) : null}
    </>
  );
}

function ReportItem({ item, onReview }: { item: AdjustAdviceItem; onReview?: (item: AdjustAdviceItem) => void }) {
  const action = adviceActionLabels[item.action];
  const directional = item.action === "add" || item.action === "reduce";
  const alerting = item.risk_level === "warning" || item.risk_level === "severe";
  const risk = riskLabels[item.risk_level];
  return (
    <article className="review-report-item">
      <header>
        <b>{item.stock_name}</b><span>{item.stock_code}</span>
        {action && <span className={`review-dir-pill is-${directional ? item.action : "neutral"}`}>
          {item.action === "add" ? "↑ " : item.action === "reduce" ? "↓ " : ""}{action}
        </span>}
        {item.quantity != null && <span>{item.quantity.toLocaleString("zh-CN")} 股</span>}
        {item.price_low != null && item.price_high != null && <span>{formatPrice(item.price_low)} – {formatPrice(item.price_high)} 元</span>}
        {item.rating != null && item.rating > 0 && <span className="advice-rating" title="推荐程度">{"★".repeat(Math.min(5, item.rating))}</span>}
        {directional && <span>{adviceTriggerLabel(item)}</span>}
        {directional && item.execution_status && <ReviewStatus value={item.execution_status} />}
        {directional && <ReviewStatus value={item.verdict || "pending"} />}
        {risk && labelTag(riskLabels, item.risk_level)}
        {(alerting || item.risk_verdict) && <ReviewStatus value={item.risk_verdict || "pending"} />}
        {onReview && hasSignal(item) && <Button type="link" onClick={() => onReview(item)}>查看复盘</Button>}
      </header>
      {item.core_logic && <p>{item.core_logic}</p>}
      {item.risk_summary && <p>{risk?.label || "风险"} · {item.risk_summary}</p>}
      {item.history_note && <details><summary>历史建议与执行背景</summary>{item.history_note}</details>}
      {(item.return_5d != null || item.return_20d != null || item.return_60d != null) &&
        <footer>个股涨跌　5 日 {formatReturn(item.return_5d)}　20 日 {formatReturn(item.return_20d)}　60 日 {formatReturn(item.return_60d)}</footer>}
    </article>
  );
}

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

type ReportListState = { quickFilter: ReportQuickFilter; page: number; showQuiet: boolean };
export const initialReportList: ReportListState = { quickFilter: "all", page: 1, showQuiet: false };

export function AdviceReportList({ reports: allReports, focusId, onReview, browse, onBrowse }: {
  reports: AdjustAdviceReport[];
  focusId?: number;
  onReview?: (item: AdjustAdviceItem) => void;
  browse: ReportListState;
  onBrowse: (value: ReportListState) => void;
}) {
  const [reading, setReading] = useState<AdjustAdviceReport>();
  // 定位关联报告时使用临时页码，不覆盖用户在报告列表中的筛选与位置。
  const [focused, setFocused] = useState(() => {
    const index = focusId == null ? 0 : allReports.findIndex((report) => report.id === focusId);
    return { ...initialReportList, page: Math.floor(Math.max(0, index) / ADVICE_REPORT_PAGE_SIZE) + 1 };
  });
  const state = focusId == null ? browse : focused;
  const update = focusId == null ? onBrowse : setFocused;
  const { quickFilter, page, showQuiet } = state;
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focusId == null) return;
    const row = panel.current?.querySelector(`tr[data-row-key="${focusId}"]`);
    if (row && row.getBoundingClientRect().bottom > window.innerHeight * 0.55) row.scrollIntoView({ block: "start" });
  }, [focusId]);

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
      <section ref={panel} className="tabbed-table-panel advice-report-panel">
        <div className="data-panel-toolbar tabbed-table-toolbar">
          <Space size={4} className="toolbar-status-buttons">
            {filterOptions.map((item) => (
              <Button
                key={item.key}
                size="small"
                className={quickFilter === item.key ? "toolbar-filter-button active" : "toolbar-filter-button"}
                onClick={() => update({ ...state, quickFilter: item.key, page: 1 })}
              >
                <CountLabel label={item.label} count={item.count} />
              </Button>
            ))}
          </Space>
          <Space size={8} className="tabbed-table-actions">
            <Tooltip title="展开明细时也列出维持、等待的持仓">
              <span className="report-note-toggle">
                显示维持和等待
                <Switch size="small" checked={showQuiet} onChange={(showQuiet) => update({ ...state, showQuiet })} />
              </span>
            </Tooltip>
          </Space>
        </div>
        <Table
          rowKey="id"
          size="small"
          className="advice-report-table"
          scroll={{ x: 880 }}
          columns={reportColumns}
          dataSource={pageRows}
          pagination={false}
          locale={{ emptyText: quickFilter !== "all" && allReports.length > 0 ? "当前筛选下暂无微操报告" : "暂无微操报告" }}
          expandable={{
            defaultExpandedRowKeys: focusId != null ? [focusId] : [],
            expandRowByClick: true,
            expandedRowRender: (report) => {
              const visibleItems = showQuiet ? report.items : report.items.filter(hasSignal);
              return (
                <div className="advice-expanded-body">
                  {report.report_id && <Button className="review-original-report" type="link" onClick={() => setReading(report)}>查看原报告</Button>}
                  {report.continuity_note?.trim() ? (
                    <div className="advice-expanded-note">{report.continuity_note}</div>
                  ) : null}
                  {visibleItems.length > 0 ? (
                    visibleItems.map((item) => <ReportItem key={item.id} item={item} onReview={onReview} />)
                  ) : (
                    <div className="advice-expanded-empty">
                      <span>本期没有调仓建议和风险警示</span>
                      {!showQuiet && report.items.length > 0 ? (
                        <Button type="link" size="small" onClick={() => update({ ...state, showQuiet: true })}>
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
                  onChange={(page) => update({ ...state, page })}
                />
              </div>
            ) : null}
          </div>
        ) : null}
        {reading && <ReportReader report={reading} onClose={() => setReading(undefined)} />}
      </section>
    </DataPanel>
  );
}
