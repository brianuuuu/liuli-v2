import { FileTextOutlined, InfoCircleOutlined, PushpinFilled, PushpinOutlined, ReloadOutlined, RightOutlined, TeamOutlined } from "@ant-design/icons";
import { Alert, Button, Drawer, Popover, Select, Space, Spin, Tooltip } from "antd";
import { useCallback, useMemo, useState } from "react";
import { getAdjustAdviceReviews, getPositionChangeReview } from "../../api/portfolio";
import { CountLabel } from "../../components/common/CountLabel";
import { useAsyncData } from "../../hooks/useAsyncData";
import type { AdjustAdviceItem, AdjustAdviceReport, AdjustAdviceReviews, PositionChangeReview } from "../../types/api";
import { AdviceReportList, initialReportList, MarketReviewTable, marketReviewHint, riskStatsHint, signalStatsHint } from "./AdjustAdviceReview";
import { AdviceStatsReview } from "./AdviceStatsReview";
import { PortfolioScopeBar } from "./PortfolioScopeBar";
import { PositionChangeDateFilter } from "./PositionChangeDateFilter";
import { buildPositionChangeReviewRange, positionChangeReviewRangeParams } from "./positionChangeReviewRange";
import { defaultColumns, PositionChangeTable, positionChangeHint } from "./PositionChangeReview";
import { ReviewDetail } from "./ReviewDetail";
import { ReviewFilters } from "./ReviewFilters";
import { ReviewMetrics } from "./ReviewMetrics";
import { buildReviewView, createLinkedReportLoader, defaultSort, nextSort, selectReviewEntries, type ReviewFilter, type ReviewView } from "./tradeReviewModel";
import "./tradeReview.css";

type TradeReviewProps = {
  portfolioId: number | null;
  portfolioOptions: { value: number; label: string }[];
  onPortfolioChange: (portfolioId: number | null) => void;
};

const labels = { changes: "调仓明细", signals: "AI 建议", risks: "AI 警示", market: "大盘判断" };

export function ReviewRules() {
  return (
    <Popover trigger="click" placement="bottomRight" title="评估口径" content={
      <div className="review-rules">
        <b>实际调仓</b><p>{positionChangeHint}</p>
        <b>AI 建议</b><p>{signalStatsHint}</p>
        <b>明确采纳</b><p>已到适用日或已关联的建议中，明确关联实际调仓的比例，含部分采纳。</p>
        <b>风险警示</b><p>{riskStatsHint}</p>
        <b>仓位方向</b><p>{marketReviewHint}</p>
      </div>
    }>
      <Button size="small" type="text" className="review-rules-trigger" icon={<InfoCircleOutlined />}>评估口径</Button>
    </Popover>
  );
}

type Snapshot = {
  scopeKey: string;
  changes: PositionChangeReview;
  advice: AdjustAdviceReviews;
  loadReports: ReturnType<typeof createLinkedReportLoader>;
};

export function TradeReview({ portfolioId, portfolioOptions, onPortfolioChange }: TradeReviewProps) {
  const [dateRange, setDateRange] = useState(() => buildPositionChangeReviewRange());
  const [researcherCode, setResearcherCode] = useState<string>();
  const [pinned, setPinned] = useState(true);
  const [filter, setFilter] = useState<ReviewFilter>({ view: "changes" });
  const [columns, setColumns] = useState(defaultColumns);
  const [detailsOpen, setDetailsOpen] = useState(true);
  const { start_date: startDate, end_date: endDate } = positionChangeReviewRangeParams(dateRange);
  const scopeKey = `${portfolioId ?? "all"}:${researcherCode ?? "all"}:${startDate}:${endDate}`;
  const snapshot = useAsyncData<Snapshot | null>(useCallback(async () => {
    const filters = { start_date: startDate, end_date: endDate, researcher_code: researcherCode };
    const [changes, advice] = await Promise.all([
      getPositionChangeReview(portfolioId, filters), getAdjustAdviceReviews(portfolioId, 200, filters)
    ]);
    const loadReports = createLinkedReportLoader((date, researcher_code) =>
      getAdjustAdviceReviews(null, 200, { start_date: date, end_date: date, researcher_code }));
    return { scopeKey, changes, advice, loadReports };
  }, [portfolioId, startDate, endDate, researcherCode, scopeKey]), null);
  const current = snapshot.data?.scopeKey === scopeKey && !snapshot.error ? snapshot.data : null;
  const pinTitle = pinned ? "取消固定筛选栏" : "固定筛选栏";
  return (
    <div className="portfolio-dashboard trade-review">
      <div className={pinned ? "review-scope pinned" : "review-scope"}>
        <PortfolioScopeBar value={portfolioId} options={portfolioOptions} onChange={onPortfolioChange} extra={
          <>
            <Select size="small" allowClear prefix={<TeamOutlined />} showSearch={{ optionFilterProp: "label" }} aria-label="研究员筛选"
              placeholder="全部研究员" value={researcherCode} onChange={(code) => {
                setResearcherCode(code);
                setFilter((previous) => ({ ...previous, source: undefined }));
              }} className="review-researcher"
              options={(snapshot.data?.advice.researcher_options ?? []).map((item) => ({ value: item.researcher_code, label: item.display_name }))} />
            <PositionChangeDateFilter value={dateRange} onChange={setDateRange} />
            <Tooltip title="刷新复盘"><Button size="small" type="text" aria-label="刷新复盘" loading={snapshot.loading}
              onClick={() => void snapshot.refresh()} icon={<ReloadOutlined />} /></Tooltip>
            <Tooltip title={pinTitle}><Button size="small" type="text" aria-label={pinTitle} aria-pressed={pinned} className="review-pin"
              icon={pinned ? <PushpinFilled /> : <PushpinOutlined />} onClick={() => setPinned(!pinned)} /></Tooltip>
          </>
        } />
      </div>
      {snapshot.error ? <Alert type="error" showIcon title="复盘加载失败"
        action={<Button size="small" onClick={() => void snapshot.refresh()}>重试</Button>} /> : current ? (
        <ReviewPanel key={scopeKey} {...current} researcher={!!researcherCode} showPortfolio={portfolioId == null && portfolioOptions.length > 1}
          filter={filter} setFilter={setFilter} columns={columns} setColumns={setColumns} detailsOpen={detailsOpen} setDetailsOpen={setDetailsOpen} />
      ) : <div className="review-loading"><Spin /></div>}
    </div>
  );
}

function ReviewPanel({ changes, advice, loadReports, researcher, showPortfolio, filter, setFilter, columns, setColumns, detailsOpen, setDetailsOpen }: Snapshot & {
  researcher: boolean;
  showPortfolio: boolean;
  filter: ReviewFilter;
  setFilter: (filter: ReviewFilter) => void;
  columns: string[];
  setColumns: (columns: string[]) => void;
  detailsOpen: boolean;
  setDetailsOpen: (open: boolean) => void;
}) {
  const [sort, setSort] = useState(defaultSort);
  const [selectedId, setSelectedId] = useState<number>();
  const [drawer, setDrawer] = useState<"stats" | "reports" | AdjustAdviceReport>();
  const [reportList, setReportList] = useState(initialReportList);
  const { view } = filter;
  const trades = useMemo(() => changes.rows.flatMap((row) => row.changes), [changes]);
  const { entries, groups } = useMemo(() => buildReviewView(view, trades, advice), [view, trades, advice]);
  const rows = useMemo(() => selectReviewEntries(entries, filter, sort), [entries, filter, sort]);
  const selected = Math.max(0, rows.findIndex((row) => row.id === selectedId));
  const current = rows[selected];
  const incomplete = advice.reports.length < advice.summary.report_count;
  const focused = typeof drawer === "object" ? drawer : undefined;
  const external = focused && !advice.reports.some((report) => report.id === focused.id);
  const counts = {
    changes: trades.length,
    signals: advice.signal_stats.by_signal.reduce((sum, row) => sum + row.samples, 0),
    risks: advice.risk_stats.reduce((sum, row) => sum + row.samples, 0),
    market: advice.market_review.rows.length
  };
  const coverage = incomplete && <Alert type="info" showIcon title={`统计覆盖 ${advice.summary.report_count} 份报告，明细仅含最近 ${advice.reports.length} 份。`} />;

  function applyFilter(next: ReviewFilter) {
    setFilter(next);
    setSelectedId(undefined);
    if (next.view !== view) setSort(defaultSort);
  }
  function select(index: number) {
    setSelectedId(rows[index]?.id);
    setDetailsOpen(true);
  }
  function openReview(item: AdjustAdviceItem) {
    const existing = rows.findIndex((row) => row.item?.id === item.id || row.change?.advice_item_id === item.id);
    if (existing >= 0) {
      select(existing);
      setDrawer(undefined);
      return;
    }
    const trade = trades.find((change) => change.advice_item_id === item.id);
    applyFilter({ view: trade ? "changes" : item.action === "add" || item.action === "reduce" ? "signals" : "risks" });
    setSelectedId(trade?.id ?? item.id);
    setDetailsOpen(true);
    setDrawer(undefined);
  }

  return (
    <>
      <ReviewMetrics changes={changes.rows} advice={advice} filter={filter} onFilter={applyFilter} researcher={researcher} />
      <div className={detailsOpen && current ? "review-content has-detail" : "review-content"}>
        <section className="tabbed-table-panel review-list">
          <div className="data-panel-toolbar tabbed-table-toolbar review-panel-head">
            <Space size={4} className="toolbar-status-buttons" role="group" aria-label="复盘维度">
              {(Object.keys(labels) as ReviewView[]).map((key) => (
                <Button key={key} size="small"
                  className={view === key ? "toolbar-filter-button active" : "toolbar-filter-button"}
                  aria-pressed={view === key} onClick={() => applyFilter({ view: key })}
                  title={key === "signals" || key === "risks" ? "数量为已评估样本数" : undefined}>
                  <CountLabel label={labels[key]} count={counts[key]} />
                </Button>
              ))}
            </Space>
            <Button size="small" type="text" className="review-reports-button" icon={<FileTextOutlined />} onClick={() => setDrawer("reports")}>
              <CountLabel label="微操报告" count={advice.summary.report_count} /><RightOutlined />
            </Button>
          </div>
          {view !== "changes" && coverage}
          <ReviewFilters filter={filter} onFilter={applyFilter} count={rows.length} total={entries.length} visible={columns}
            onColumns={(keys) => { setColumns(keys); if (!keys.includes(sort.field)) setSort(defaultSort); }}
            researcher={researcher} detailsOpen={detailsOpen} onShow={() => setDetailsOpen(true)} onStats={() => setDrawer("stats")} incomplete={incomplete} />
          <PositionChangeTable rows={rows} view={view} visible={columns} showPortfolio={showPortfolio} aiOnly={researcher || filter.source === "ai_advice"}
            sort={sort} onSort={(field) => { setSort(nextSort(sort, field)); setSelectedId(undefined); }}
            selected={selected} onSelect={select} onPageChange={setSelectedId} detailsOpen={detailsOpen} />
        </section>
        {detailsOpen && current && (
          <ReviewDetail key={`${view}:${current.id}`} entry={current} view={view} index={selected} total={rows.length}
            loadReports={loadReports} onSelect={select} onClose={() => setDetailsOpen(false)} onReport={setDrawer} />
        )}
      </div>
      {drawer && (
        <Drawer open title={drawer === "stats" ? `${labels[view]} · 分类汇总` : external ? "关联微操报告" : "微操报告"}
          onClose={() => setDrawer(undefined)} size="min(1260px, 94vw)" className="review-drawer">
          {!external && coverage}
          {drawer === "stats" ? view === "market" ? <MarketReviewTable data={advice} /> :
            <AdviceStatsReview kind={view === "signals" ? "signal" : "risk"} groups={groups} complete={!incomplete} /> :
            <AdviceReportList reports={external ? [focused] : advice.reports} browse={reportList} onBrowse={setReportList}
              focusId={focused?.id} onReview={external ? undefined : openReview} />}
        </Drawer>
      )}
    </>
  );
}
