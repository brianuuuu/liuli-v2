import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { mobileApi } from "../api/mobileApi";
import { HorizontalTabPager, type HorizontalTabPagerHandle } from "../components/HorizontalTabPager";
import { OVERVIEW_TREND_CHART_HEIGHT } from "../components/stockCharts";
import { EmptyState, ErrorState, ListRow, LoadingState, SectionCard } from "../components/Ui";
import { MaterialCard, materialDetailPath } from "../components/MaterialCard";
import { DetailFrame } from "./DetailPages";
import { EntityNotesSection } from "../components/EntityNotes";
import {
  activeStockCount,
  buildDetailScoreRows,
  detailCount,
  detailHeat,
  detailHeatChange,
  heatChangeText,
  detailMaterials,
  detailSnapshots,
  detailStocks,
  detailTrack,
  parseTrackSegments,
  trackLabel,
  trackScoreComparison,
  trackSnapshotTrends,
  trackTrendTone,
  TRACK_CYCLE_LABELS,
  TRACK_CYCLE_DIRECTIONS,
  TRACK_INDUSTRY_PHASE_LABELS,
  TRACK_MARKET_PHASE_LABELS,
  TRACK_SCORE_MAX
} from "./trackLibraryGroups";
import type { TrackCycle, TrackDetail, TrackTrendSnapshotBrief } from "../types/api";
import { formatNumber } from "../utils/format";

const ResearchTrendLine = lazy(() => import("../components/StockDetailCharts").then((m) => ({ default: m.ResearchTrendLine })));

const trackDeltaFormat = new Intl.NumberFormat("zh-CN", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 2,
  signDisplay: "exceptZero"
});

function formatTrackDelta(delta: number | null) {
  if (delta === null) return "—";
  if (delta === 0) return "0";
  return trackDeltaFormat.format(delta).replace("-", "−");
}

function trackDeltaTone(delta: number | null) {
  if (delta === null || delta === 0) return "";
  return delta > 0 ? "positive" : "negative";
}

function TrackScoreBarRow({
  label,
  value,
  previous,
  delta,
  digits,
  showChanges,
  total = false
}: {
  label: string;
  value: number | null;
  previous: number | null;
  delta: number | null;
  digits: number;
  showChanges: boolean;
  total?: boolean;
}) {
  const baseline = previous ?? value ?? 0;
  const current = value ?? 0;
  const end = Math.max(current, baseline);
  const common = end === 0 ? 0 : (Math.min(current, baseline) / end) * 100;
  const direction = current > baseline ? "up" : current < baseline ? "down" : undefined;
  return (
    <div className={total ? "track-score-row track-score-row--total" : "track-score-row"}>
      <span className="track-score-label">{label}</span>
      <span className="track-score-bar" aria-hidden="true">
        {value !== null ? (
          showChanges && previous !== null ? (
            <span className="stock-rating-range" data-direction={direction} style={{ width: `${(end / TRACK_SCORE_MAX) * 100}%` }}>
              <span className="stock-rating-fill" style={{ width: `${common}%` }} />
            </span>
          ) : (
            <i style={{ width: `${(value / TRACK_SCORE_MAX) * 100}%` }} />
          )
        ) : null}
      </span>
      <strong>{value === null ? "—" : value.toFixed(digits)}</strong>
      {showChanges ? (
        <span
          className={`stock-rating-delta ${trackDeltaTone(delta)}`.trim()}
          data-muted={delta == null || delta === 0 || undefined}
        >
          {formatTrackDelta(delta)}
        </span>
      ) : null}
    </div>
  );
}

type TrackDetailSection = "overview" | "snapshots" | "stocks" | "notes" | "materials";

const TRACK_DETAIL_SECTIONS: { value: TrackDetailSection; label: string }[] = [
  { value: "overview", label: "概览" },
  { value: "snapshots", label: "趋势快照" },
  { value: "stocks", label: "关联标的" },
  { value: "notes", label: "笔记" },
  { value: "materials", label: "材料" }
];
const TRACK_DETAIL_TABS = TRACK_DETAIL_SECTIONS.map((item) => ({ key: item.value, label: item.label }));

/**
 * 赛道卡的两个角标，和赛道库列表同一套样式。
 * 定性报告可以没有评分，缺值显示未评分，不当作低评级。
 */
function TrackBadges({ grade, tier }: { grade?: string | null; tier?: string | null }) {
  if (!grade) {
    return <span className="track-badges"><i className="track-badge track-badge--empty">未评分</i></span>;
  }
  return (
    <span className="track-badges">
      <i className={`track-badge track-badge--grade-${grade}`}>{grade}</i>
      {tier ? <i className={`track-badge track-badge--tier-${tier}`}>{tier}</i> : null}
    </span>
  );
}

export function TrackDetailPage() {
  const id = Number(useParams().id);
  const [section, setSection] = useState<TrackDetailSection>("overview");
  const pager = useRef<HorizontalTabPagerHandle<TrackDetailSection>>(null);
  const tabRefs = useRef<Partial<Record<TrackDetailSection, HTMLButtonElement | null>>>({});
  // 研究报告导入后要马上看到新评级/估值/快照：每次进入都在后台重取，先显示缓存再替换。
  // 全局 refetchOnMount=false 会让离开不到 5 分钟的重进一直停在旧数据。
  const query = useQuery({ queryKey: ["track-detail", id], queryFn: () => mobileApi.trackDetail(id), refetchOnMount: "always" });
  useEffect(() => {
    const tab = tabRefs.current[section];
    const bar = tab?.parentElement;
    if (tab && bar && bar.scrollWidth > bar.clientWidth) {
      bar.scrollLeft = Math.max(0, tab.offsetLeft - (bar.clientWidth - tab.offsetWidth) / 2);
    }
  }, [section]);
  if (query.isLoading) return <DetailFrame title="赛道详情"><LoadingState /></DetailFrame>;
  if (query.isError || !query.data) {
    return <DetailFrame title="赛道详情"><ErrorState message="赛道详情加载失败" onRetry={() => void query.refetch()} /></DetailFrame>;
  }
  const detail = query.data;
  const openSection = (next: TrackDetailSection) => pager.current?.requestChange(next);
  const renderSection = (key: TrackDetailSection) => {
    if (key === "overview") return <OverviewSection detail={detail} />;
    if (key === "snapshots") return <SnapshotsSection detail={detail} />;
    if (key === "stocks") return <StocksSection detail={detail} />;
    if (key === "notes") return <EntityNotesSection notes={detail.notes ?? []} emptyDetail="给笔记打上这条赛道绑定的标签，就会出现在这里" />;
    return <MaterialsSection detail={detail} />;
  };
  return (
    <DetailFrame title="赛道详情">
      <div className="page-stack">
        <TrackProfile detail={detail} />
        <div className="pill-segments pill-segments--compact" data-horizontal-scroll="true" role="group" aria-label="赛道详情分区">
          {TRACK_DETAIL_SECTIONS.map((item) => (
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
            items={TRACK_DETAIL_TABS}
            activeKey={section}
            onChange={setSection}
            renderPage={(key) => <div className="page-stack">{renderSection(key)}</div>}
          />
        </div>
      </div>
    </DetailFrame>
  );
}

/** 档案头：赛道名、评级与热度档位两个角标、阶段和三项关键计数。 */
function TrackProfile({ detail }: { detail: TrackDetail }) {
  const latest = detail.latest_snapshot;
  const score = detail.score_snapshot === undefined ? latest : detail.score_snapshot;
  const track = detailTrack(detail);
  return (
    <section className="track-profile">
      <div className="track-profile__head">
        <div>
          <h2>{track.name || "未命名赛道"}</h2>
          {latest ? <p>研究 {latest.research_date}</p> : <p>尚无研究结论</p>}
          {score && latest && score.id !== latest.id ? <p>历史评分 {score.research_date}</p> : null}
        </div>
        <TrackBadges grade={score?.track_grade} tier={score?.heat_tier} />
      </div>
      <div className="track-profile__phases">
        <span>产业 {trackLabel(TRACK_INDUSTRY_PHASE_LABELS, latest?.industry_phase || track.industry_phase)}</span>
        <span>市场 {trackLabel(TRACK_MARKET_PHASE_LABELS, latest?.market_phase || track.market_phase)}</span>
        <span>主导 {trackLabel(TRACK_CYCLE_LABELS, latest?.headline_cycle)}</span>
        <span>综合 {score?.overall_score == null ? "—" : score.overall_score.toFixed(1)}</span>
      </div>
      <div className="track-profile__metrics">
        <div><span>关联标的</span><strong>{activeStockCount(detail)}</strong></div>
        <div><span>待研判材料</span><strong>{detailCount(detail, "pending_material_count")}</strong></div>
        <HeatMetric detail={detail} />
      </div>
    </section>
  );
}

/**
 * 资讯热度：7 天窗口内带该赛道标签的资讯条数，不是六维里研究员打的资金热度。
 * 单独一个绝对条数读不出高低，所以必须带上相对一天前的环比。
 */
function HeatMetric({ detail }: { detail: TrackDetail }) {
  const heat = detailHeat(detail);
  const change = heatChangeText(detailHeatChange(detail));
  const tone = change === null ? null : change.startsWith("+") ? "up" : change === "0" ? "flat" : "down";
  return (
    <div>
      <span>资讯热度 <i>7日</i></span>
      <strong>
        {heat === null ? "-" : formatNumber(heat, 0)}
        {change === null ? null : <em className={`heat-change heat-change--${tone}`}>{change}</em>}
      </strong>
    </div>
  );
}

const CYCLE_WINDOWS: { key: TrackCycle; label: string; window: string }[] = [
  { key: "short", label: "短期", window: "≤3个月" },
  { key: "mid", label: "中期", window: ">3–12个月" },
  { key: "long", label: "长期", window: ">12–36个月" },
];
const CYCLE_CONFIDENCE = { high: "高", medium: "中", low: "低" };

function CycleJudgments({ views }: { views: NonNullable<TrackDetail["cycle_views"]> }) {
  return <div className="track-cycle-brief" role="group" aria-label="三周期判断">
    {CYCLE_WINDOWS.map(({ key, label, window }) => {
      const view = views[key];
      const title = <span>{label}<small>{window}</small></span>;
      if (!view) return <div className="track-cycle-summary track-cycle-empty" key={key}>{title}<span>未覆盖</span></div>;
      return <details className="track-cycle-row" key={key}>
        <summary className="track-cycle-summary">
          {title}
          <strong data-direction={view.direction}>{TRACK_CYCLE_DIRECTIONS[view.direction]}</strong>
          <time dateTime={view.research_date}>{view.research_date}</time>
        </summary>
        <p>{view.judgment}</p>
        <p className="track-cycle-confidence">置信度：{CYCLE_CONFIDENCE[view.confidence]}</p>
      </details>;
    })}
  </div>;
}

function VerificationDate({ date }: { date?: string | null }) {
  if (!date) return null;
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
  const status = date < today ? "已到期" : date === today ? "今日验证" : "待验证";
  return <p className="track-verification-date" data-overdue={date < today || undefined}>{date} · {status}</p>;
}

function OverviewSection({ detail }: { detail: TrackDetail }) {
  const latest = detail.latest_snapshot;
  const score = detail.score_snapshot === undefined ? latest : detail.score_snapshot;
  const track = detailTrack(detail);
  const comparison = trackScoreComparison(score, detailSnapshots(detail));
  const showChanges = comparison.comparisonDate !== null;
  const coreJudgment = latest ? latest.core_judgment : track.current_view;
  const hasCycles = CYCLE_WINDOWS.some(({ key }) => detail.cycle_views?.[key]);
  const segments = parseTrackSegments(latest?.segments_json);
  const benefiting = segments.filter((item) => item.stance === "benefiting");
  return (
    <>
      <SectionCard title="核心判断">
        {coreJudgment || !hasCycles ? <p className="track-paragraph">{coreJudgment || "尚无核心判断"}</p> : null}
        {hasCycles ? <CycleJudgments views={detail.cycle_views!} /> : null}
        {latest?.key_contradiction ? (
          <>
            <h4 className="track-subhead">主要矛盾</h4>
            <p className="track-paragraph">{latest.key_contradiction}</p>
          </>
        ) : null}
      </SectionCard>

      {/* 六维评分用条形而不是雷达：手机上雷达要画到能读，得占掉大半屏。 */}
      <SectionCard
        title="六维评分"
        action={comparison.comparisonDate ? <span className="section-card__hint">较 {comparison.comparisonDate.slice(5)}</span> : undefined}
      >
        <div
          className={`track-score-list${showChanges ? " track-score-list--compared" : ""}`}
          role="group"
          aria-label={comparison.comparisonDate ? `六维评分，较 ${comparison.comparisonDate}` : "六维评分"}
        >
          {comparison.rows.map((row) => (
            <TrackScoreBarRow
              key={row.key}
              label={row.label}
              value={row.value}
              previous={row.previous}
              delta={row.delta}
              digits={1}
              showChanges={showChanges}
            />
          ))}
          {comparison.overall.value !== null ? (
            <TrackScoreBarRow
              label="综合分"
              value={comparison.overall.value}
              previous={comparison.overall.previous}
              delta={comparison.overall.delta}
              digits={2}
              showChanges={showChanges}
              total
            />
          ) : null}
        </div>
      </SectionCard>

      {benefiting.length ? (
        <SectionCard title="受益环节">
          {benefiting.map((item, index) => (
            <div className="track-segment-row" key={`${item.segment}-${index}`}>
              <strong>{item.segment}</strong>
              {item.reason ? <p>{item.reason}</p> : null}
              {item.representative_stocks?.length ? (
                <div className="track-segment-row__stocks">
                  {item.representative_stocks.map((name) => <span key={name}>{name}</span>)}
                </div>
              ) : null}
            </div>
          ))}
        </SectionCard>
      ) : null}

      {latest?.next_verification || latest?.next_verification_date || latest?.risk_falsification ? (
        <SectionCard title="验证与风险">
          {latest?.next_verification || latest?.next_verification_date ? (
            <>
              <h4 className="track-subhead">下一验证节点</h4>
              <VerificationDate date={latest.next_verification_date} />
              {latest.next_verification ? <p className="track-paragraph">{latest.next_verification}</p> : null}
            </>
          ) : null}
          {latest?.risk_falsification ? (
            <>
              <h4 className="track-subhead">证伪条件</h4>
              <p className="track-paragraph">{latest.risk_falsification}</p>
            </>
          ) : null}
        </SectionCard>
      ) : null}
    </>
  );
}

function SnapshotsSection({ detail }: { detail: TrackDetail }) {
  const snapshots = detailSnapshots(detail);
  if (!snapshots.length) {
    return <SectionCard title="趋势快照"><EmptyState title="暂无趋势快照" detail="导入赛道趋势研究报告后显示" /></SectionCard>;
  }
  const trends = trackSnapshotTrends(snapshots);
  return (
    <>
      {trends.map((item) => (
        <SectionCard key={item.key}>
          <header className="stock-overview-card__head">
            <div className="stock-overview-card__title">
              <h2>{item.label}</h2>
              <time>{item.date.slice(5) || "-"}</time>
            </div>
            <div className="stock-overview-card__value">
              {item.from === null ? <em>首次</em> : item.from === item.to ? null : <><s>{item.from}</s><i>→</i></>}
              <strong className={`stock-overview-card__badge ${trackTrendTone(item.direction)}`.trim()}>{item.to}</strong>
            </div>
          </header>
          <Suspense fallback={<div className="stock-detail-chart is-loading" style={{ height: OVERVIEW_TREND_CHART_HEIGHT }} />}>
            <ResearchTrendLine kind="score" direction={item.direction} points={item.points} />
          </Suspense>
        </SectionCard>
      ))}
      <SectionCard title="趋势快照">
        {snapshots.map((snapshot) => <SnapshotRow key={snapshot.id} snapshot={snapshot} />)}
      </SectionCard>
    </>
  );
}

function SnapshotRow({ snapshot }: { snapshot: TrackTrendSnapshotBrief }) {
  const scores = buildDetailScoreRows(snapshot);
  return (
    <div className="track-snapshot-row">
      <div className="track-snapshot-row__head">
        <strong>{snapshot.research_date}</strong>
        <TrackBadges grade={snapshot.track_grade} tier={snapshot.heat_tier} />
      </div>
      <div className="track-snapshot-row__cycles">
        {scores.map((row) => (
          <span key={row.key}>
            {row.label} {row.value === null ? "—" : row.value.toFixed(1)}
          </span>
        ))}
      </div>
      {snapshot.core_judgment ? <p>{snapshot.core_judgment}</p> : null}
      <div className="track-snapshot-row__foot">
        <span>综合 {snapshot.overall_score == null ? "—" : snapshot.overall_score.toFixed(2)}</span>
        <span>主导 {trackLabel(TRACK_CYCLE_LABELS, snapshot.headline_cycle)}</span>
        {snapshot.researcher_code ? <span>{snapshot.researcher_code}</span> : null}
      </div>
    </div>
  );
}

function StocksSection({ detail }: { detail: TrackDetail }) {
  const navigate = useNavigate();
  const rows = detailStocks(detail).filter((item) => item.status === "active");
  if (!rows.length) {
    return <SectionCard title="关联标的"><EmptyState title="暂无关联标的" detail="在 Web 端确认赛道与标的的绑定关系" /></SectionCard>;
  }
  return (
    <SectionCard title="关联标的">
      {rows.map((item) => (
        <ListRow
          key={item.id}
          title={item.stock_name?.trim() || item.stock_code?.trim() || `Stock ${item.stock_id}`}
          meta={[item.stock_code, item.relation_type, item.reason].filter(Boolean).join(" · ")}
          onClick={() => navigate(`/stocks/${item.stock_id}`)}
        />
      ))}
    </SectionCard>
  );
}

function MaterialsSection({ detail }: { detail: TrackDetail }) {
  const navigate = useNavigate();
  const materials = detailMaterials(detail);
  // 详情接口只回最近若干条材料，总数走 summary，截断时要说清楚，否则会被当成材料丢了。
  const total = detail?.summary?.material_count;
  const truncated = typeof total === "number" && total > materials.length;
  if (!materials.length) {
    return <SectionCard title="赛道材料"><EmptyState title="暂无材料" detail="材料来自信息流和知识笔记" /></SectionCard>;
  }
  return (
    <SectionCard
      title="赛道材料"
      action={truncated ? <span className="section-card__hint">近 {materials.length} 条 · 共 {total} 条</span> : undefined}
    >
      <div className="material-list">
        {materials.map((item) => (
          <MaterialCard
            key={item.id}
            item={{
              id: item.id,
              owner: "track",
              direction: item.direction,
              title: item.material_title || "未命名材料",
              summary: item.material_summary,
              sourceName: item.material_source_name,
              materialTime: item.material_time
            }}
            onOpen={(card) => navigate(materialDetailPath(card))}
          />
        ))}
      </div>
    </SectionCard>
  );
}
