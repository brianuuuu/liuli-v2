import { TagIdentities } from "../../../components/common/TagIdentities";
import { Button, Col, Row, Space, Statistic, Tooltip } from "antd";
import { useCallback, useMemo, useState } from "react";
import { getMarketOverview, listAiTagSuggestions, listRankings } from "../../../api/marketRadar";
import { EmptyAction } from "../../../components/common/EmptyAction";
import { WorkbenchCard } from "../../../components/common/WorkbenchCard";
import { useAsyncData } from "../../../hooks/useAsyncData";
import type { TagHeat } from "../../../types/api";
import { formatTime, tagName } from "./shared";
import { RankingsSection, type RankingFocusRequest } from "./RankingsSection";
import { TagTrendDrawer } from "./TagTrendDrawer";
import {
  coolingTopRows,
  formatCurrentRank,
  formatRankJourney,
  formatRankMovement,
  rankMovementClass,
  risingTopRows,
  risingTypes,
  risingWindows,
  type HeatDirection,
  type RisingRankingType,
  type RisingRankingWindow
} from "./overviewRisingRankings";

type RawRankingGroup = {
  type: RisingRankingType;
  rows: TagHeat[];
};

type SelectedTag = {
  item: TagHeat;
  type: RisingRankingType;
  window: RisingRankingWindow;
};

function loadWindowRankings(window: RisingRankingWindow): Promise<RawRankingGroup[]> {
  return Promise.all(
    risingTypes.map(async (type) => ({
      type: type.value,
      rows: await listRankings(type.value, window)
    }))
  );
}

function RisingRankingList({
  title,
  direction,
  rows,
  loading,
  emptyDescription,
  onSelect,
  onViewAll
}: {
  title: string;
  direction: HeatDirection;
  rows: TagHeat[];
  loading: boolean;
  emptyDescription: string;
  onSelect: (item: TagHeat) => void;
  onViewAll: () => void;
}) {
  const maxHeat = useMemo(
    () => Math.max(...rows.map((item) => Number(item.heat_score || 0)), 1),
    [rows]
  );

  return (
    <div className="market-rising-list">
      <div className="market-rising-list-title">
        <span className="market-rising-list-title-left">
          <span>{title}</span>
          {!loading && rows.length > 0 ? <span className="market-rising-list-count">{rows.length}</span> : null}
        </span>
        <button type="button" className="market-rising-more-btn" onClick={onViewAll}>
          完整榜单 ›
        </button>
      </div>
      {rows.length ? (
        <>
          <div className="market-rising-grid-row market-rising-col-head" aria-hidden="true">
            <span className="market-rising-col-num">#</span>
            <span>名称</span>
            <span className="market-rising-col-num">名次</span>
            <span className="market-rising-col-num">热度</span>
            <span className="market-rising-col-num">变动</span>
          </div>
          <div className="market-rising-list-rows">
            {rows.map((item, index) => {
              const isNew = item.rank_movement === "new";
              const heat = Number(item.heat_score || 0);
              const prev = Number(item.previous_rank_no || 0);
              const curr = Number(item.rank_no || 0);
              const absChange = Math.abs(Number(item.rank_change || 0));
              const isHighHeat = heat >= 10 || (heat >= maxHeat * 0.85 && heat >= 6);
              const isStrong = !isNew && (absChange >= 15 || index === 0);
              const moveTone = rankMovementClass(item);
              const pillClass = ["market-rising-pill", moveTone && `is-${moveTone}`, isStrong && "is-strong"]
                .filter(Boolean)
                .join(" ");
              const rankPath =
                prev > 0 && curr > 0
                  ? `第 ${prev} 名 → 第 ${curr} 名`
                  : formatCurrentRank(item) || "新上榜";
              return (
                <Tooltip
                  key={item.tag_id}
                  mouseEnterDelay={0.25}
                  title={
                    <>
                      <div>{tagName(item)} · {rankPath}</div>
                      <div>加权热度 {heat.toFixed(1)} · 命中 {Number(item.trigger_count || 0)} 条</div>
                    </>
                  }
                >
                  <button
                    type="button"
                    className="compact-list-row market-rising-grid-row"
                    onClick={() => onSelect(item)}
                  >
                    <span className={index < 3 ? `market-rising-rank-no is-top is-${direction}` : "market-rising-rank-no"}>
                      {index + 1}
                    </span>
                    <span className="market-rising-name">{tagName(item)}</span>
                    <span className="market-rising-name-rank">
                      {prev > 0 && curr > 0 ? (
                        <>
                          <span className="market-rising-rank-prev">#{prev}→</span>
                          <span className="market-rising-rank-curr">#{curr}</span>
                        </>
                      ) : (
                        <span className="market-rising-rank-curr">{formatRankJourney(item)}</span>
                      )}
                    </span>
                    <span className={isHighHeat ? "market-rising-heat is-high" : "market-rising-heat"}>
                      {heat.toFixed(1)}
                    </span>
                    <span className="market-rising-move-cell">
                      <span className={pillClass}>{formatRankMovement(item)}</span>
                    </span>
                  </button>
                </Tooltip>
              );
            })}
          </div>
        </>
      ) : (
        <EmptyAction description={loading ? "加载中" : emptyDescription} />
      )}
    </div>
  );
}

export function OverviewSection({ onNavigateTab }: { onNavigateTab?: (tab: string) => void }) {
  const [direction, setDirection] = useState<HeatDirection>("up");
  const [activeWindow, setActiveWindow] = useState<RisingRankingWindow>("7d");
  const [selectedTag, setSelectedTag] = useState<SelectedTag | null>(null);
  const [rankingFocus, setRankingFocus] = useState<RankingFocusRequest | null>(null);

  const overview = useAsyncData(useCallback(getMarketOverview, []), {
    source_items: 0,
    tags: 0,
    active_tags: 0,
    ai_tag_suggestions: 0
  });
  const windowRankings = useAsyncData(
    useCallback(() => loadWindowRankings(activeWindow), [activeWindow]),
    [] as RawRankingGroup[]
  );
  const pendingSuggestions = useAsyncData(useCallback(() => listAiTagSuggestions("pending", { limit: 1, offset: 0 }), []), {
    items: [],
    total: 0,
    limit: 1,
    offset: 0,
    has_more: false
  });

  const rowsByType = useMemo(() => {
    const picker = direction === "up" ? risingTopRows : coolingTopRows;
    return new Map(windowRankings.data.map((group) => [group.type, picker(group.rows)]));
  }, [windowRankings.data, direction]);

  const latestStat = useMemo(
    () =>
      windowRankings.data
        .flatMap((group) => group.rows)
        .map((item) => item.stat_time)
        .sort()
        .at(-1),
    [windowRankings.data]
  );
  const latestStatText = latestStat ? formatTime(latestStat).slice(5, 16) : "-";
  const activeTagCount = overview.data.active_tags;
  const pendingSuggestionCount =
    pendingSuggestions.loading || pendingSuggestions.error
      ? overview.data.ai_tag_suggestions
      : pendingSuggestions.data.total;
  const activeWindowMeta = risingWindows.find((item) => item.value === activeWindow) || risingWindows[0];

  function handleViewAllRankings(type: RisingRankingType) {
    setRankingFocus((prev) => ({ type, window: activeWindow, seq: (prev?.seq ?? 0) + 1 }));
  }

  function kpiButtonProps(tab: string) {
    if (!onNavigateTab) return undefined;
    return {
      role: "button" as const,
      tabIndex: 0,
      onClick: () => onNavigateTab(tab),
      onKeyDown: (event: React.KeyboardEvent) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onNavigateTab(tab);
        }
      }
    };
  }

  return (
    <div className="market-overview-dashboard">
      <Row gutter={[10, 10]} className="metric-grid-row">
        <Col span={6}>
          <div className={onNavigateTab ? "market-kpi-slot is-clickable" : "market-kpi-slot"} {...kpiButtonProps("flashes")}>
            <WorkbenchCard className="market-kpi-card">
              <Statistic title="市场信号" value={overview.data.source_items} loading={overview.loading} />
            </WorkbenchCard>
          </div>
        </Col>
        <Col span={6}>
          <div className={onNavigateTab ? "market-kpi-slot is-clickable" : "market-kpi-slot"} {...kpiButtonProps("hotwords")}>
            <WorkbenchCard className="market-kpi-card">
              <Statistic title="活跃标签" value={activeTagCount} loading={overview.loading} />
            </WorkbenchCard>
          </div>
        </Col>
        <Col span={6}>
          <div className={onNavigateTab ? "market-kpi-slot is-clickable" : "market-kpi-slot"} {...kpiButtonProps("candidates")}>
            <WorkbenchCard className="market-kpi-card">
              <Statistic
                title="AI 推荐词"
                value={pendingSuggestionCount}
                valueStyle={pendingSuggestionCount > 0 ? { color: "var(--ll-accent)" } : undefined}
                loading={pendingSuggestions.loading}
              />
            </WorkbenchCard>
          </div>
        </Col>
        <Col span={6}>
          <div className="market-kpi-slot">
            <WorkbenchCard className="market-kpi-card">
              <Statistic
                title="最新统计"
                value={latestStatText}
                loading={windowRankings.loading}
              />
            </WorkbenchCard>
          </div>
        </Col>
      </Row>

      <WorkbenchCard
        className="heat-movement-card"
        title={
          <div className="heat-board-head">
            <span>热度异动榜</span>
            <div className="heat-direction-switch" role="group" aria-label="异动方向">
              <button
                type="button"
                className={direction === "up" ? "heat-direction-btn is-up active" : "heat-direction-btn is-up"}
                aria-pressed={direction === "up"}
                onClick={() => setDirection("up")}
              >
                <i className="heat-board-dot" aria-hidden="true" />
                <span>升温</span>
              </button>
              <button
                type="button"
                className={direction === "down" ? "heat-direction-btn is-down active" : "heat-direction-btn is-down"}
                aria-pressed={direction === "down"}
                onClick={() => setDirection("down")}
              >
                <i className="heat-board-dot" aria-hidden="true" />
                <span>降温</span>
              </button>
            </div>
          </div>
        }
        extra={
          <div className="heat-board-controls">
            <span className="heat-board-subtitle">{activeWindowMeta.baselineLabel}</span>
            <Space size={2} className="toolbar-status-buttons heat-board-segmented">
              {risingWindows.map((item) => (
                <Button
                  key={item.value}
                  size="small"
                  className={activeWindow === item.value ? "toolbar-filter-button active" : "toolbar-filter-button"}
                  onClick={() => setActiveWindow(item.value)}
                >
                  {item.label}
                </Button>
              ))}
            </Space>
          </div>
        }
      >
        <div className="market-rising-card-body">
          {risingTypes.map((type) => (
            <RisingRankingList
              key={type.value}
              title={type.label}
              direction={direction}
              rows={rowsByType.get(type.value) || []}
              loading={windowRankings.loading}
              emptyDescription={direction === "up" ? "暂无升温数据" : "暂无降温数据"}
              onSelect={(item) => setSelectedTag({ item, type: type.value, window: activeWindow })}
              onViewAll={() => handleViewAllRankings(type.value)}
            />
          ))}
        </div>
      </WorkbenchCard>

      <RankingsSection focusRequest={rankingFocus} />

      <TagTrendDrawer
        open={Boolean(selectedTag)}
        title={selectedTag ? tagName(selectedTag.item) : ""}
        tagId={selectedTag?.item.tag_id ?? null}
        rankingType={selectedTag?.type ?? "all"}
        defaultWindow={selectedTag?.window ?? "7d"}
        typeTag={selectedTag ? <TagIdentities types={selectedTag.item.tag?.types} /> : undefined}
        onClose={() => setSelectedTag(null)}
      />
    </div>
  );
}
