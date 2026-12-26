import {
  AlertOutlined,
  FireOutlined,
  StarOutlined,
  TrophyOutlined
} from "@ant-design/icons";
import { Button, Space, Switch, Table, Tag, Tooltip } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useCallback, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { getTrackDashboard } from "../../../api/trackDiscovery";
import { CountLabel } from "../../../components/common/CountLabel";
import { EmptyAction } from "../../../components/common/EmptyAction";
import { WorkbenchCard } from "../../../components/common/WorkbenchCard";
import { useAsyncData } from "../../../hooks/useAsyncData";
import type {
  TrackDashboardMaterial,
  TrackHeatRanking
} from "../../../types/api";
import {
  DirectionTag,
  formatTime,
  industryPhaseLabel,
  marketPhaseLabel,
  nullableTierSorter,
  StatusTag,
  thesisStatusOptions,
  TrackScoreCell,
  TrackTierCell
} from "./shared";
import { CycleJudgmentCell, ScoreSource, VerificationDate } from "../TrackResearchCells";
import { TRACK_CYCLES } from "../trackTrendPresentation";

const materialTypeLabel: Record<string, string> = {
  source_item: "信息流"
};

const importanceLabel: Record<string, string> = {
  high: "高",
  medium: "中",
  low: "低"
};

function renderRankChange(value?: number | null) {
  const next = Number(value || 0);
  if (!next) return <span className="track-change is-flat">—</span>;
  return (
    <span className={`track-change ${next > 0 ? "up" : "down"}`}>
      {next > 0 ? `↑${next}` : `↓${Math.abs(next)}`}
    </span>
  );
}

function nullableNumberSorter(
  getValue: (record: TrackHeatRanking) => number | null | undefined
) {
  return (a: TrackHeatRanking, b: TrackHeatRanking, order?: "ascend" | "descend" | null) => {
    const left = getValue(a);
    const right = getValue(b);
    if (left == null && right == null) return 0;
    if (left == null) return order === "ascend" ? 1 : -1;
    if (right == null) return order === "ascend" ? -1 : 1;
    return left - right;
  };
}

export function OverviewSection() {
  const dashboard = useAsyncData(useCallback(getTrackDashboard, []), {
    summary: { warming_tracks_count: 0, focus_tracks_count: 0, pending_materials_count: 0, top_heat_track: null },
    heat_rankings: [],
    focus_tracks: [],
    latest_materials: [],
    default_track_id: null,
    analysis_summary: null
  });
  const [statusFilter, setStatusFilter] = useState<string | undefined>();
  const [showAll, setShowAll] = useState(false);
  const [showMore, setShowMore] = useState(false);

  const statusButtons = useMemo(() => {
    const counts = dashboard.data.heat_rankings.reduce((acc, item) => {
      const key = item.status || "";
      if (key) acc[key] = (acc[key] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);
    return [
      { value: undefined as string | undefined, label: "全部", count: dashboard.data.heat_rankings.length },
      ...thesisStatusOptions
        .filter((opt) => counts[opt.value])
        .map((opt) => ({ value: opt.value, label: opt.label, count: counts[opt.value] }))
    ];
  }, [dashboard.data.heat_rankings]);

  const filteredRankings = useMemo(
    () => dashboard.data.heat_rankings.filter((item) => !statusFilter || item.status === statusFilter),
    [dashboard.data.heat_rankings, statusFilter]
  );

  const visibleRankings = useMemo(
    () => (showAll ? filteredRankings : filteredRankings.slice(0, 10)),
    [filteredRankings, showAll]
  );

  const maxHeat = useMemo(
    () => Math.max(...dashboard.data.heat_rankings.map((item) => Number(item.current_heat || 0)), 1),
    [dashboard.data.heat_rankings]
  );

  const rankingColumns = useMemo<ColumnsType<TrackHeatRanking>>(() => {
    const base: ColumnsType<TrackHeatRanking> = [
      {
        title: "#",
        dataIndex: "rank",
        width: 52,
        align: "right",
        fixed: "left",
        sorter: (a, b) => a.rank - b.rank,
        render: (value: number) => (
          <span className={value <= 3 ? "track-rank-num is-top" : "track-rank-num"}>{value}</span>
        )
      },
      {
        title: "赛道",
        dataIndex: "track_name",
        width: 126,
        fixed: "left",
        ellipsis: true,
        render: (value: string, record) => (
          <Link className="track-name-link" to={`/track-discovery/tracks/${record.track_id}`}>
            {value}
          </Link>
        )
      },
      {
        title: "状态",
        dataIndex: "status",
        width: 72,
        render: (value) => <StatusTag status={value} compact />
      },
      {
        title: "7日资讯",
        dataIndex: "current_heat",
        width: 88,
        align: "right",
        sorter: (a, b) => Number(a.current_heat || 0) - Number(b.current_heat || 0),
        render: (value) => {
          const num = Number(value || 0);
          const pct = num > 0 ? Math.max(6, Math.round((num / maxHeat) * 100)) : 0;
          return (
            <span className="track-heat-cell">
              {pct > 0 ? <span className="track-heat-bar" style={{ width: `${pct}%` }} /> : null}
              <span className="track-heat-val">{num.toFixed(0)}</span>
            </span>
          );
        }
      },
      ...TRACK_CYCLES.map(({ cycle, label, window }) => ({
        title: <Tooltip title={window}>{label}</Tooltip>,
        key: cycle,
        width: 64,
        align: "center" as const,
        render: (_: unknown, record: TrackHeatRanking) => (
          <CycleJudgmentCell
            view={record.cycle_views?.[cycle]}
            latestSnapshotId={record.snapshot_id}
            latestResearchDate={record.research_date}
            compact
          />
        )
      })),
      {
        title: <Tooltip title="今日新增材料总数，有待处理时旁挂提示；悬停数字看确认与处理明细">今日材料</Tooltip>,
        key: "materials",
        width: 96,
        align: "right",
        sorter: (a, b) =>
          Number(a.pending_material_count || 0) - Number(b.pending_material_count || 0) ||
          Number(a.today_material_count || 0) - Number(b.today_material_count || 0),
        render: (_, record) => {
          const total = Number(record.today_material_count || 0);
          const confirmed = Number(record.confirmed_material_count || 0);
          const processed = Number(record.processed_material_count || 0);
          const pending = Number(record.pending_material_count || 0);
          return (
            <Tooltip
              title={
                <>
                  <div>今日材料：{total} 条</div>
                  <div>已确认 {confirmed} · 已处理 {processed} · 待处理 {pending}</div>
                </>
              }
            >
              <span className="track-material-cell">
                {pending > 0 ? <span className="track-pending-badge">待{pending}</span> : null}
                <span className={total > 0 ? (pending > 0 ? "track-material-total is-pending" : "track-material-total") : "track-cell-empty"}>
                  {total > 0 ? total : "—"}
                </span>
              </span>
            </Tooltip>
          );
        }
      },
      {
        title: "24h",
        dataIndex: "rank_change_24h",
        width: 58,
        align: "right",
        sorter: (a, b) => Number(a.rank_change_24h || 0) - Number(b.rank_change_24h || 0),
        render: renderRankChange
      },
      {
        title: "7日",
        dataIndex: "rank_change_7d",
        width: 58,
        align: "right",
        sorter: (a, b) => Number(a.rank_change_7d || 0) - Number(b.rank_change_7d || 0),
        render: renderRankChange
      },
      {
        title: "30日",
        dataIndex: "rank_change_30d",
        width: 60,
        align: "right",
        sorter: (a, b) => Number(a.rank_change_30d || 0) - Number(b.rank_change_30d || 0),
        render: renderRankChange
      },
      {
        title: "六维",
        key: "score",
        width: 88,
        align: "right",
        sorter: nullableNumberSorter((record) => record.overall_score),
        render: (_, record) => (
          <span className="track-score-inline">
            <TrackScoreCell score={record.overall_score} grade={record.track_grade} />
            <ScoreSource
              source={record.score_source}
              latestSnapshotId={record.snapshot_id}
              latestResearchDate={record.research_date}
              compact
            />
          </span>
        )
      },
      {
        title: "关注",
        dataIndex: "heat_tier",
        width: 64,
        align: "center",
        sorter: (a, b, order) => nullableTierSorter(a.heat_tier, b.heat_tier, order),
        render: (value?: string | null) => <TrackTierCell tier={value} />
      },
      {
        title: "验证日期",
        key: "verification",
        width: 90,
        align: "right",
        sorter: (a, b) => String(a.next_verification_date || "9999").localeCompare(String(b.next_verification_date || "9999")),
        render: (_, record) => (
          <VerificationDate date={record.next_verification_date} note={record.next_verification} compact />
        )
      }
    ];

    if (!showMore) return base;
    return [
      ...base,
      {
        title: "最新研究",
        dataIndex: "research_date",
        width: 96,
        align: "right",
        render: (value) => <span className="track-date-cell">{value || "—"}</span>
      },
      {
        title: "产业阶段",
        dataIndex: "industry_phase",
        width: 76,
        align: "center",
        render: (value) => industryPhaseLabel(value)
      },
      {
        title: "市场阶段",
        dataIndex: "market_phase",
        width: 72,
        align: "center",
        render: (value) => marketPhaseLabel(value)
      }
    ];
  }, [maxHeat, showMore]);

  const materialColumns: ColumnsType<TrackDashboardMaterial> = [
    { title: "时间", dataIndex: "material_time", width: 92, render: (_, record) => formatTime(record.material_time || record.created_at).slice(5, 16) },
    { title: "赛道", dataIndex: "track_name", width: 92, ellipsis: true },
    { title: "材料类型", dataIndex: "material_type", width: 78, render: (value) => materialTypeLabel[value] || value || "-" },
    { title: "方向", dataIndex: "direction", width: 70, render: (value) => <DirectionTag direction={value} /> },
    { title: "摘要", dataIndex: "material_summary", ellipsis: true, render: (_, record) => record.material_summary || record.material_title || record.note || "-" },
    { title: "重要性", dataIndex: "importance_level", width: 70, render: (value) => <Tag>{importanceLabel[value] || value || "-"}</Tag> }
  ];

  return (
    <div className="track-dashboard">
      <div className="track-dashboard-metrics">
        <MetricCard icon={<FireOutlined />} label="7日升温赛道数量" value={dashboard.data.summary.warming_tracks_count} />
        <MetricCard icon={<StarOutlined />} label="重点跟踪赛道数量" value={dashboard.data.summary.focus_tracks_count} />
        <MetricCard icon={<AlertOutlined />} label="待确认动态数量" value={dashboard.data.summary.pending_materials_count} />
        <MetricCard
          icon={<TrophyOutlined />}
          label="今日最高热度赛道"
          value={dashboard.data.summary.top_heat_track?.name || "-"}
        />
      </div>

      <div className="track-dashboard-ranking-card">
        <WorkbenchCard
          title="今日赛道简表"
          extra={
            <div className="track-card-controls">
              <Space size={4} className="toolbar-status-buttons">
                {statusButtons.map((item) => (
                  <Button
                    key={item.value || "all"}
                    size="small"
                    className={statusFilter === item.value ? "toolbar-filter-button active" : "toolbar-filter-button"}
                    onClick={() => setStatusFilter(item.value)}
                  >
                    <CountLabel label={item.label} count={item.count} />
                  </Button>
                ))}
              </Space>
              {filteredRankings.length > 10 ? (
                <>
                  <span className="track-card-divider" aria-hidden="true" />
                  <Space size={4} className="toolbar-status-buttons" role="group" aria-label="显示条数">
                    <Button
                      size="small"
                      className={!showAll ? "toolbar-filter-button active" : "toolbar-filter-button"}
                      aria-pressed={!showAll}
                      onClick={() => setShowAll(false)}
                    >
                      Top 10
                    </Button>
                    <Button
                      size="small"
                      className={showAll ? "toolbar-filter-button active" : "toolbar-filter-button"}
                      aria-pressed={showAll}
                      onClick={() => setShowAll(true)}
                    >
                      <CountLabel label="全部" count={filteredRankings.length} />
                    </Button>
                  </Space>
                </>
              ) : null}
              <Tooltip title="展开最新研究日期、产业阶段与市场阶段">
                <span className="report-note-toggle">
                  显示更多
                  <Switch size="small" checked={showMore} onChange={setShowMore} />
                </span>
              </Tooltip>
            </div>
          }
        >
          <Table
            rowKey="track_id"
            size="small"
            className="track-compact-table"
            loading={dashboard.loading}
            dataSource={visibleRankings}
            columns={rankingColumns}
            scroll={{ x: showMore ? 1284 : 1040 }}
            pagination={false}
            locale={{ emptyText: <EmptyAction description="暂无赛道热度数据" /> }}
          />
        </WorkbenchCard>
      </div>

      <WorkbenchCard title="最新赛道动态">
        <Table
          rowKey="id"
          size="small"
          loading={dashboard.loading}
          dataSource={dashboard.data.latest_materials}
          columns={materialColumns}
          pagination={false}
          locale={{ emptyText: <EmptyAction description="暂无赛道动态" /> }}
        />
      </WorkbenchCard>
    </div>
  );
}

function MetricCard({ icon, label, value }: { icon: ReactNode; label: string; value: ReactNode }) {
  return (
    <div className="track-metric-card">
      <div className="track-metric-icon">{icon}</div>
      <div className="track-metric-copy">
        <span>{label}</span>
        <strong>{value}</strong>
      </div>
    </div>
  );
}
