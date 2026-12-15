import { infiniteQueryOptions, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { X } from "lucide-react";
import { newsQueryForTab, type NewsSourceTab, type NewsTab } from "../api/filters";
import { mobileApi } from "../api/mobileApi";
import { DashboardMaterialFeed, type DashboardMaterialItem } from "../components/DashboardMaterialFeed";
import { materialDetailPath, type MaterialOwner } from "../components/MaterialCard";
import { useRestoreListPosition } from "../components/listReturn";
import { HorizontalTabPager, type HorizontalTabPagerHandle } from "../components/HorizontalTabPager";
import { MobilePageFrame } from "../components/MobilePageFrame";
import type { PagerMotionSink } from "../components/pagerMotion";
import { PullToRefresh } from "../components/PullToRefresh";
import { SecondaryNavigation } from "../components/SecondaryNavigation";
import { EmptyState, ErrorState, LoadingState, SectionCard } from "../components/Ui";
import type { MaterialDayStat, SourceItem } from "../types/api";
import { formatDateTime, formatDay } from "../utils/format";
import {
  NEWS_MATERIAL_VIEWS,
  lastNewsAuthor,
  lastNewsMaterialOwner,
  lastNewsTab,
  newsReturn,
  rememberNewsAuthor,
  rememberNewsMaterialOwner,
  rememberNewsTab
} from "./newsViewState";

const tabs = [
  { key: "all", label: "全部" },
  { key: "sentiment", label: "舆情" },
  { key: "important", label: "重要" },
  { key: "materials", label: "材料" },
  { key: "announcement", label: "公告" }
] as const;

// 作者筛选只作用在舆情页签：其他页签的 key 不带作者，切换作者不会让它们重拉。
function newsTimelineQuery(tab: NewsSourceTab, author = "") {
  const authorFilter = tab === "sentiment" && author ? author : "";
  return infiniteQueryOptions({
    queryKey: ["news", tab, authorFilter],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => mobileApi.news({ limit: 30, offset: pageParam, ...newsQueryForTab(tab), author: authorFilter || undefined }, signal),
    getNextPageParam: (last) => last.has_more ? last.offset + last.limit : undefined
  });
}

export function NewsPage() {
  const queryClient = useQueryClient();
  const [tab, setTabState] = useState<NewsTab>(lastNewsTab);
  const setTab = (next: NewsTab) => { rememberNewsTab(next); setTabState(next); };
  // 重要页签是最常切的那个，进页面就先在后台把首屏拉好，切过去直接出列表，不用再看一次加载态。
  useEffect(() => { void queryClient.prefetchInfiniteQuery(newsTimelineQuery("important")); }, [queryClient]);
  const pager = useRef<HorizontalTabPagerHandle<NewsTab>>(null);
  const navigationMotion = useRef<PagerMotionSink | null>(null);
  const [author, setAuthorState] = useState(lastNewsAuthor);
  const setAuthor = (next: string) => { rememberNewsAuthor(next); setAuthorState(next); };
  // 在任意页签点作者名，都跳到舆情页签只看这个人
  const selectAuthor = (name: string) => {
    setAuthor(name);
    pager.current?.requestChange("sentiment");
  };
  return (
    <MobilePageFrame navigation={<SecondaryNavigation ref={navigationMotion} items={tabs} activeKey={tab} onChange={(key) => pager.current?.requestChange(key)} />}>
      <HorizontalTabPager
        ref={pager}
        items={tabs}
        activeKey={tab}
        onChange={setTab}
        motionSink={navigationMotion}
        renderPage={(key) => key === "materials"
          ? <NewsMaterialsPanel active={key === tab} />
          : <NewsTimeline tab={key} author={author} onSelectAuthor={selectAuthor} onClearAuthor={() => setAuthor("")} />}
      />
    </MobilePageFrame>
  );
}

/**
 * 标的材料与赛道材料合在资讯「材料」页签下，底部浮动胶囊切「标的 / 赛道」。
 * 分段器 portal 到 body 上做 fixed：横滑分页容器带 transform 和 contain，
 * 只有当前页签激活时渲染，避免相邻预加载页把胶囊带到别的页签上。
 */
function NewsMaterialsPanel({ active }: { active: boolean }) {
  const [owner, setOwner] = useState<MaterialOwner>(lastNewsMaterialOwner);
  const client = useQueryClient();
  const refresh = async () => {
    const queryKey = owner === "stock" ? ["stock-materials"] : ["track-materials"];
    client.setQueryData<{ pages: unknown[]; pageParams: unknown[] }>(queryKey, (current) => current ? {
      ...current,
      pages: current.pages.slice(0, 1),
      pageParams: current.pageParams.slice(0, 1)
    } : current);
    await client.refetchQueries({ queryKey, exact: true });
    const failed = client.getQueryCache().findAll({ queryKey }).find((entry) => entry.state.status === "error");
    if (failed) throw failed.state.error;
  };
  return (
    <PullToRefresh ariaLabel="材料页下拉刷新" onRefresh={refresh}>
      <div className="page-stack news-materials-stack">
        <NewsMaterialsFeed key={owner} owner={owner} />
        {active ? createPortal(
          <div className="float-bar" data-swipe-ignore="true">
            <div className="float-bar__group" role="group" aria-label="材料类型">
              {NEWS_MATERIAL_VIEWS.map((item) => (
                <button
                  type="button"
                  key={item.value}
                  className={owner === item.value ? "is-active" : ""}
                  aria-pressed={owner === item.value}
                  onClick={() => { rememberNewsMaterialOwner(item.value); setOwner(item.value); }}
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

const NEWS_MATERIAL_PAGE_SIZE = 20;

function NewsMaterialsFeed({ owner }: { owner: MaterialOwner }) {
  const navigate = useNavigate();
  const query = useInfiniteQuery({
    queryKey: [owner === "stock" ? "stock-materials" : "track-materials"],
    initialPageParam: 0,
    queryFn: async ({ pageParam }): Promise<{
      items: DashboardMaterialItem[];
      dayStats: MaterialDayStat[];
      offset: number;
      has_more: boolean;
    }> => {
      if (owner === "stock") {
        const page = await mobileApi.stockMaterials(pageParam, NEWS_MATERIAL_PAGE_SIZE);
        return {
          offset: page.offset,
          has_more: page.has_more,
          dayStats: page.day_stats ?? [],
          items: page.items.map((item) => ({
            id: item.id,
            owner: "stock",
            entityId: item.stock_id,
            entityName: item.stock_name ?? "标的",
            entityCode: item.stock_code,
            direction: item.impact_direction,
            title: item.material_title,
            summary: item.material_summary,
            sourceName: item.material_source_name,
            materialTime: item.material_time ?? item.updated_at
          }))
        };
      }
      const page = await mobileApi.trackMaterials(pageParam, NEWS_MATERIAL_PAGE_SIZE);
      return {
        offset: page.offset,
        has_more: page.has_more,
        dayStats: page.day_stats ?? [],
        items: page.items.map((item) => ({
          id: item.id,
          owner: "track",
          entityId: item.track_id,
          entityName: item.track_name ?? "赛道",
          direction: item.direction,
          title: item.material_title,
          summary: item.material_summary,
          sourceName: item.material_source_name,
          materialTime: item.material_time ?? item.updated_at
        }))
      };
    },
    getNextPageParam: (lastPage) =>
      lastPage.has_more ? lastPage.offset + lastPage.items.length : undefined,
    staleTime: 300_000
  });
  const items = useMemo(() => {
    const map = new Map<number, DashboardMaterialItem>();
    query.data?.pages.flatMap((page) => page.items).forEach((item) => map.set(item.id, item));
    return [...map.values()];
  }, [query.data]);
  const dayStats = useMemo(() => {
    const merged: Record<string, MaterialDayStat> = {};
    query.data?.pages.forEach((page) => {
      page.dayStats.forEach((stat) => {
        if (!merged[stat.day]) merged[stat.day] = stat;
      });
    });
    return merged;
  }, [query.data]);
  return (
    <SectionCard className="dashboard-flat-section">
      {query.isLoading ? <LoadingState /> : query.isError && !query.data ? (
        <ErrorState message="最新材料加载失败" onRetry={() => void query.refetch()} />
      ) : (
        <DashboardMaterialFeed
          items={items}
          dayStats={dayStats}
          hasNextPage={query.hasNextPage}
          isFetchingNextPage={query.isFetchingNextPage}
          isFetchNextPageError={query.isFetchNextPageError}
          onLoadMore={() => void query.fetchNextPage()}
          onOpen={(item) => {
            rememberNewsTab("materials");
            navigate(materialDetailPath(item), { state: { fromSection: "news" } });
          }}
        />
      )}
    </SectionCard>
  );
}

function NewsTimeline({ tab, author, onSelectAuthor, onClearAuthor }: { tab: NewsSourceTab; author: string; onSelectAuthor: (name: string) => void; onClearAuthor: () => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const timelineQuery = newsTimelineQuery(tab, author);
  const query = useInfiniteQuery(timelineQuery);
  const authorFilter = tab === "sentiment" ? author : "";
  const sectionRef = useRef<HTMLElement>(null);
  const items = useMemo(() => {
    const map = new Map<number, NonNullable<typeof query.data>["pages"][number]["items"][number]>();
    query.data?.pages.flatMap((page) => page.items).forEach((item) => map.set(item.id, item));
    return [...map.values()];
  }, [query.data]);
  // sticky 只在父容器范围内吸附：日期标题必须和当天全部条目同处一个容器，
  // 放进单条的容器里，那一条滚出去标题就跟着走了。
  const days = useMemo(() => {
    const groups: { day: string; items: typeof items }[] = [];
    items.forEach((item) => {
      const day = formatDay(item.publish_time ?? item.created_at);
      const last = groups.at(-1);
      if (last?.day === day) last.items.push(item);
      else groups.push({ day, items: [item] });
    });
    return groups;
  }, [items]);
  const refresh = async () => {
    queryClient.setQueryData(timelineQuery.queryKey, (current: typeof query.data) => current ? {
      ...current,
      pages: current.pages.slice(0, 1),
      pageParams: current.pageParams.slice(0, 1)
    } : current);
    await query.refetch();
  };
  useRestoreListPosition(sectionRef, !query.isLoading, newsReturn, tab);
  const openItem = (id: number) => {
    // 页签切换动画没走完就点进来时，页签还没记上，这里补记一次
    rememberNewsTab(tab);
    newsReturn.remember(tab, sectionRef.current, id);
    navigate(`/news/${id}`);
  };
  return <section ref={sectionRef}>{authorFilter ? <div className="news-author-filter"><span>作者：{authorFilter}</span><button type="button" aria-label="清除作者筛选" onClick={onClearAuthor}><X size={14} /></button></div> : null}<PullToRefresh ariaLabel="资讯下拉刷新" onRefresh={refresh}>{query.isLoading ? <LoadingState /> : query.isError ? <ErrorState message="资讯加载失败" onRetry={() => void query.refetch()} /> : items.length ? <div className="timeline-list">{days.map((group) => <section key={`${group.day}-${group.items[0].id}`} className="timeline-day-group"><div className="timeline-day">{group.day}</div>{group.items.map((item) => <div key={item.id} data-return-id={item.id}>{item.source_type === "sentiment" ? <SentimentCard item={item} onOpen={() => openItem(item.id)} onSelectAuthor={onSelectAuthor} /> : <article className="timeline-item" onClick={() => openItem(item.id)}><div className="timeline-dot" /><time>{formatDateTime(item.publish_time ?? item.created_at).split(" ").at(-1)}</time><h2>{item.title}</h2><p>{item.content?.slice(0, 160)}</p><footer><span>{item.source_name}</span>{item.source_tags?.slice(0, 3).map((tag) => <em key={tag.id}>#{tag.tag?.name}</em>)}</footer></article>}</div>)}</section>)}{query.hasNextPage ? <button className="load-more" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{query.isFetchingNextPage ? "加载中…" : "加载更多"}</button> : null}</div> : <EmptyState title="暂无资讯" detail="当前筛选没有内容" />}</PullToRefresh></section>;
}

/** 舆情先看是谁说的，再看说了什么：标题只是正文前 40 字，不显示。 */
function SentimentCard({ item, onOpen, onSelectAuthor }: { item: SourceItem; onOpen: () => void; onSelectAuthor: (name: string) => void }) {
  return <article className="timeline-item sentiment-item" onClick={onOpen}><div className="timeline-dot" /><div className="sentiment-head">{item.author ? <button type="button" className="sentiment-author" onClick={(event) => { event.stopPropagation(); onSelectAuthor(item.author ?? ""); }}>{item.author}</button> : null}<span>{item.source_name}</span>{item.is_important ? <b>重要</b> : null}<time>{formatDateTime(item.publish_time ?? item.created_at).split(" ").at(-1)}</time></div><p>{item.content}</p>{item.source_tags?.length ? <footer>{item.source_tags.slice(0, 3).map((tag) => <em key={tag.id}>#{tag.tag?.name}</em>)}</footer> : null}</article>;
}
