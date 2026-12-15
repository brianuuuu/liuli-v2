import { useEffect, useMemo, useRef } from "react";
import type { MaterialDayStat } from "../types/api";
import { formatDay, formatDayKey } from "../utils/format";
import { materialDirectionPresentation } from "../utils/materialDirection";
import { EmptyState } from "./Ui";
import { MaterialCard, type MaterialCardItem } from "./MaterialCard";

export type DashboardMaterialItem = MaterialCardItem & {
  entityId?: number | null;
};

type Props = {
  items: DashboardMaterialItem[];
  dayStats?: Record<string, MaterialDayStat>;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  isFetchNextPageError: boolean;
  onLoadMore: () => void;
  /** 整卡点击：进材料详情。实体入口收到材料详情页里，卡片上不再单独挂可点的实体名。 */
  onOpen: (item: DashboardMaterialItem) => void;
};

function summarizeDayItems(dayKey: string, items: DashboardMaterialItem[]): MaterialDayStat {
  let positive = 0;
  let negative = 0;
  for (const item of items) {
    const tone = materialDirectionPresentation(item.direction)?.tone;
    if (tone === "positive") positive += 1;
    else if (tone === "negative") negative += 1;
  }
  return { day: dayKey, total: items.length, positive, negative };
}

export function DashboardMaterialFeed({
  items,
  dayStats,
  hasNextPage,
  isFetchingNextPage,
  isFetchNextPageError,
  onLoadMore,
  onOpen
}: Props) {
  const sentinelRef = useRef<HTMLDivElement>(null);
  const requestPendingRef = useRef(false);
  const sawFetchingRef = useRef(false);
  const supportsObserver = typeof IntersectionObserver !== "undefined";

  useEffect(() => {
    if (isFetchingNextPage) {
      sawFetchingRef.current = true;
    } else if (sawFetchingRef.current) {
      sawFetchingRef.current = false;
      requestPendingRef.current = false;
    }
  }, [isFetchingNextPage]);

  useEffect(() => {
    if (!supportsObserver || !hasNextPage || isFetchingNextPage || isFetchNextPageError) return;
    const sentinel = sentinelRef.current;
    if (!sentinel) return;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting) || requestPendingRef.current) return;
      requestPendingRef.current = true;
      onLoadMore();
    });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchNextPageError, isFetchingNextPage, onLoadMore, supportsObserver]);

  // sticky 只在父容器范围内吸附：同一天的材料必须和它的日期横栏同处一个 section。
  const dayGroups = useMemo(() => {
    const groups: { dayKey: string; label: string; items: DashboardMaterialItem[] }[] = [];
    items.forEach((item) => {
      const dayKey = formatDayKey(item.materialTime);
      const last = groups.at(-1);
      if (last?.dayKey === dayKey) last.items.push(item);
      else groups.push({ dayKey, label: formatDay(item.materialTime), items: [item] });
    });
    return groups;
  }, [items]);

  if (!items.length) return <EmptyState title="暂无最新材料" />;

  return (
    <div className="material-list">
      {dayGroups.map((group) => {
        const stat = dayStats?.[group.dayKey] ?? summarizeDayItems(group.dayKey, group.items);
        return (
          <section key={`${group.dayKey}-${group.items[0].id}`} className="material-day-group">
            <div className="material-day">
              <span>{group.label}</span>
              <span className="material-day__stats" aria-label={`共 ${stat.total} 条，利好 ${stat.positive}，利空 ${stat.negative}`}>
                <span>{stat.total} 条</span>
                <em className={stat.positive > 0 ? "material-day__stat--positive" : "material-day__stat--zero"}>利好 {stat.positive}</em>
                <em className={stat.negative > 0 ? "material-day__stat--negative" : "material-day__stat--zero"}>利空 {stat.negative}</em>
              </span>
            </div>
            {group.items.map((item) => (
              <MaterialCard key={item.id} item={item} onOpen={() => onOpen(item)} />
            ))}
          </section>
        );
      })}
      <div className="material-load" ref={sentinelRef}>
        {isFetchNextPageError ? (
          <button type="button" className="load-more" onClick={onLoadMore}>重试加载</button>
        ) : isFetchingNextPage ? (
          <span>加载中…</span>
        ) : hasNextPage ? (
          supportsObserver ? <span>继续上滑加载</span> : (
            <button type="button" className="load-more" onClick={onLoadMore}>加载更多</button>
          )
        ) : <span>没有更多材料</span>}
      </div>
    </div>
  );
}
