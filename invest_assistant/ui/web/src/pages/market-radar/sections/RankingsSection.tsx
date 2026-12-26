import { TagIdentities } from "../../../components/common/TagIdentities";
import { Button, Input, Space, Table, Tooltip } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listRankings, type RankingType, type RankingWindow } from "../../../api/marketRadar";
import { EmptyAction } from "../../../components/common/EmptyAction";
import { WorkbenchCard } from "../../../components/common/WorkbenchCard";
import { useAsyncData } from "../../../hooks/useAsyncData";
import type { TagHeat } from "../../../types/api";
import { formatRankMovement, rankMovementClass } from "./overviewRisingRankings";
import { filterRankingRows } from "./rankingSearch";
import { formatTime, rankingTypeOptions, tagName, windowOptions } from "./shared";
import { TagTrendDrawer } from "./TagTrendDrawer";

export type RankingFocusRequest = {
  type: RankingType;
  window: RankingWindow;
  seq: number;
};

function rankChangeSortValue(item: TagHeat): number {
  if (item.rank_movement === "new") return 1e6 - Number(item.rank_no || 0);
  return Number(item.rank_change || 0);
}

export function RankingsSection({ focusRequest }: { focusRequest?: RankingFocusRequest | null }) {
  const [type, setType] = useState<RankingType>("all");
  const [timeWindow, setTimeWindow] = useState<RankingWindow>("24h");
  const [selected, setSelected] = useState<TagHeat | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const anchorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!focusRequest) return;
    setType(focusRequest.type);
    setTimeWindow(focusRequest.window);
    setSearchQuery("");
    anchorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [focusRequest]);

  const rankings = useAsyncData(useCallback(() => listRankings(type, timeWindow), [type, timeWindow]), []);
  const rows = useMemo(() => filterRankingRows(rankings.data, searchQuery), [rankings.data, searchQuery]);
  const maxHeat = useMemo(
    () => Math.max(...rankings.data.map((item) => Number(item.heat_score || 0)), 1),
    [rankings.data]
  );
  const latestStatText = useMemo(() => {
    const latest = rankings.data
      .map((item) => item.stat_time)
      .filter(Boolean)
      .sort()
      .at(-1);
    return latest ? formatTime(latest).slice(5, 16) : "";
  }, [rankings.data]);

  const columns: ColumnsType<TagHeat> = [
    {
      title: "#",
      dataIndex: "rank_no",
      width: 56,
      align: "right",
      sorter: (a, b) => Number(a.rank_no || 0) - Number(b.rank_no || 0),
      render: (value: number) => (
        <span className={value <= 3 ? "market-ranking-rank is-top" : "market-ranking-rank"}>{value}</span>
      )
    },
    {
      title: "标签",
      key: "tag",
      width: "20%",
      ellipsis: true,
      render: (_, record) => <span className="market-ranking-name">{tagName(record)}</span>
    },
    {
      title: "身份",
      key: "identity",
      width: "22%",
      render: (_, record) => <TagIdentities types={record.tag?.types} compact />
    },
    {
      title: "热度",
      dataIndex: "heat_score",
      width: "24%",
      align: "right",
      sorter: (a, b) => Number(a.heat_score || 0) - Number(b.heat_score || 0),
      render: (value, record) => {
        const num = Number(value || 0);
        const pct = num > 0 ? Math.max(6, Math.round((num / maxHeat) * 100)) : 0;
        const isTop = Number(record.rank_no || 0) <= 3;
        return (
          <span className="market-ranking-heat-cell">
            <span className="market-ranking-heat-track" aria-hidden="true">
              {pct > 0 ? (
                <span
                  className={isTop ? "market-ranking-heat-fill is-top" : "market-ranking-heat-fill"}
                  style={{ width: `${pct}%` }}
                />
              ) : null}
            </span>
            <span className={isTop ? "market-ranking-heat-val is-top" : "market-ranking-heat-val"}>
              {num.toFixed(1)}
            </span>
          </span>
        );
      }
    },
    {
      title: "命中",
      dataIndex: "trigger_count",
      width: 82,
      align: "right",
      sorter: (a, b) => Number(a.trigger_count || 0) - Number(b.trigger_count || 0),
      render: (value) => <span className="market-ranking-num">{Number(value || 0)}</span>
    },
    {
      title: "来源",
      dataIndex: "source_count",
      width: 76,
      align: "right",
      sorter: (a, b) => Number(a.source_count || 0) - Number(b.source_count || 0),
      render: (value) => <span className="market-ranking-num is-muted">{Number(value || 0)}</span>
    },
    {
      title: "排名变化",
      key: "rank_change",
      width: 96,
      align: "right",
      sorter: (a, b) => rankChangeSortValue(a) - rankChangeSortValue(b),
      render: (_, record) => {
        const isFlat = record.rank_movement !== "new" && !Number(record.rank_change || 0);
        if (isFlat) return <span className="track-change is-flat">—</span>;
        const prev = Number(record.previous_rank_no || 0);
        const curr = Number(record.rank_no || 0);
        const content = (
          <span className={`track-change ${rankMovementClass(record)}`}>{formatRankMovement(record)}</span>
        );
        return prev > 0 && curr > 0 ? <Tooltip title={`#${prev} → #${curr}`}>{content}</Tooltip> : content;
      }
    },
    {
      title: "趋势",
      key: "trend",
      width: 72,
      align: "right",
      render: (_, record) => (
        <button
          type="button"
          className="market-ranking-trend-btn"
          onClick={(event) => {
            event.stopPropagation();
            setSelected(record);
          }}
        >
          趋势 ›
        </button>
      )
    }
  ];

  return (
    <div ref={anchorRef}>
      <WorkbenchCard
        className="market-rankings-card"
        title={
          <div className="heat-board-head">
            <span>热度排行榜</span>
            {latestStatText ? <span className="heat-board-subtitle">统计 {latestStatText}</span> : null}
          </div>
        }
        extra={
          <div className="track-card-controls market-rankings-controls">
            <Space size={4} className="toolbar-status-buttons">
              {rankingTypeOptions.map((item) => (
                <Button
                  key={item.value}
                  size="small"
                  className={type === item.value ? "toolbar-filter-button active" : "toolbar-filter-button"}
                  onClick={() => setType(item.value as RankingType)}
                >
                  {item.label}
                </Button>
              ))}
            </Space>
            <span className="track-card-divider" aria-hidden="true" />
            <Space size={4} className="toolbar-status-buttons">
              {windowOptions.map((item) => (
                <Button
                  key={item.value}
                  size="small"
                  className={timeWindow === item.value ? "toolbar-filter-button active" : "toolbar-filter-button"}
                  onClick={() => setTimeWindow(item.value as RankingWindow)}
                >
                  {item.label}
                </Button>
              ))}
            </Space>
            <Input.Search
              placeholder="搜索标签"
              allowClear
              size="small"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              onSearch={setSearchQuery}
            />
          </div>
        }
      >
        <Table
          rowKey="tag_id"
          size="small"
          className="market-rankings-table"
          loading={rankings.loading}
          dataSource={rows}
          columns={columns}
          onRow={(record) => ({ onClick: () => setSelected(record) })}
          pagination={{ defaultPageSize: 10, showSizeChanger: true }}
          locale={{ emptyText: <EmptyAction description="暂无热度排行榜数据" /> }}
        />
      </WorkbenchCard>

      <TagTrendDrawer
        open={Boolean(selected)}
        title={selected ? tagName(selected) : "热度趋势"}
        tagId={selected?.tag_id ?? null}
        rankingType={type}
        defaultWindow={(selected?.window_type as RankingWindow) || timeWindow}
        typeTag={selected ? <TagIdentities types={selected.tag?.types} /> : null}
        onClose={() => setSelected(null)}
      />
    </div>
  );
}
