import { Tag, Tooltip, Typography } from "antd";
import type { TrackCycleView, TrackCycleViews, TrackResearchSource } from "../../types/api";
import { buildCycleCells, isHistoricalResearchSource, scoreSourceText, shortResearchDate, verificationStatus } from "./trackTrendPresentation";

const directionLabels = { positive: "向好", neutral: "中性", negative: "承压", uncertain: "待验证" };
const directionColors = { positive: "red", neutral: "default", negative: "green", uncertain: "gold" };
const confidenceLabels = { high: "高", medium: "中", low: "低" };

function sourceDescription(source: TrackResearchSource) {
  return `${source.research_date} · 快照 #${source.snapshot_id}${source.report_id ? ` · 报告 #${source.report_id}` : ""}`;
}

export function CycleJudgmentCell({
  view,
  latestSnapshotId,
  latestResearchDate,
  compact = false
}: {
  view?: TrackCycleView | null;
  latestSnapshotId?: number | null;
  latestResearchDate?: string | null;
  compact?: boolean;
}) {
  if (!view) return <Typography.Text type="secondary">未覆盖</Typography.Text>;
  const historical = isHistoricalResearchSource(view, latestSnapshotId, latestResearchDate);
  return (
    <Tooltip trigger={["hover", "focus"]} title={<>
      <div>{view.judgment}</div>
      <div>置信度：{confidenceLabels[view.confidence]}</div>
      <div>{sourceDescription(view)}</div>
    </>}>
      <span className={compact ? "track-research-cell is-compact" : "track-research-cell"} tabIndex={0}>
        <Tag color={directionColors[view.direction]}>{directionLabels[view.direction]}</Tag>
        {!compact ? <small>{view.research_date}</small> : historical ? <small>{shortResearchDate(view.research_date)}</small> : null}
      </span>
    </Tooltip>
  );
}

export function CycleJudgments({ views }: { views?: TrackCycleViews | null }) {
  return (
    <div className="track-cycle-views">
      {buildCycleCells(views).map((cell) => (
        <div key={cell.cycle}>
          <div className="track-cycle-label">{cell.label} <small>{cell.window}</small></div>
          <CycleJudgmentCell view={cell.view} />
        </div>
      ))}
    </div>
  );
}

/** 详情页展示完整评分日期；表格紧凑模式在同批次研究时省略重复日期，仅跨期时内联标注历史日期。 */
export function ScoreSource({
  source,
  latestSnapshotId,
  latestResearchDate,
  compact = false
}: {
  source?: TrackResearchSource | null;
  latestSnapshotId?: number | null;
  latestResearchDate?: string | null;
  compact?: boolean;
}) {
  if (!source) return null;
  const historical = isHistoricalResearchSource(source, latestSnapshotId, latestResearchDate);
  if (compact && !historical) return null;
  const label = compact ? `历史 ${shortResearchDate(source.research_date)}` : scoreSourceText(source, latestSnapshotId);
  return (
    <Tooltip title={`评分来源：${sourceDescription(source)}`}>
      <small className={compact ? "track-score-source is-inline" : "track-score-source"}>{label}</small>
    </Tooltip>
  );
}

export function VerificationDate({
  date,
  note,
  compact = false
}: {
  date?: string | null;
  note?: string | null;
  compact?: boolean;
}) {
  const status = verificationStatus(date);
  if (!status) return compact ? <span className="track-cell-empty">—</span> : null;
  const fullLabel = status === "overdue" ? "已到期" : status === "due" ? "今日验证" : "待验证";
  const shortLabel = status === "overdue" ? "到期" : "今日";
  const tipTitle = note ? `${fullLabel} · ${date} · ${note}` : `${fullLabel} · ${date}`;
  if (compact && status === "upcoming") {
    return (
      <Tooltip title={tipTitle}>
        <span className="track-verification-date is-compact">
          <small className="is-plain">{shortResearchDate(date)}</small>
        </span>
      </Tooltip>
    );
  }
  return (
    <Tooltip title={tipTitle}>
      <span className={compact ? "track-verification-date is-compact" : "track-verification-date"}>
        <Tag color={status === "overdue" ? "orange" : status === "due" ? "gold" : undefined}>
          {compact ? shortLabel : fullLabel}
        </Tag>
        <small className={status === "overdue" ? "is-overdue" : status === "due" ? "is-due" : undefined}>
          {compact ? shortResearchDate(date) : date}
        </small>
      </span>
    </Tooltip>
  );
}
