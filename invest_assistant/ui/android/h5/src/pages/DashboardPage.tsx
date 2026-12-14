import { useInfiniteQuery, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpDown, ChevronRight } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { mobileApi, type MarketRankingType, type MarketRankingWindow } from "../api/mobileApi";
import { dashboardTabs } from "../app/navigation";
import { marketSession, shanghaiClock } from "./marketSession";
import { rememberTaskTab, type TaskTab } from "./tasksViewState";
import { DashboardMaterialFeed, type DashboardMaterialItem } from "../components/DashboardMaterialFeed";
import { materialDetailPath } from "../components/MaterialCard";
import { HorizontalTabPager, type HorizontalTabPagerHandle } from "../components/HorizontalTabPager";
import { MobilePageFrame } from "../components/MobilePageFrame";
import type { PagerMotionSink } from "../components/pagerMotion";
import { PullToRefresh } from "../components/PullToRefresh";
import { SecondaryNavigation } from "../components/SecondaryNavigation";
import { EmptyState, ErrorState, FloatingAddButton, ListRow, LoadingState, Metric, SectionCard } from "../components/Ui";
import {
  DEFAULT_POOL_STATUS,
  DEFAULT_STOCK_TAB_VIEW,
  POOL_STATUS_OPTIONS,
  STOCK_TAB_VIEWS,
  filterPoolByStatus,
  nextPoolSort,
  poolSortLabel,
  nextPoolPage,
  poolPageLayout,
  badgeTierClass,
  investmentLevelTier,
  poolCardBadgeSet,
  trendLevelTier,
  valuationSpaceTier,
  poolStatusCounts,
  sortPool,
  type PoolCardBadgeSet,
  type PoolSortKey,
  type PoolStatusKey,
  type StockTabView
} from "./stockPoolGroups";
import {
  TRACK_CYCLE_LABELS,
  TRACK_CYCLE_DIRECTIONS,
  TRACK_INDUSTRY_PHASE_LABELS,
  TRACK_MARKET_PHASE_LABELS,
  TRACK_STATUS_OPTIONS,
  TRACK_TAB_VIEWS,
  buildTrackRow,
  filterTracksByStatus,
  nextTrackSort,
  sortTracks,
  trackLabel,
  trackStatusCounts,
  trackSortLabel,
  type TrackSortKey,
  type TrackStatusKey,
  type TrackTabView
} from "./trackLibraryGroups";
import {
  lastDashboardPortfolio,
  lastDashboardTab,
  lastPoolSort,
  lastPoolStatus,
  lastStockView,
  lastTrackSort,
  lastTrackStatus,
  lastTrackView,
  rememberDashboardPortfolio,
  rememberDashboardTab,
  rememberPortfolioScroll,
  rememberPoolSort,
  rememberPoolStatus,
  rememberStockView,
  rememberTrackSort,
  rememberTrackStatus,
  rememberTrackView,
  takePortfolioScroll
} from "./dashboardViewState";
import type { TagHeat } from "../types/api";
import { ADVICE_STATUS_LABELS, REASON_TYPE_LABELS, adviceActionLabel, tradeDeltaLabel } from "./tradeRecord";
import { formatDateTime, formatModule, formatMoney, formatNumber } from "../utils/format";

type DashboardTab = typeof dashboardTabs[number]["key"];
const PortfolioTreemap = lazy(() => import("../components/PortfolioTreemap").then((module) => ({ default: module.PortfolioTreemap })));

function rankMovementDisplay(item: Pick<TagHeat, "rank_change" | "rank_movement">) {
  if (item.rank_movement === "new") return { value: "new", tone: "neutral" } as const;
  const change = Number(item.rank_change);
  if (!Number.isFinite(change) || change === 0) return { value: "--", tone: "neutral" } as const;
  return change > 0
    ? { value: `+${change}`, tone: "up" } as const
    : { value: String(change), tone: "down" } as const;
}

/**
 * 欢迎卡第三行的待办计数，口径与待办页四个页签逐一对齐。分页接口只取 1 条拿 total；
 * 待导入报告接口不分页，直接数长度。缓存键单独放在 task-counts 下，不混进待办页
 * 那几个列表的键：推荐词审核页会把 ai-tag-suggestions 下的缓存一律当分页列表改写。
 */
const TASK_COUNT_SOURCES = [
  {
    key: "suggestions",
    label: "推荐词待审",
    count: (signal: AbortSignal) => mobileApi.aiTagSuggestions({ status: "pending", limit: 1, offset: 0 }, signal).then((page) => page.total)
  },
  { key: "pending-reports", label: "报告待处理", count: (signal: AbortSignal) => mobileApi.pendingReports(signal).then((rows) => rows.length) },
  {
    key: "notes",
    label: "笔记待归档",
    count: () => mobileApi.notes({ limit: 1, offset: 0, status: "active", ungrouped: true, note_type: "mcp" }).then((page) => page.total)
  },
  { key: "alerts", label: "预警未读", count: (signal: AbortSignal) => mobileApi.unreadAlerts(0, 1, signal).then((page) => page.total) }
] as const satisfies readonly { key: TaskTab; label: string; count: (signal: AbortSignal) => Promise<number> }[];

export function DashboardPage() {
  const [tab, setTab] = useState<DashboardTab>(() => lastDashboardTab() as DashboardTab);
  const pager = useRef<HorizontalTabPagerHandle<DashboardTab>>(null);
  const navigationMotion = useRef<PagerMotionSink | null>(null);
  return (
    <MobilePageFrame navigation={<SecondaryNavigation ref={navigationMotion} items={dashboardTabs} activeKey={tab} onChange={(key) => pager.current?.requestChange(key)} />}>
      <HorizontalTabPager ref={pager} items={dashboardTabs} activeKey={tab} onChange={(key) => { rememberDashboardTab(key); setTab(key); }} motionSink={navigationMotion} renderPage={(key) => {
        if (key === "today") return <TodayDashboard onOpenPortfolio={() => pager.current?.requestChange("portfolio")} />;
        if (key === "market") return <MarketDashboard active={key === tab} />;
        if (key === "track") return <TrackDashboard active={key === tab} />;
        if (key === "stock") return <StockDashboard active={key === tab} />;
        return <PortfolioDashboard active={key === tab} />;
      }} />
    </MobilePageFrame>
  );
}

/**
 * 今日门面卡：日期为主、星期弱化跟在后面；右上角是 A 股交易状态；
 * 待处理按类型拆成数字，点一下直接进待办里对应的页签。
 * 背后两团预先模糊好的光斑加一层半透明白做出玻璃感，不用 backdrop-filter，滚动和横滑时零开销。
 */
function WelcomeCard({ stats, quoteTimes, onOpenTasks }: {
  stats: { key: TaskTab; label: string; count: number }[];
  quoteTimes: Array<string | null | undefined>;
  onOpenTasks: (key: TaskTab) => void;
}) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    // 倒计时精确到分钟，半分钟刷一次足够
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const session = marketSession(now, quoteTimes);
  const clock = shanghaiClock(now);
  const [, month, day] = clock.date.split("-").map(Number);
  const weekday = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"][clock.weekday];
  return (
    <section className="welcome-card">
      <i className="welcome-card__glow welcome-card__glow--a" aria-hidden="true" />
      <i className="welcome-card__glow welcome-card__glow--b" aria-hidden="true" />
      <div className="welcome-card__body">
        <header className="welcome-card__top">
          <span className="welcome-card__brand">投研工作台</span>
          <span className={`welcome-card__session${session.live ? " is-live" : ""}`}><i aria-hidden="true" />{session.label}</span>
        </header>
        <h2 className="welcome-card__date">{month}月{day}日<em>{weekday}</em></h2>
        {stats.length ? (
          <div className="welcome-card__stats">
            {stats.map((item) => (
              <button type="button" key={item.key} aria-label={`${item.label} ${item.count}`} onClick={() => onOpenTasks(item.key)}>
                {item.label}<b>{item.count}</b>
              </button>
            ))}
          </div>
        ) : <p className="welcome-card__hint">重要信息、风险事件和研究记录集中在这里。</p>}
      </div>
    </section>
  );
}

function TodayDashboard({ onOpenPortfolio }: { onOpenPortfolio: () => void }) {
  const navigate = useNavigate();
  // 今日三张卡同源：今日报告跟着 workbench-today 一起回，日界在后端按北京时间算。
  const market = useQuery({ queryKey: ["workbench-today"], queryFn: mobileApi.workbenchToday, staleTime: 300_000 });
  const portfolio = market.data?.portfolio_today;
  const todayReports = market.data?.today_reports;
  const reportTotal = todayReports?.total ?? 0;
  const reportItems = todayReports?.items ?? [];
  // 待办页处理完回到看板时页面会重新挂载，每次挂载都重数，计数才跟得上。
  const taskCounts = useQueries({
    queries: TASK_COUNT_SOURCES.map((source) => ({
      queryKey: ["task-counts", source.key],
      queryFn: ({ signal }: { signal: AbortSignal }) => source.count(signal),
      refetchOnMount: "always" as const
    }))
  });
  // 只列有待办的类型；某一类拉取失败就略过它，全都没有时退回原来的说明文案。
  const pendingStats = TASK_COUNT_SOURCES
    .map((source, index) => ({ key: source.key, label: source.label, count: taskCounts[index].data ?? 0 }))
    .filter((item) => item.count > 0);
  return (
    <PullToRefresh
      ariaLabel="今日看板下拉刷新"
      onRefresh={async () => {
        const [marketResult] = await Promise.all([market.refetch(), ...taskCounts.map((query) => query.refetch())]);
        if (marketResult.isError) throw marketResult.error;
      }}
    >
      <div className="page-stack">
      <WelcomeCard
        stats={pendingStats}
        quoteTimes={market.data?.market_indices.items.map((item) => item.quote_time) ?? []}
        onOpenTasks={(key) => { rememberTaskTab(key); navigate("/tasks"); }}
      />
      <SectionCard title="今日大盘">
        {market.isLoading ? <LoadingState /> : market.isError ? <ErrorState message="大盘行情加载失败" onRetry={() => void market.refetch()} /> : market.data?.market_indices.items.length ? (
          <div className="market-index-grid">
            {market.data.market_indices.items.map((item) => {
              const failed = item.status === "failed" || item.price === null || item.price === undefined;
              const tone = failed ? "flat" : (item.pct_chg ?? 0) > 0 ? "up" : (item.pct_chg ?? 0) < 0 ? "down" : "flat";
              return <article className={`market-index-card market-index-card--${tone}`} key={item.code}><header><strong>{item.name}</strong><span>{item.code}</span></header><b>{failed ? "--" : formatNumber(item.price, 2, true)}</b><footer><span>{failed ? "行情不可用" : formatSigned(item.change, "", true)}</span><span>{failed ? "--" : formatSigned(item.pct_chg, "%", true)}</span></footer><time>{formatDateTime(item.quote_time ?? item.updated_at)}</time></article>;
            })}
          </div>
        ) : <EmptyState title="暂无大盘行情" detail="等待行情任务写入数据" />}
      </SectionCard>
      {portfolio ? (
        <section
          className="section-card today-portfolio-card"
          role="button"
          tabIndex={0}
          onClick={onOpenPortfolio}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onOpenPortfolio();
            }
          }}
        >
          <header className="section-card__header">
            <h2>今日组合</h2>
            <ChevronRight size={16} className="section-card__chevron" aria-hidden="true" />
          </header>
          <div className="today-portfolio-total">
            <span>总市值</span>
            <strong>{formatMoney(portfolio.total_value)}</strong>
          </div>
          <div className="today-portfolio-stats">
            <span>今日盈亏 <b className={valueTone(portfolio.day_pnl)}>{formatSignedMoney(portfolio.day_pnl)}</b></span>
            <span>今日涨跌幅 <b className={valueTone(portfolio.day_pct)}>{formatSigned(portfolio.day_pct, "%", true)}</b></span>
            <span>{portfolio.portfolio_count} 个组合 · {portfolio.position_count} 个持仓</span>
            <time>报价 {formatDateTime(portfolio.latest_quote_time)}</time>
          </div>
        </section>
      ) : null}
      <SectionCard
        title="今日报告"
        action={
          <span className="section-card__actions">
            {/* 卡片只显示前几篇，标题却叫"今日报告"，截断时必须把总数说出来 */}
            {reportTotal > reportItems.length ? <em className="section-card__hint">近 {reportItems.length} 篇 · 共 {reportTotal} 篇</em> : null}
            <button className="text-button" onClick={() => navigate("/reports")}>全部</button>
          </span>
        }
      >
        {market.isLoading ? <LoadingState /> : market.isError ? (
          <ErrorState message="今日报告加载失败" onRetry={() => void market.refetch()} />
        ) : reportItems.length ? reportItems.map((item) => (
          <ListRow
            key={item.id}
            title={item.title}
            // 凌晨 3 点入库的那篇日报内容是昨天的，标题日期会比入库日期早一天，
            // 所以把入库时间显示出来，免得对着"今日报告"里的昨日标题发愣。
            meta={[formatModule(item.source_module), item.created_at ? formatDateTime(item.created_at) : null].filter(Boolean).join(" · ")}
            onClick={() => navigate(`/reports/${item.id}`)}
          />
        )) : <EmptyState title="今天还没有新报告" detail="市场雷达日报每天凌晨 3 点生成，研究回流导入后也会出现在这里" />}
      </SectionCard>
      </div>
    </PullToRefresh>
  );
}

/**
 * 热度排行筛选器与标的页的视图切换器同样沉底：排行条数随类型和时间窗口变化，
 * 跟着内容走就会忽上忽下，条数多时还会被挤出首屏。挂到 body 上做 fixed 的理由
 * 与 StockDashboard 一致，只有当前 tab 渲染它，避免预渲染的相邻页把它带出来。
 */
function MarketDashboard({ active }: { active: boolean }) {
  const [rankingType, setRankingType] = useState<MarketRankingType>("all");
  const [rankingWindow, setRankingWindow] = useState<MarketRankingWindow>("7d");
  const rankings = useQuery({
    queryKey: ["market-rankings", rankingType, rankingWindow],
    queryFn: () => mobileApi.marketRankings(rankingType, rankingWindow),
    staleTime: 300_000
  });
  /** 排行只有这一个查询，refetch 天然跟着当前的类型和时间窗口走。 */
  const refresh = async () => {
    const result = await rankings.refetch();
    if (result.isError) throw result.error;
  };
  return (
    <PullToRefresh ariaLabel="市场页下拉刷新" onRefresh={refresh}>
      <div className="page-stack market-filter-stack">
        <SectionCard className="market-ranking-card dashboard-flat-section">
          <div className="market-ranking-content" aria-live="polite">
            {rankings.isLoading ? <LoadingState /> : rankings.isError ? (
              <ErrorState message="热度排行加载失败" onRetry={() => void rankings.refetch()} />
            ) : rankings.data?.length ? (
              rankings.data.slice(0, 10).map((item) => {
                const movement = rankMovementDisplay(item);
                return <ListRow
                  key={item.tag_id}
                  title={`${item.rank_no}. ${item.tag?.name ?? "未命名标签"}`}
                  meta={`${item.trigger_count} 次触发 · ${item.source_count} 来源`}
                  trailing={(
                    <div className="market-ranking-metrics">
                      <strong className="score">{formatNumber(item.heat_score, 1)}</strong>
                      <span className="market-ranking-movement">
                        <span>位次变化</span>
                        <strong className={`market-ranking-movement--${movement.tone}`}>{movement.value}</strong>
                      </span>
                    </div>
                  )}
                />;
              })
            ) : <EmptyState title="暂无热度排行" detail="等待热度快照生成" />}
          </div>
        </SectionCard>
        {active ? createPortal(
          <div className="float-bar market-filter-bar" data-swipe-ignore="true">
            <div className="float-bar__group" role="group" aria-label="排行榜类型">
              {([
                ["all", "市场"],
                ["track", "赛道"],
                ["stock", "标的"]
              ] as const).map(([value, label]) => (
                <button type="button" className={rankingType === value ? "is-active" : ""} aria-pressed={rankingType === value} onClick={() => setRankingType(value)} key={value}>{label}</button>
              ))}
            </div>
            <i className="float-bar__divider" aria-hidden="true" />
            <div className="float-bar__group" role="group" aria-label="时间范围">
              {(["24h", "7d", "30d"] as const).map((value) => (
                <button type="button" className={rankingWindow === value ? "is-active" : ""} aria-pressed={rankingWindow === value} onClick={() => setRankingWindow(value)} key={value}>{value}</button>
              ))}
            </div>
          </div>,
          document.body
        ) : null}
      </div>
    </PullToRefresh>
  );
}

/**
 * 赛道页和标的页同构：底部分段器切「赛道库 / 赛道材料」，分段器 portal 到 body，
 * 原因见下面 StockDashboard 的注释——横滑容器的 transform 会让页内 fixed 失效。
 */
function TrackDashboard({ active }: { active: boolean }) {
  const [view, setView] = useState<TrackTabView>(lastTrackView);
  const client = useQueryClient();
  const refresh = async () => {
    const queryKey = view === "materials" ? ["track-materials"] : ["track-library"];
    if (view === "materials") {
      client.setQueryData<{ pages: unknown[]; pageParams: unknown[] }>(queryKey, (current) => current ? {
        ...current,
        pages: current.pages.slice(0, 1),
        pageParams: current.pageParams.slice(0, 1)
      } : current);
    }
    await client.refetchQueries({ queryKey, exact: view === "materials" });
    const failed = client.getQueryCache().findAll({ queryKey }).find((entry) => entry.state.status === "error");
    if (failed) throw failed.state.error;
  };
  return (
    <PullToRefresh ariaLabel="赛道页下拉刷新" onRefresh={refresh}>
      <div className="page-stack track-view-stack">
        {view === "materials" ? <TrackMaterialsView /> : <TrackLibraryView />}
        {active ? createPortal(
          <div className="float-bar stock-view-bar" data-swipe-ignore="true">
            <div className="float-bar__group" role="group" aria-label="赛道视图">
              {TRACK_TAB_VIEWS.map((item) => (
                <button
                  type="button"
                  key={item.value}
                  className={view === item.value ? "is-active" : ""}
                  aria-pressed={view === item.value}
                  onClick={() => { rememberTrackView(item.value); setView(item.value); }}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>,
          document.body
        ) : null}
      </div>
    </PullToRefresh>
  );
}

function TrackLibraryView() {
  const navigate = useNavigate();
  const [status, setStatus] = useState<TrackStatusKey>(lastTrackStatus);
  const [sort, setSort] = useState<TrackSortKey>(lastTrackSort);
  // 赛道总量是十几条量级，一次取回在端上分档排序，不做分页。
  // 归档不在移动端出现，接口默认就不返回，这里也不再按状态分别取数。
  const listQuery = useQuery({
    queryKey: ["track-library"],
    queryFn: () => mobileApi.trackList(50),
    staleTime: 300_000
  });
  const rows = (listQuery.data ?? []).map(buildTrackRow);
  const counts = trackStatusCounts(rows);
  const visible = sortTracks(filterTracksByStatus(rows, status), sort);
  return (
    <SectionCard className="dashboard-flat-section track-library-section">
      {/* 状态分档和排序共一行：赛道只有三档状态，两组并排还有余量，省掉一整行高度。 */}
      <div className="track-filter-bar" data-swipe-ignore="true">
        <div className="pill-segments pill-segments--compact" role="group" aria-label="赛道状态分组">
          {TRACK_STATUS_OPTIONS.map((option) => (
            <button
              type="button"
              key={option.value}
              className={status === option.value ? "is-active" : ""}
              aria-pressed={status === option.value}
              onClick={() => { rememberTrackStatus(option.value); setStatus(option.value); }}
            >
              {option.label}{counts[option.value] === undefined ? null : <i>{counts[option.value]}</i>}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="track-sort-toggle"
          aria-label={`赛道排序：${trackSortLabel(sort)}`}
          title={`按${sort === "heat" ? "资金热度" : trackSortLabel(sort)}排序，点击切换${trackSortLabel(nextTrackSort(sort))}`}
          onClick={() => {
            const next = nextTrackSort(sort);
            rememberTrackSort(next);
            setSort(next);
          }}
        >
          <ArrowUpDown size={13} aria-hidden="true" />
          {trackSortLabel(sort)}
        </button>
      </div>
      {listQuery.isLoading ? <LoadingState /> : listQuery.isError ? (
        <ErrorState message="赛道库加载失败" onRetry={() => void listQuery.refetch()} />
      ) : visible.length ? (
        <div className="track-list">
          {visible.map((row) => (
            <button type="button" className="track-list-row" key={row.id} onClick={() => navigate(`/tracks/${row.id}`)}>
              <div className="track-list-row__head">
                <strong>{row.name}</strong>
                {/* 两个角标：评级说值不值得配研究精力，T 级说市场是不是已经在交易它。
                    两者经常背离，所以并排显示，不合成一个。 */}
                {row.researched ? (
                  <span className="track-badges">
                    <i className={`track-badge track-badge--grade-${row.grade}`}>{row.grade}</i>
                    {row.heatTier ? <i className={`track-badge track-badge--tier-${row.heatTier}`}>{row.heatTier}</i> : null}
                  </span>
                ) : (
                  <span className="track-badges"><i className="track-badge track-badge--empty">待研究</i></span>
                )}
              </div>
              <p className="track-list-row__judgment">{row.coreJudgment}</p>
              <div className="track-list-row__meta">
                <span>{trackLabel(TRACK_INDUSTRY_PHASE_LABELS, row.industryPhase)}·{trackLabel(TRACK_MARKET_PHASE_LABELS, row.marketPhase)}</span>
                <span>{row.overallScore === null ? "—分" : `${row.overallScore.toFixed(1)}分`}</span>
                {(["short", "mid", "long"] as const).map((cycle) => {
                  const direction = row.cycleViews[cycle]?.direction;
                  const label = direction ? TRACK_CYCLE_DIRECTIONS[direction] ?? "—" : "—";
                  return <span key={cycle} aria-label={`${TRACK_CYCLE_LABELS[cycle]}${label}`}>
                    {TRACK_CYCLE_LABELS[cycle][0]}·<em data-direction={direction}>{label}</em>
                  </span>;
                })}
              </div>
            </button>
          ))}
        </div>
      ) : <EmptyState title="该分组下暂无赛道" detail="切换上方分组查看其他赛道" />}
    </SectionCard>
  );
}

function TrackMaterialsView() {
  const client = useQueryClient();
  const navigate = useNavigate();
  const query = useInfiniteQuery({
    queryKey: ["track-materials"],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => mobileApi.trackMaterials(pageParam, 10),
    getNextPageParam: (lastPage) =>
      lastPage.has_more ? lastPage.offset + lastPage.items.length : undefined,
    staleTime: 300_000
  });
  const items: DashboardMaterialItem[] = query.data?.pages.flatMap((page) => page.items.map((item) => ({
    id: item.id,
    owner: "track" as const,
    entityId: item.track_id,
    entityName: item.track_name ?? "赛道",
    direction: item.direction,
    title: item.material_title,
    summary: item.material_summary,
    sourceName: item.material_source_name,
    materialTime: item.material_time
  }))) ?? [];
  void client;
  return (
    <SectionCard className="dashboard-flat-section">
      {query.isLoading ? <LoadingState /> : query.isError && !query.data ? (
        <ErrorState message="最新材料加载失败" onRetry={() => void query.refetch()} />
      ) : (
        <DashboardMaterialFeed
          items={items}
          hasNextPage={query.hasNextPage}
          isFetchingNextPage={query.isFetchingNextPage}
          isFetchNextPageError={query.isFetchNextPageError}
          onLoadMore={() => void query.fetchNextPage()}
          onOpen={(item) => navigate(materialDetailPath(item))}
        />
      )}
    </SectionCard>
  );
}

/**
 * 视图分段器挂到 body 上做 fixed：横滑分页容器带 transform 和 contain，
 * 页内的 fixed 会以分页容器为包含块，sticky 又要靠整列高度撑，都不稳。
 * 只有当前 tab 渲染它，避免相邻预渲染页把分段器带到别的 tab 上。
 */
function StockDashboard({ active }: { active: boolean }) {
  const [view, setView] = useState<StockTabView>(lastStockView);
  const client = useQueryClient();
  /**
   * 两个视图各自持有查询，一次下拉只刷当前视图：材料流顺带把分页收回第一页，
   * 标的池是一次性拉全量，重拉即可，卡片翻页位置由 poolPageLayout 取模兜底。
   * 标的池按常规/回收站分成两个 key，所以按前缀匹配刷新，不能用 exact。
   */
  const refresh = async () => {
    const queryKey = view === "materials" ? ["stock-materials"] : ["stock-pool"];
    if (view === "materials") {
      client.setQueryData<{ pages: unknown[]; pageParams: unknown[] }>(queryKey, (current) => current ? {
        ...current,
        pages: current.pages.slice(0, 1),
        pageParams: current.pageParams.slice(0, 1)
      } : current);
    }
    await client.refetchQueries({ queryKey, exact: view === "materials" });
    const failed = client.getQueryCache().findAll({ queryKey }).find((entry) => entry.state.status === "error");
    if (failed) throw failed.state.error;
  };
  return (
    <PullToRefresh ariaLabel="标的页下拉刷新" onRefresh={refresh}>
      <div className="page-stack stock-view-stack">
        {view === "materials" ? <StockMaterialsView /> : <StockPoolView />}
        {active ? createPortal(
          <div className="float-bar stock-view-bar" data-swipe-ignore="true">
            <div className="float-bar__group" role="group" aria-label="标的视图">
              {STOCK_TAB_VIEWS.map((item) => (
                <button
                  type="button"
                  key={item.value}
                  className={view === item.value ? "is-active" : ""}
                  aria-pressed={view === item.value}
                  onClick={() => { rememberStockView(item.value); setView(item.value); }}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>,
          document.body
        ) : null}
      </div>
    </PullToRefresh>
  );
}

function StockPoolView() {
  const navigate = useNavigate();
  const [status, setStatus] = useState<PoolStatusKey>(lastPoolStatus);
  const [sort, setSort] = useState<PoolSortKey>(lastPoolSort);
  const [page, setPage] = useState(0);
  const query = useQuery({
    queryKey: ["stock-pool", "active"],
    queryFn: () => mobileApi.stockPool(50),
    staleTime: 300_000
  });
  const items = query.data ?? [];
  const counts = poolStatusCounts(items);
  // 排序在筛选之后、分页之前：分档计数走的是未排序的原始列表，两边互不影响。
  const visible = sortPool(filterPoolByStatus(items, status), sort);
  const layout = poolPageLayout(visible, page);
  return (
    <SectionCard className="dashboard-flat-section stock-pool-section">
      <div className="pill-segments pill-segments--compact" data-swipe-ignore="true" role="group" aria-label="标的池状态">
        {POOL_STATUS_OPTIONS.map((option) => (
          <button
            type="button"
            key={option.value}
            className={status === option.value ? "is-active" : ""}
            aria-pressed={status === option.value}
            onClick={() => { rememberPoolStatus(option.value); setStatus(option.value); setPage(0); }}
          >
            {option.label}<i>{counts[option.value]}</i>
          </button>
        ))}
        <button
          type="button"
          className="pool-sort-toggle"
          aria-label={`排序：${poolSortLabel(sort)}，点击切换为${poolSortLabel(nextPoolSort(sort))}`}
          onClick={() => { const next = nextPoolSort(sort); rememberPoolSort(next); setSort(next); setPage(0); }}
        >
          <ArrowUpDown size={12} aria-hidden="true" />{poolSortLabel(sort)}
        </button>
      </div>
      {query.isLoading ? <LoadingState /> : query.isError ? (
        <ErrorState message="标的池加载失败" onRetry={() => void query.refetch()} />
      ) : visible.length ? (
        <>
          <div className="pool-card-grid">
            {layout.cards.map((item) => (
              <button type="button" className="pool-card" key={item.id} onClick={() => navigate(`/stocks/${item.stock_id}`)}>
                {/* 红点贴在名称右上角，像角标一样跟着名字走；名称过长时名称省略，红点不被挤掉。 */}
                <span className="pool-card__name">
                  <strong>{item.stock_name?.trim() || "未命名标的"}</strong>
                  {item.earnings_follow_up ? (
                    <i className="pool-card__follow-up-dot" aria-label={`${item.earnings_follow_up.report_period} 财报待研究`} />
                  ) : null}
                </span>
                <span>{item.stock_code?.trim() || "--"}</span>
                <PoolCardBadges badges={poolCardBadgeSet(item)} />
              </button>
            ))}
            {layout.showPager ? (
              <button
                type="button"
                className="pool-card pool-card--pager"
                aria-label={`${layout.page + 1 === layout.totalPages ? "回到首页" : "下一页"}，当前第 ${layout.page + 1} 页，共 ${layout.totalPages} 页`}
                onClick={() => setPage(nextPoolPage(layout.page, layout.totalPages))}
              >
                <strong>{layout.page + 1 === layout.totalPages ? "回到首页" : "下一页"}</strong>
                <span>{layout.page + 1}/{layout.totalPages}</span>
              </button>
            ) : null}
          </div>
          {items.length >= 50 ? <p className="pool-limit-hint">仅展示前 50 个标的，更多标的请在 Web 端查看。</p> : null}
        </>
      ) : <EmptyState title="该状态下暂无标的" detail="切换上方分组查看其他标的" />}
    </SectionCard>
  );
}

/**
 * 角标独占代码下面一行，横排左对齐：三个维度按趋势、等级、空间固定顺序，
 * 位置即维度。压在名称四角时既要给名称预留宽度又要防叠字，挪下来两边都不用让。
 */
function PoolCardBadges({ badges }: { badges: PoolCardBadgeSet }) {
  const { level, space, trend } = badges;
  // 一个角标都没有时也留着这一行：角标行高度恒定，同一屏卡片的文字才不会各自高低。
  return (
    <span className="pool-card__badges">
      {trend ? (
        <i className={`pool-card__badge ${badgeTierClass(trendLevelTier(trend))}`} aria-label={`趋势等级 ${trend}`}>{trend}</i>
      ) : null}
      {level ? (
        <i className={`pool-card__badge ${badgeTierClass(investmentLevelTier(level))}`.trimEnd()} aria-label={`投资等级 ${level}`}>{level}</i>
      ) : null}
      {space ? (
        <i className={`pool-card__badge ${badgeTierClass(valuationSpaceTier(space))}`} aria-label={`三年空间 ${space}`}>{space}</i>
      ) : null}
    </span>
  );
}

function StockMaterialsView() {
  const navigate = useNavigate();
  const query = useInfiniteQuery({
    queryKey: ["stock-materials"],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => mobileApi.stockMaterials(pageParam, 10),
    getNextPageParam: (lastPage) =>
      lastPage.has_more ? lastPage.offset + lastPage.items.length : undefined,
    staleTime: 300_000
  });
  const items: DashboardMaterialItem[] = query.data?.pages.flatMap((page) => page.items.map((item) => ({
    id: item.id,
    owner: "stock" as const,
    entityId: item.stock_id,
    entityName: item.stock_name ?? "标的",
    entityCode: item.stock_code,
    direction: item.impact_direction,
    title: item.material_title,
    summary: item.material_summary,
    sourceName: item.material_source_name,
    materialTime: item.material_time
  }))) ?? [];
  return (
    <SectionCard className="dashboard-flat-section">
      {query.isLoading ? <LoadingState /> : query.isError && !query.data ? (
        <ErrorState message="最新材料加载失败" onRetry={() => void query.refetch()} />
      ) : (
        <DashboardMaterialFeed
          items={items}
          hasNextPage={query.hasNextPage}
          isFetchingNextPage={query.isFetchingNextPage}
          isFetchNextPageError={query.isFetchNextPageError}
          onLoadMore={() => void query.fetchNextPage()}
          onOpen={(item) => navigate(materialDetailPath(item))}
        />
      )}
    </SectionCard>
  );
}

function PortfolioDashboard({ active }: { active: boolean }) {
  const navigate = useNavigate();
  const [portfolioId, setPortfolioIdState] = useState<number | null>(lastDashboardPortfolio);
  const setPortfolioId = (id: number | null) => {
    rememberDashboardPortfolio(id);
    setPortfolioIdState(id);
  };
  const overview = useQuery({ queryKey: ["portfolio-overview", portfolioId], queryFn: () => mobileApi.portfolioOverview(portfolioId), staleTime: 300_000 });
  const trades = useQuery({ queryKey: ["portfolio-trades", portfolioId], queryFn: () => mobileApi.recentPositionChanges(portfolioId), staleTime: 300_000 });
  const advice = useQuery({ queryKey: ["portfolio-advice", portfolioId], queryFn: () => mobileApi.recentAdvice(portfolioId), staleTime: 300_000 });
  useEffect(() => {
    if (!active || !overview.data) return;
    const target = takePortfolioScroll();
    if (target === null) return;
    let resizeTimer: number | null = null;
    const restore = () => window.scrollTo({ top: target, behavior: "auto" });
    const onResize = () => {
      restore();
      window.removeEventListener("resize", onResize);
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
    };
    const frame = window.requestAnimationFrame(() => {
      restore();
      // 记调仓页隐藏原生底栏导致视口临时变高，返回首帧若被最大滚动高度截断，等一次 resize 再补回
      if (window.scrollY < target - 1) {
        window.addEventListener("resize", onResize);
        resizeTimer = window.setTimeout(() => window.removeEventListener("resize", onResize), 450);
      }
    });
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
    };
  }, [active, overview.data]);
  if (overview.isLoading) return <LoadingState />;
  if (overview.isError) return <ErrorState onRetry={() => void overview.refetch()} />;
  const summary = overview.data?.summary;
  const pieItems = overview.data?.pie_items ?? [];
  return (
    <PullToRefresh
      ariaLabel="组合页下拉刷新"
      onRefresh={async () => {
        const [result] = await Promise.all([overview.refetch(), trades.refetch(), advice.refetch()]);
        if (result.isError) throw result.error;
      }}
    >
      <div className="page-stack portfolio-dashboard-mobile">
        <div className="metric-grid">
          <Metric label="总市值" value={formatMoney(summary?.total_value)} />
          <Metric label="持仓市值" value={formatMoney(summary?.position_market_value)} />
          <Metric label="现金余额" value={formatMoney(summary?.cash_amount)} />
          <Metric label="月度盈亏" value={formatMoney(summary?.month_pnl)} tone={(summary?.month_pnl ?? 0) >= 0 ? "up" : "down"} />
        </div>
        <SectionCard title="今日表现">
          <div className="portfolio-day-row">
            <span className={(summary?.day_pnl ?? 0) >= 0 ? "positive" : "negative"}>{formatSignedMoney(summary?.day_pnl)}</span>
            <span className={(summary?.day_pct ?? 0) >= 0 ? "positive" : "negative"}>{formatSigned(summary?.day_pct, "%", true)}</span>
          </div>
        </SectionCard>
        <SectionCard title="持仓热力图">
          {pieItems.length ? (
            <Suspense fallback={<LoadingState />}>
              <PortfolioTreemap items={pieItems.map((item) => ({
                name: item.label,
                marketValue: item.market_value,
                weight: item.weight,
                dayPct: item.day_pct
              }))} />
            </Suspense>
          ) : <EmptyState title="暂无持仓数据" />}
        </SectionCard>
        <SectionCard title="最近调仓">
          {trades.isError ? <ErrorState onRetry={() => void trades.refetch()} /> : trades.data?.length ? (
            <div className="recent-trades">
              {trades.data.map((item) => (
                <div className="recent-trade" key={item.id}>
                  <time>{item.change_date.slice(5)}</time>
                  <strong>{item.stock_name || item.stock_code}{portfolioId === null && item.portfolio_name ? <small>{item.portfolio_name}</small> : null}</strong>
                  <span className={item.quantity_after === 0 ? "" : valueTone(item.quantity_delta)}>{tradeDeltaLabel(item)}</span>
                  <em>{item.researcher_name || item.researcher_code || (item.reason_type ? REASON_TYPE_LABELS[item.reason_type] ?? item.reason_type : "—")}</em>
                </div>
              ))}
            </div>
          ) : <EmptyState title={trades.isLoading ? "加载中" : "暂无调仓记录"} />}
        </SectionCard>
        <SectionCard title="最近建议">
          {advice.isError ? <ErrorState onRetry={() => void advice.refetch()} /> : advice.data?.length ? (
            <div className="recent-trades">
              {advice.data.map((item) => (
                <button
                  type="button"
                  className="recent-trade recent-trade--advice"
                  key={item.id}
                  disabled={item.status === "executed"}
                  onClick={() => {
                    rememberPortfolioScroll(window.scrollY);
                    navigate("/portfolio/trade/new", { state: { advice: item } });
                  }}
                >
                  <time>{item.target_trade_date.slice(5)}</time>
                  <strong>{item.stock_name || item.stock_code}<small className="recent-trade-researcher">{item.researcher_name || item.researcher_code || "未标注研究员"}</small></strong>
                  <span className={item.action === "add" ? "positive" : "negative"}>{adviceActionLabel(item)}</span>
                  <em className={`advice-status--${item.status}`}>{ADVICE_STATUS_LABELS[item.status]}</em>
                </button>
              ))}
            </div>
          ) : <EmptyState title={advice.isLoading ? "加载中" : "近 10 天暂无调仓建议"} />}
        </SectionCard>
        {active ? createPortal(
          <FloatingAddButton
            label="记调仓"
            onClick={() => {
              rememberPortfolioScroll(window.scrollY);
              navigate(portfolioId ? `/portfolio/trade/new?portfolio_id=${portfolioId}` : "/portfolio/trade/new");
            }}
          />,
          document.body
        ) : null}
        <SectionCard title="组合选择">
          <div className="portfolio-segments" role="group" aria-label="组合选择">
            <button type="button" className={portfolioId === null ? "is-active" : ""} onClick={() => setPortfolioId(null)}>全部</button>
            {overview.data?.portfolio_options?.map((item) => <button type="button" className={portfolioId === item.id ? "is-active" : ""} onClick={() => setPortfolioId(item.id)} key={item.id}>{item.name}</button>)}
          </div>
        </SectionCard>
      </div>
    </PullToRefresh>
  );
}

function formatSigned(value?: number | null, suffix = "", fixed = false) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "--";
  const prefix = value > 0 ? "+" : "";
  return `${prefix}${formatNumber(value, 2, fixed)}${suffix}`;
}

function formatSignedMoney(value?: number | null) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "--";
  const prefix = value > 0 ? "+" : "";
  return `${prefix}${formatMoney(value)}`;
}

function valueTone(value?: number | null) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "";
  return value >= 0 ? "positive" : "negative";
}
