import { Button, Col, Row, Space, Statistic, Tooltip } from "antd";
import { useCallback, useMemo, useState } from "react";
import { getMarketOverview, listAiTagSuggestions, listRankings } from "../../../api/marketRadar";
import { EmptyAction } from "../../../components/common/EmptyAction";
import { WorkbenchCard } from "../../../components/common/WorkbenchCard";
import { useAsyncData } from "../../../hooks/useAsyncData";
import type { TagHeat } from "../../../types/api";
import { formatTime, tagName, TagTypeTag } from "./shared";
import { TagTrendDrawer } from "./TagTrendDrawer";
import {
  coolingTopRows,
  formatCurrentRank,
  formatRankMovement,
  rankMovementClass,
  risingTopRows,
  risingTypes,
  risingWindows,
  type RisingRankingType,
  type RisingRankingWindow
} from "./overviewRisingRankings";

type RisingRankingGroup = {
  type: RisingRankingType;
  rows: TagHeat[];
};

type SelectedTag = {
  item: TagHeat;
  window: RisingRankingWindow;
};

function loadMovementGroups(
  window: RisingRankingWindow,
  pickRows: (rows: TagHeat[]) => TagHeat[]
): Promise<RisingRankingGroup[]> {
  return Promise.all(
    risingTypes.map(async (type) => ({
      type: type.value,
      rows: pickRows(await listRankings(type.value, window))
    }))
  );
}

type HeatMovementBoardProps = {
  title: string;
  direction: "up" | "down";
  activeWindow: RisingRankingWindow;
  rowsByType: Map<RisingRankingType, TagHeat[]>;
  loading: boolean;
  emptyDescription: string;
  onWindowChange: (value: RisingRankingWindow) => void;
  onSelectTag: (item: TagHeat, window: RisingRankingWindow) => void;
};

function HeatMovementBoard({
  title,
  direction,
  activeWindow,
  rowsByType,
  loading,
  emptyDescription,
  onWindowChange,
  onSelectTag
}: HeatMovementBoardProps) {
  return (
    <WorkbenchCard
      title={
        <span className="heat-board-title">
          <i className={`heat-board-dot is-${direction}`} aria-hidden="true" />
          <span>{title}</span>
        </span>
      }
      extra={
        <Space size={4} className="toolbar-status-buttons heat-board-segmented">
          {risingWindows.map((item) => (
            <Button
              key={item.value}
              size="small"
              className={activeWindow === item.value ? "toolbar-filter-button active" : "toolbar-filter-button"}
              onClick={() => onWindowChange(item.value)}
            >
              {item.label}
            </Button>
          ))}
        </Space>
      }
    >
      <div className="market-rising-card-body">
        {risingTypes.map((type) => (
          <RisingRankingList
            key={type.value}
            title={type.label}
            direction={direction}
            rows={rowsByType.get(type.value) || []}
            loading={loading}
            emptyDescription={emptyDescription}
            onSelect={(item) => onSelectTag(item, activeWindow)}
          />
        ))}
      </div>
    </WorkbenchCard>
  );
}

function RisingRankingList({
  title,
  direction,
  rows,
  loading,
  emptyDescription,
  onSelect
}: {
  title: string;
  direction: "up" | "down";
  rows: TagHeat[];
  loading: boolean;
  emptyDescription: string;
  onSelect: (item: TagHeat) => void;
}) {
  const maxDelta = useMemo(
    () => Math.max(...rows.map((item) => Math.abs(Number(item.rank_change || 0))), 1),
    [rows]
  );

  return (
    <div className="market-rising-list">
      <div className="market-rising-list-title">
        <span>{title}</span>
        {!loading && rows.length > 0 ? <span className="market-rising-list-count">{rows.length}</span> : null}
      </div>
      {rows.length ? (
        <div className="market-rising-list-rows">
          {rows.map((item, index) => {
            const delta = Math.abs(Number(item.rank_change || 0));
            const barPct = delta > 0 ? Math.max(16, Math.round((delta / maxDelta) * 100)) : 0;
            const rankPath =
              item.previous_rank_no && item.rank_no
                ? `第 ${item.previous_rank_no} 名 → 第 ${item.rank_no} 名`
                : formatCurrentRank(item) || "新上榜";
            return (
              <Tooltip
                key={item.id}
                mouseEnterDelay={0.25}
                title={
                  <>
                    <div>{tagName(item)} · {rankPath}</div>
                    <div>热度 {Number(item.heat_score || 0).toFixed(1)} · 命中 {Number(item.trigger_count || 0)} 次</div>
                  </>
                }
              >
                <button
                  type="button"
                  className="compact-list-row"
                  onClick={() => onSelect(item)}
                >
                  <span className="market-rising-row-label">
                    <span className={index < 3 ? `market-rising-rank-no is-top is-${direction}` : "market-rising-rank-no"}>
                      {index + 1}
                    </span>
                    <span className="market-rising-name">{tagName(item)}</span>
                    <span className="market-rising-name-rank">{formatCurrentRank(item)}</span>
                  </span>
                  <strong className={`track-change ${rankMovementClass(item)}`}>
                    {barPct > 0 ? (
                      <span
                        className={`market-rising-move-bar is-${direction}`}
                        style={{ width: `${barPct}%` }}
                        aria-hidden="true"
                      />
                    ) : null}
                    <span className="market-rising-move-text">{formatRankMovement(item)}</span>
                  </strong>
                </button>
              </Tooltip>
            );
          })}
        </div>
      ) : (
        <EmptyAction description={loading ? "加载中" : emptyDescription} />
      )}
    </div>
  );
}

export function OverviewSection({ onNavigateTab }: { onNavigateTab?: (tab: string) => void }) {
  const [activeRisingWindow, setActiveRisingWindow] = useState<RisingRankingWindow>("7d");
  const [activeCoolingWindow, setActiveCoolingWindow] = useState<RisingRankingWindow>("7d");
  const [selectedTag, setSelectedTag] = useState<SelectedTag | null>(null);
  const overview = useAsyncData(useCallback(getMarketOverview, []), {
    source_items: 0,
    tags: 0,
    active_tags: 0,
    ai_tag_suggestions: 0
  });
  const risingRankings = useAsyncData(
    useCallback(() => loadMovementGroups(activeRisingWindow, risingTopRows), [activeRisingWindow]),
    [] as RisingRankingGroup[]
  );
  const coolingRankings = useAsyncData(
    useCallback(() => loadMovementGroups(activeCoolingWindow, coolingTopRows), [activeCoolingWindow]),
    [] as RisingRankingGroup[]
  );
  const pendingSuggestions = useAsyncData(useCallback(() => listAiTagSuggestions("pending", { limit: 1, offset: 0 }), []), {
    items: [],
    total: 0,
    limit: 1,
    offset: 0,
    has_more: false
  });

  const risingGroupByType = useMemo(
    () => new Map(risingRankings.data.map((item) => [item.type, item.rows])),
    [risingRankings.data]
  );
  const coolingGroupByType = useMemo(
    () => new Map(coolingRankings.data.map((item) => [item.type, item.rows])),
    [coolingRankings.data]
  );
  const latestStat = [...risingRankings.data, ...coolingRankings.data]
    .flatMap((item) => item.rows)
    .map((item) => item.stat_time)
    .sort()
    .at(-1);
  const latestStatText = latestStat ? formatTime(latestStat).slice(5, 16) : "-";
  const activeTagCount = overview.data.active_tags;
  const pendingSuggestionCount =
    pendingSuggestions.loading || pendingSuggestions.error
      ? overview.data.ai_tag_suggestions
      : pendingSuggestions.data.total;

  const handleSelectTag = useCallback((item: TagHeat, window: RisingRankingWindow) => {
    setSelectedTag({ item, window });
  }, []);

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
                loading={risingRankings.loading || coolingRankings.loading}
              />
            </WorkbenchCard>
          </div>
        </Col>
      </Row>

      <div className="market-overview-grid">
        <HeatMovementBoard
          title="热度升温榜"
          direction="up"
          activeWindow={activeRisingWindow}
          rowsByType={risingGroupByType}
          loading={risingRankings.loading}
          emptyDescription="暂无升温数据"
          onWindowChange={setActiveRisingWindow}
          onSelectTag={handleSelectTag}
        />
        <HeatMovementBoard
          title="热度降温榜"
          direction="down"
          activeWindow={activeCoolingWindow}
          rowsByType={coolingGroupByType}
          loading={coolingRankings.loading}
          emptyDescription="暂无降温数据"
          onWindowChange={setActiveCoolingWindow}
          onSelectTag={handleSelectTag}
        />
      </div>

      <TagTrendDrawer
        open={Boolean(selectedTag)}
        title={selectedTag ? tagName(selectedTag.item) : ""}
        tagId={selectedTag?.item.tag_id ?? null}
        defaultWindow={selectedTag?.window ?? "7d"}
        typeTag={selectedTag ? <TagTypeTag type={selectedTag.item.tag?.type} /> : undefined}
        onClose={() => setSelectedTag(null)}
      />
    </div>
  );
}
