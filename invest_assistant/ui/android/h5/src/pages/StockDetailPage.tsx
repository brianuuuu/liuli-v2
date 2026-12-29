import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Check, ChevronRight, ExternalLink } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ApiError } from "../api/client";
import { mobileApi } from "../api/mobileApi";
import { HorizontalTabPager, type HorizontalTabPagerHandle } from "../components/HorizontalTabPager";
import { OVERVIEW_TREND_CHART_HEIGHT } from "../components/stockCharts";
import { EmptyState, ErrorState, ListRow, LoadingState, SectionCard, useSheetDismiss } from "../components/Ui";
import { MaterialCard, materialDetailPath } from "../components/MaterialCard";
import { ScoreContinuityDetails } from "./ScoreContinuityDetails";
import {
  disclosureReportPeriod,
  disclosureTypeLabel,
  filterDisclosures
} from "../../../../shared/disclosurePresentation";
import { scoreDelta } from "../../../../shared/scoreContinuity";
import { EDITABLE_POOL_STATUS_OPTIONS, poolStatusLabel, poolStatusTone, type EditablePoolStatus } from "./stockPoolGroups";
import {
  DEFAULT_STOCK_DETAIL_SECTION,
  STOCK_DETAIL_SECTIONS,
  actionableMaterials,
  formatValuationGap,
  overviewChangeTone,
  overviewTrends,
  priorityRankLabel,
  ratingScoreRows,
  scoreTrendRows,
  suggestedGroupLabel,
  trackNames,
  trendDimensions,
  trendHistoryRows,
  trendLevelTone,
  trendNarratives,
  assumptionResultTone,
  parseValuationAssumptions,
  valuationGapTone,
  valuationHistoryRows,
  valuationModelLabel,
  type OverviewTrend,
  type StockDetailSection
} from "./stockDetailPresentation";
import { DetailFrame } from "./DetailPages";
import { EntityNotesSection } from "../components/EntityNotes";
import type { StockDetail, StockScoreSnapshot, StockTrendSnapshot } from "../types/api";
import { formatDateTime, formatNumber } from "../utils/format";

const ScoreTrendBar = lazy(() => import("../components/StockDetailCharts").then((m) => ({ default: m.ScoreTrendBar })));
const ResearchTrendLine = lazy(() => import("../components/StockDetailCharts").then((m) => ({ default: m.ResearchTrendLine })));

/** 子页签交给横滑分页器：同看板一样能左右滑切换，点胶囊页签也走同一段归位动画。 */
const STOCK_DETAIL_TABS = STOCK_DETAIL_SECTIONS.map((item) => ({ key: item.value, label: item.label }));

function ChartFallback({ height }: { height: number }) {
  return <div className="stock-detail-chart is-loading" style={{ height }} />;
}

export function StockDetailPage() {
  const id = Number(useParams().id);
  const [section, setSection] = useState<StockDetailSection>(DEFAULT_STOCK_DETAIL_SECTION);
  const pager = useRef<HorizontalTabPagerHandle<StockDetailSection>>(null);
  const tabRefs = useRef<Partial<Record<StockDetailSection, HTMLButtonElement | null>>>({});
  // 研究报告导入后要马上看到新评级/估值/快照：每次进入都在后台重取，先显示缓存再替换。
  // 全局 refetchOnMount=false 会让离开不到 5 分钟的重进一直停在旧数据。
  const query = useQuery({ queryKey: ["stock-detail", id], queryFn: () => mobileApi.stockDetail(id), refetchOnMount: "always" });
  useEffect(() => {
    const tab = tabRefs.current[section];
    const bar = tab?.parentElement;
    if (tab && bar && bar.scrollWidth > bar.clientWidth) {
      bar.scrollLeft = Math.max(0, tab.offsetLeft - (bar.clientWidth - tab.offsetWidth) / 2);
    }
  }, [section]);
  if (query.isLoading) return <DetailFrame title="标的详情"><LoadingState /></DetailFrame>;
  if (query.isError || !query.data) {
    return <DetailFrame title="标的详情"><ErrorState message="标的详情加载失败" onRetry={() => void query.refetch()} /></DetailFrame>;
  }
  const detail = query.data;
  const trends = overviewTrends(detail);
  // 每个子页签的滚动位置由分页器各自记着，切过去停在上次离开的地方
  const openSection = (next: StockDetailSection) => pager.current?.requestChange(next);
  const renderSection = (key: StockDetailSection) => {
    if (key === "overview") return <OverviewSection trends={trends} onOpenSection={openSection} />;
    if (key === "rating") return <RatingSection detail={detail} />;
    if (key === "valuation") return <ValuationSection detail={detail} />;
    if (key === "trend") return <TrendSection detail={detail} />;
    if (key === "notes") return <NotesSection detail={detail} />;
    if (key === "materials") return <MaterialsSection detail={detail} />;
    return <DisclosuresSection detail={detail} />;
  };
  return (
    <DetailFrame title="标的详情">
      <div className="page-stack">
        <StockProfile detail={detail} trends={trends} />
        <div className="pill-segments pill-segments--compact" data-horizontal-scroll="true" role="group" aria-label="标的详情分区">
          {STOCK_DETAIL_SECTIONS.map((item) => (
            <button
              type="button"
              key={item.value}
              ref={(element) => { tabRefs.current[item.value] = element; }}
              className={section === item.value ? "is-active" : ""}
              aria-pressed={section === item.value}
              onClick={() => openSection(item.value)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="stock-detail-pager">
          <HorizontalTabPager
            ref={pager}
            items={STOCK_DETAIL_TABS}
            activeKey={section}
            onChange={setSection}
            renderPage={(key) => <div className="page-stack">{renderSection(key)}</div>}
          />
        </div>
      </div>
    </DetailFrame>
  );
}

function ProfileDelta({ direction }: { direction?: OverviewTrend["direction"] }) {
  if (direction !== "up" && direction !== "down") return null;
  const Icon = direction === "up" ? ArrowUp : ArrowDown;
  return (
    <em
      className={`stock-profile__delta ${overviewChangeTone(direction)}`}
      aria-label={direction === "up" ? "较上期上升" : "较上期下降"}
    >
      <Icon size={13} strokeWidth={2.5} aria-hidden="true" />
    </em>
  );
}

function StockStatusMenu({ detail, status }: { detail: StockDetail; status: string }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pickerRef = useRef<HTMLDivElement>(null);

  useSheetDismiss(open, () => setOpen(false));

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const mutation = useMutation({
    mutationFn: (nextStatus: EditablePoolStatus) => {
      const pool = detail.pool;
      const write = {
        stock_id: detail.stock.id,
        status: nextStatus,
        source: pool?.source ?? "manual",
        reason: pool?.reason ?? null,
        track_ids: pool?.track_ids ?? detail.tracks
          .filter((item) => item.status !== "disabled" && item.track?.id != null)
          .map((item) => item.track!.id!)
      };
      return pool?.id ? mobileApi.updateStockPoolItem(pool.id, write) : mobileApi.createStockPoolItem(write);
    },
    onSuccess: (updated) => {
      setError(null);
      queryClient.setQueryData<StockDetail>(["stock-detail", detail.stock.id], (current) => (
        current
          ? {
              ...current,
              pool: {
                ...(current.pool ?? {}),
                id: updated.id,
                stock_id: updated.stock_id,
                status: updated.status,
                source: updated.source,
                reason: updated.reason,
                track_ids: updated.track_ids ?? current.pool?.track_ids ?? []
              }
            }
          : current
      ));
      void queryClient.invalidateQueries({ queryKey: ["stock-detail", detail.stock.id] });
      void queryClient.invalidateQueries({ queryKey: ["stock-pool"] });
    },
    onError: (err) => {
      setError(err instanceof ApiError ? err.detail ?? err.message : "分组更新失败");
    }
  });

  const selectStatus = (nextStatus: EditablePoolStatus) => {
    setOpen(false);
    if (nextStatus === status || mutation.isPending) return;
    setError(null);
    mutation.mutate(nextStatus);
  };

  return (
    <div className="stock-status-picker" ref={pickerRef}>
      <button
        type="button"
        className={`stock-status stock-status--${poolStatusTone(status)} stock-status--interactive`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`标的分组：${poolStatusLabel(status)}`}
        disabled={mutation.isPending}
        onClick={() => setOpen((current) => !current)}
      >
        {poolStatusLabel(status)}
      </button>
      {open ? (
        <div className="stock-status-menu" role="menu" aria-label="修改标的分组" data-swipe-ignore="true">
          {EDITABLE_POOL_STATUS_OPTIONS.map((option) => {
            const active = option.value === status;
            return (
              <button
                key={option.value}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                className={`stock-status-menu__item${active ? " is-active" : ""}`}
                onClick={() => selectStatus(option.value)}
              >
                <span>{option.label}</span>
                {active ? <Check size={14} strokeWidth={2.4} aria-hidden="true" /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
      {error ? <p className="form-error stock-status-picker__error" role="alert">{error}</p> : null}
    </div>
  );
}

/**
 * 档案头：顶部标题栏只写“标的详情”，这张卡负责公司名、代码、状态、赛道和三项关键指标。
 * 三项指标和标的池卡片的三个角标一一对应：趋势、评级、三年空间。
 */
function StockProfile({ detail, trends }: { detail: StockDetail; trends: OverviewTrend[] }) {
  const status = detail.pool?.status ?? detail.stock.status;
  const tracks = trackNames(detail);
  const code = detail.stock.stock_code?.trim();
  const score = detail.latest_score;
  const gap = detail.latest_valuation?.expectation_gap_rate;
  const trendLevel = detail.latest_trend?.trend_level;
  const trendDirection = trends.find((item) => item.key === "trend")?.direction;
  const scoreDirection = trends.find((item) => item.key === "score")?.direction;
  return (
    <section className="stock-profile">
      <div className="stock-profile__head">
        <div>
          <h2>{detail.stock.stock_name?.trim() || code || "未命名标的"}</h2>
          {code ? <p>{code}</p> : null}
        </div>
        {status ? <StockStatusMenu detail={detail} status={status} /> : null}
      </div>
      {tracks.length ? (
        <div className="stock-profile__tracks">
          {tracks.map((name) => <span key={name}>{name}</span>)}
        </div>
      ) : null}
      <div className="stock-profile__metrics">
        <div>
          <span>趋势</span>
          <strong className={trendLevelTone(trendLevel)}>
            {trendLevel || "-"}
            {trendLevel ? <ProfileDelta direction={trendDirection} /> : null}
          </strong>
        </div>
        <div>
          <span>评级</span>
          <strong>
            {score?.investment_level || "-"}
            {score ? <small>{formatNumber(score.total_score, 2)}</small> : null}
            {score ? <ProfileDelta direction={scoreDirection} /> : null}
          </strong>
        </div>
        <div><span>三年空间</span><strong className={valuationGapTone(gap)}>{formatValuationGap(gap)}</strong></div>
      </div>
    </section>
  );
}

/**
 * 概览拆成三张独立指标卡：趋势、综合评分、合理市值各自成卡，
 * 顺序与顶部三项指标对应，整张卡可点进对应页签看明细。
 */
function OverviewSection({ trends, onOpenSection }: { trends: OverviewTrend[]; onOpenSection: (section: StockDetailSection) => void }) {
  if (!trends.length) {
    return <SectionCard><EmptyState title="暂无研究记录" detail="等待研究员写入评级、估值或趋势" /></SectionCard>;
  }
  return (
    <>
      {trends.map((item) => (
        <SectionCard
          key={item.key}
          className="stock-overview-card"
          onClick={() => onOpenSection(item.section)}
        >
          <header className="stock-overview-card__head">
            <div className="stock-overview-card__title">
              <h2>{item.label}</h2>
              <time>{item.date.slice(5) || "-"}</time>
            </div>
            <div className="stock-overview-card__value">
              {item.from === null ? <em>首次</em> : item.from === item.to ? null : <><s>{item.from}</s><i>→</i></>}
              <strong className={`stock-overview-card__badge ${overviewChangeTone(item.direction)}`.trim()}>{item.to}</strong>
              <ChevronRight size={15} className="stock-overview-card__chevron" aria-hidden="true" />
            </div>
          </header>
          <Suspense fallback={<ChartFallback height={OVERVIEW_TREND_CHART_HEIGHT} />}>
            <ResearchTrendLine kind={item.key} direction={item.direction} points={item.points} />
          </Suspense>
        </SectionCard>
      ))}
    </>
  );
}

const ratingChangeFormat = new Intl.NumberFormat("zh-CN", {
  minimumFractionDigits: 1, maximumFractionDigits: 2, signDisplay: "exceptZero"
});

function RatingScoreBars({ score, history }: { score: StockScoreSnapshot; history: StockScoreSnapshot[] }) {
  const { comparisonDate, rows } = ratingScoreRows(score, history);
  const showChanges = rows.some(({ delta }) => delta !== null);
  return (
    <div
      className={`track-score-list stock-rating-scores${showChanges ? " stock-rating-scores--compared" : ""}`}
      role="group"
      aria-label={showChanges && comparisonDate ? `六维评分，较 ${comparisonDate}` : "六维评分"}
    >
      {rows.map(({ key, label, value, previous, delta }) => {
        const current = value ?? 0;
        const baseline = previous ?? current;
        const end = Math.max(current, baseline);
        const common = end === 0 ? 0 : Math.min(current, baseline) / end * 100;
        const direction = current > baseline ? "up" : current < baseline ? "down" : undefined;
        return (
          <div className="track-score-row" key={key}>
            <span className="track-score-label">{label}</span>
            <span className="track-score-bar" aria-hidden="true">
              <span className="stock-rating-range" data-direction={direction} style={{ width: `${end * 10}%` }}>
                <span className="stock-rating-fill" style={{ width: `${common}%` }} />
              </span>
            </span>
            <strong>{value === null ? "—" : value.toFixed(1)}</strong>
            {showChanges ? (
              <span className="stock-rating-delta" data-muted={delta == null || delta === 0 || undefined}>
                {delta === null ? "—" : ratingChangeFormat.format(delta).replace("-", "−")}
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function RatingSection({ detail }: { detail: StockDetail }) {
  const rows = scoreTrendRows(detail.score_history);
  const score = detail.latest_score;
  const history = useQuery({ queryKey: ["stock-scores", detail.stock.id, detail.score_history.map((item) => item.id).join(",")], queryFn: () => mobileApi.stockScores(detail.stock.id), refetchOnMount: "always" });
  return (
    <>
      <SectionCard title="最新评级">
        {score ? (
          <>
            <RatingScoreBars score={score} history={history.data ?? []} />
            {score.core_logic ? <div className="stock-detail-copy"><span>核心逻辑</span><p>{score.core_logic}</p></div> : null}
            {score.primary_risk ? <div className="stock-detail-copy is-risk"><span>主要风险</span><p>{score.primary_risk}</p></div> : null}
            <footer className="stock-detail-meta">{score.researcher_code || "未标注研究员"} · {score.report_time}</footer>
            <ScoreContinuityDetails score={score} />
          </>
        ) : <EmptyState title="暂无评级" detail="等待研究员写入评分" />}
      </SectionCard>
      <SectionCard title="评分趋势">
        {rows.length ? (
          <Suspense fallback={<ChartFallback height={180} />}>
            <ScoreTrendBar
              labels={rows.map((item) => String(item.report_time).slice(5))}
              values={rows.map((item) => Number(item.total_score ?? 0))}
            />
          </Suspense>
        ) : <EmptyState title="暂无评分趋势" />}
      </SectionCard>
      <SectionCard title="历史评分">
        {history.isLoading ? <LoadingState /> : history.isError ? <ErrorState message="评分记录加载失败" onRetry={() => void history.refetch()} /> : history.data?.length ? history.data.map((item) => (
          <details className="score-history-entry" key={item.id} data-snapshot-id={item.id}>
            <summary>{item.report_time} · {item.investment_level || "-"} · {formatNumber(item.total_score, 2)}{item.comparison?.total_delta != null ? `（${scoreDelta(item.comparison.total_delta)}）` : ""}<br /><span className="score-continuity__muted">{item.researcher_code || "未标注研究员"} · 版本 {item.id}</span></summary>
            <p className="stock-detail-meta">壁垒 {formatNumber(item.business_moat_score, 1)} · 管理 {formatNumber(item.management_score, 1)} · 治理 {formatNumber(item.governance_score, 1)} · 战略 {formatNumber(item.strategy_score, 1)} · 确定性 {formatNumber(item.certainty_score, 1)} · 成长 {formatNumber(item.growth_score, 1)}</p>
            <ScoreContinuityDetails score={item} />
          </details>
        )) : <EmptyState title="暂无历史评分" />}
      </SectionCard>
    </>
  );
}

function ValuationSection({ detail }: { detail: StockDetail }) {
  const valuation = detail.latest_valuation;
  const history = valuationHistoryRows(detail.valuation_history ?? []);
  return (
    <>
      <SectionCard title="最新估值">
        {valuation ? (
          <>
            <div className="detail-facts">
              <div><span>最新市值</span><b>{formatNumber(valuation.current_market_value, 2)}</b></div>
              <div><span>三年合理市值</span><b>{formatNumber(valuation.expected_market_value_3y, 2)}</b></div>
              <div><span>三年估值空间</span><b className={valuationGapTone(valuation.expectation_gap_rate)}>{formatValuationGap(valuation.expectation_gap_rate)}</b></div>
              <div><span>估值报告时间</span><b>{valuation.analysis_date || "-"}</b></div>
              <div><span>估值期</span><b>{valuation.report_period || "-"}</b></div>
              <div><span>估值依据</span><b>{valuationModelLabel(valuation.primary_model)}</b></div>
            </div>
            <footer className="stock-detail-meta">{valuation.researcher || "未标注研究员"}</footer>
          </>
        ) : <EmptyState title="暂无估值" detail="等待研究员写入估值快照" />}
      </SectionCard>
      <ValuationAssumptionsCard valuation={valuation} />
      <SectionCard title="历史估值">
        {history.length ? history.map((item) => (
          <ListRow
            key={item.id}
            title={`${item.analysis_date || "-"} · ${valuationModelLabel(item.primary_model)}`}
            meta={`当前 ${formatNumber(item.current_market_value, 2)} · 三年 ${formatNumber(item.expected_market_value_3y, 2)}`}
            trailing={<strong className={valuationGapTone(item.expectation_gap_rate)}>{formatValuationGap(item.expectation_gap_rate)}</strong>}
          />
        )) : <EmptyState title="暂无历史估值" />}
      </SectionCard>
    </>
  );
}

/**
 * 估值假设：支撑本次估值的关键指标，以及上一期假设的兑现情况。
 * 字段是选填的，没填就整张卡不渲染——给每只老标的留一张空卡比不显示更糟。
 */
function ValuationAssumptionsCard({ valuation }: { valuation?: StockDetail["latest_valuation"] }) {
  const assumptions = parseValuationAssumptions(valuation?.valuation_assumptions_json);
  if (!assumptions) return null;
  const current = assumptions.current_assumptions ?? [];
  const verification = assumptions.last_assumptions_vs_actual ?? [];
  return (
    <SectionCard title="估值假设">
      {current.length ? (
        <div className="valuation-assumption-block">
          <h3>本次估值假设</h3>
          <div className="detail-facts">
            {current.map((item) => (
              <div key={item.metric}><span>{item.metric}</span><b>{item.assumed || "-"}</b></div>
            ))}
          </div>
        </div>
      ) : null}
      <div className="valuation-assumption-block">
        <h3>本期财报与上次假设对照{assumptions.previous_period ? ` · ${assumptions.previous_period}` : ""}</h3>
        {verification.length ? verification.map((item) => {
          const tone = assumptionResultTone(item.result);
          return (
            <div className="valuation-assumption-row" key={item.metric}>
              <span>{item.metric}</span>
              <em>{item.assumed || "-"} → {item.actual || "-"}</em>
              {tone ? <i className={`material-direction material-direction--${tone}`}>{item.result}</i> : null}
            </div>
          );
        }) : <p className="valuation-assumption-empty">上一期未记录假设，无可验证项</p>}
      </div>
    </SectionCard>
  );
}

function TrendSection({ detail }: { detail: StockDetail }) {
  const trend = detail.latest_trend;
  const history = trendHistoryRows(detail.trend_history ?? []);
  return (
    <>
      <SectionCard title="最新趋势">
        {trend ? <LatestTrend trend={trend} /> : <EmptyState title="暂无趋势研究" detail="等待研究员写入趋势快照" />}
      </SectionCard>
      <SectionCard title="历史趋势">
        {history.length ? history.map((item) => (
          <ListRow
            key={item.id}
            title={`${item.research_date} · ${item.stock_stage || "-"}`}
            meta={`${item.main_track || "未标注赛道"} · ${suggestedGroupLabel(item.suggested_group)}`}
            trailing={<strong className={`stock-trend-level ${trendLevelTone(item.trend_level)}`}>{item.trend_level}</strong>}
          />
        )) : <EmptyState title="暂无历史趋势" />}
      </SectionCard>
    </>
  );
}

/** 六维是标签加整句判断，用可换行的两行式列表，不塞进定宽格子，免得像 Web 那样被截断。 */
function LatestTrend({ trend }: { trend: StockTrendSnapshot }) {
  return (
    <>
      <div className="stock-trend-head">
        <strong className={`stock-trend-level ${trendLevelTone(trend.trend_level)}`}>{trend.trend_level}</strong>
        <div>
          <b>{trend.stock_stage || "-"}</b>
          <span>{trend.main_track || "未标注赛道"} · {suggestedGroupLabel(trend.suggested_group)} · {priorityRankLabel(trend.priority_rank)}</span>
        </div>
      </div>
      <dl className="stock-trend-dimensions">
        {trendDimensions(trend).map((item) => (
          <div key={item.label}>
            <dt>{item.label}</dt>
            <dd>{item.value}</dd>
          </div>
        ))}
      </dl>
      {trendNarratives(trend).map((item) => (
        <div className={item.risk ? "stock-detail-copy is-risk" : "stock-detail-copy"} key={item.label}>
          <span>{item.label}</span>
          <p>{item.value}</p>
        </div>
      ))}
      <footer className="stock-detail-meta">
        {trend.researcher_code || "未标注研究员"} · {trend.research_date}
        {trend.market_data_date ? ` · 行情截至 ${trend.market_data_date}` : ""}
      </footer>
    </>
  );
}

function MaterialsSection({ detail }: { detail: StockDetail }) {
  const navigate = useNavigate();
  const [showAll, setShowAll] = useState(false);
  const visible = showAll ? detail.materials : actionableMaterials(detail.materials);
  const total = detail.summary?.material_count;
  const truncated = typeof total === "number" && total > detail.materials.length;
  return (
    <SectionCard
      title="材料"
      action={
        <span className="section-card__actions">
          {truncated ? <em className="section-card__hint">近 {detail.materials.length} 条 · 共 {total} 条</em> : null}
          <button type="button" className="text-button" onClick={() => setShowAll((value) => !value)}>{showAll ? "只看有效" : "看全部"}</button>
        </span>
      }
    >
      {visible.length ? (
        <div className="material-list">
          {visible.map((item) => (
            <MaterialCard
              key={item.id}
              item={{
                id: item.id,
                owner: "stock",
                direction: item.impact_direction,
                title: item.material_title,
                summary: item.material_summary,
                sourceName: item.material_source_name,
                materialTime: item.material_time
              }}
              onOpen={(card) => navigate(materialDetailPath(card))}
            />
          ))}
        </div>
      ) : <EmptyState title="暂无材料" detail={showAll ? undefined : "已隐藏噪音和已忽略材料"} />}
    </SectionCard>
  );
}

function DisclosuresSection({ detail }: { detail: StockDetail }) {
  const [periodicOnly, setPeriodicOnly] = useState(false);
  const visible = filterDisclosures(detail.disclosures, periodicOnly ? "periodic" : "all");
  return (
    <SectionCard
      title="公告财报"
      action={
        <button type="button" className="text-button" onClick={() => setPeriodicOnly((value) => !value)}>
          {periodicOnly ? "看全部" : "只看财报"}
        </button>
      }
    >
      {visible.length ? visible.map((item) => {
        const meta = [
          disclosureTypeLabel(item.disclosure_type),
          disclosureReportPeriod(item.disclosure_type, item.report_period),
          formatDateTime(item.publish_time)
        ].filter(Boolean).join(" · ");
        const url = item.source_url?.trim();
        return url ? (
          <a className="list-row disclosure-row" key={item.id} href={url} target="_blank" rel="noreferrer">
            <div className="list-row__body">
              <strong>{item.title}</strong>
              <span>{meta}</span>
            </div>
            <ExternalLink size={15} className="disclosure-row__icon" aria-hidden="true" />
          </a>
        ) : (
          <div className="list-row disclosure-row" key={item.id}>
            <div className="list-row__body">
              <strong>{item.title}</strong>
              <span>{meta}</span>
            </div>
          </div>
        );
      }) : <EmptyState title={periodicOnly ? "暂无定期财报" : "暂无公告财报"} />}
    </SectionCard>
  );
}

function NotesSection({ detail }: { detail: StockDetail }) {
  return <EntityNotesSection notes={detail.notes} emptyDetail="给笔记打上这只股票绑定的标签，就会出现在这里" />;
}
