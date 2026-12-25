import { TagIdentities } from "../../../components/common/TagIdentities";
import { Button, Input, Space, Table } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useCallback, useMemo, useState } from "react";
import { listRankings, type RankingType, type RankingWindow } from "../../../api/marketRadar";
import { EmptyAction } from "../../../components/common/EmptyAction";
import { DataPanel } from "../../../components/common/DataPanel";
import { useAsyncData } from "../../../hooks/useAsyncData";
import type { TagHeat } from "../../../types/api";
import { formatRankMovement, rankMovementClass } from "./overviewRisingRankings";
import { filterRankingRows } from "./rankingSearch";
import { formatTime, rankingTypeOptions, tagName, windowOptions } from "./shared";
import { TagTrendDrawer } from "./TagTrendDrawer";

export function RankingsSection() {
  const [type, setType] = useState<RankingType>("all");
  const [timeWindow, setTimeWindow] = useState<RankingWindow>("24h");
  const [selected, setSelected] = useState<TagHeat | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const rankings = useAsyncData(useCallback(() => listRankings(type, timeWindow), [type, timeWindow]), []);
  const rows = useMemo(() => filterRankingRows(rankings.data, searchQuery), [rankings.data, searchQuery]);

  const columns: ColumnsType<TagHeat> = [
    { title: "排名", dataIndex: "rank_no", width: 72 },
    { title: "标签", render: (_, record) => tagName(record) },
    { title: "身份", width: 210, render: (_, record) => <TagIdentities types={record.tag?.types} /> },
    { title: "热度", dataIndex: "heat_score", width: 100, render: (value) => Number(value || 0).toFixed(1) },
    { title: "标签命中", dataIndex: "trigger_count", width: 96 },
    {
      title: "排名变化",
      width: 96,
      render: (_, record) => <span className={`track-change ${rankMovementClass(record)}`}>{formatRankMovement(record)}</span>
    },
    { title: "统计时间", dataIndex: "stat_time", width: 160, render: formatTime },
    { title: "趋势", width: 80, render: (_, record) => <Button size="small" onClick={() => setSelected(record)}>查看</Button> }
  ];

  return (
    <>
      <DataPanel
        toolbar={
          <>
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
            <div className="data-panel-toolbar-divider" />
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
            <div className="data-panel-toolbar-spacer" />
            <Input.Search
              placeholder="搜索标签 / ID / 类型..."
              allowClear
              size="small"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              onSearch={setSearchQuery}
              style={{ width: 190 }}
            />
          </>
        }
      >
        <Table
          rowKey="tag_id"
          size="small"
          loading={rankings.loading}
          dataSource={rows}
          columns={columns}
          pagination={{ defaultPageSize: 10, showSizeChanger: true }}
          locale={{ emptyText: <EmptyAction description="暂无热度榜数据" /> }}
        />
      </DataPanel>

      <TagTrendDrawer
        open={Boolean(selected)}
        title={selected ? tagName(selected) : "热度趋势"}
        tagId={selected?.tag_id ?? null}
        rankingType={type}
        defaultWindow={(selected?.window_type as RankingWindow) || timeWindow}
        typeTag={selected ? <TagIdentities types={selected.tag?.types} /> : null}
        onClose={() => setSelected(null)}
      />
    </>
  );
}
