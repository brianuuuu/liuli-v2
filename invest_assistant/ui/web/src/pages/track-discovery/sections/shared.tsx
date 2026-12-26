import { Tag, Tooltip } from "antd";
import type {
  TrackCandidate,
  TrackCycle,
  TrackIndustryPhase,
  TrackMarketPhase
} from "../../../types/api";

export const trackWindowOptions = [
  { value: "24h", label: "24h" },
  { value: "7d", label: "7d" },
  { value: "30d", label: "30d" }
];

/** 归档 = 软删除，等同回收站，不进任何默认列表。 */
export const ARCHIVED_STATUS = "archived";

// 跟踪中排在候选之前：列表最常看的是正在跟的那几条，候选是往里补的池子。
export const thesisStatusOptions = [
  { value: "active", label: "跟踪中" },
  { value: "candidate", label: "候选" },
  { value: ARCHIVED_STATUS, label: "归档" }
];

// 枚举一律英文码入库，中文只出现在这一层：换文案不用动后端，也不用改库里的存量值。
// 产业阶段和市场阶段是两套独立的枚举，不要再合成一个 stage。
export const industryPhaseOptions: { value: TrackIndustryPhase; label: string }[] = [
  { value: "intro", label: "导入期" },
  { value: "expansion", label: "扩张期" },
  { value: "mature", label: "成熟期" },
  { value: "contraction", label: "收缩期" }
];

export const marketPhaseOptions: { value: TrackMarketPhase; label: string }[] = [
  { value: "latent", label: "潜伏" },
  { value: "start", label: "启动" },
  { value: "ferment", label: "发酵" },
  { value: "accelerate", label: "加速" },
  { value: "climax", label: "高潮" },
  { value: "divergence", label: "分歧" },
  { value: "recede", label: "退潮" }
];

export const cycleOptions: { value: TrackCycle; label: string }[] = [
  { value: "short", label: "短期" },
  { value: "mid", label: "中期" },
  { value: "long", label: "长期" }
];

function optionLabel<T extends string>(options: { value: T; label: string }[], value?: string | null) {
  if (!value) return "-";
  return options.find((item) => item.value === value)?.label || value;
}

export const industryPhaseLabel = (value?: string | null) => optionLabel(industryPhaseOptions, value);
export const marketPhaseLabel = (value?: string | null) => optionLabel(marketPhaseOptions, value);
export const cycleLabel = (value?: string | null) => optionLabel(cycleOptions, value);

// 评级越高越暖：S 红、A 橙、B 蓝、C/D 灰。和热度档位共用一套冷暖，两个角标并排时
// 颜色差异表达的是"强弱"，不是"两个不同的维度"。
export function gradeTagColor(grade?: string | null) {
  if (grade === "S") return "red";
  if (grade === "A") return "orange";
  if (grade === "B") return "blue";
  return "default";
}

export function heatTierTagColor(tier?: string | null) {
  if (tier === "T0") return "red";
  if (tier === "T1") return "orange";
  if (tier === "T2") return "blue";
  return "default";
}

type TrackMetricTone = "peak" | "strong" | "medium" | "weak";

const HEAT_TIER_ORDER: Record<string, number> = { T0: 0, T1: 1, T2: 2, T3: 3, T4: 4 };

function trackScoreTone(grade?: string | null, score?: number | null): TrackMetricTone {
  if (grade === "S" || (!grade && typeof score === "number" && score >= 8)) return "peak";
  if (grade === "A" || (!grade && typeof score === "number" && score >= 7)) return "strong";
  if (grade === "B" || (!grade && typeof score === "number" && score >= 6)) return "medium";
  return "weak";
}

function trackTierTone(tier?: string | null): TrackMetricTone {
  if (tier === "T0") return "peak";
  if (tier === "T1") return "strong";
  if (tier === "T2") return "medium";
  return "weak";
}

export function nullableTierSorter(
  left?: string | null,
  right?: string | null,
  order?: "ascend" | "descend" | null
): number {
  const l = left ? HEAT_TIER_ORDER[left] : undefined;
  const r = right ? HEAT_TIER_ORDER[right] : undefined;
  if (l == null && r == null) return 0;
  if (l == null) return order === "ascend" ? 1 : -1;
  if (r == null) return order === "ascend" ? -1 : 1;
  return l - r;
}

export function TrackScoreCell({ score, grade }: { score?: number | null; grade?: string | null }) {
  const numeric = score == null ? Number.NaN : Number(score);
  if (!Number.isFinite(numeric)) {
    return <span className="track-cell-empty">—</span>;
  }
  const tip = grade ? `六维评级 ${grade} · 均分 ${numeric.toFixed(1)}` : `六维综合均分 ${numeric.toFixed(1)}`;
  return (
    <Tooltip title={tip}>
      <span className={`track-metric-text is-${trackScoreTone(grade, numeric)}`}>{numeric.toFixed(1)}</span>
    </Tooltip>
  );
}

export function TrackTierCell({ tier }: { tier?: string | null }) {
  if (!tier) return <span className="track-cell-empty">—</span>;
  return (
    <Tooltip title="研究员对市场关注的分档，T0 最高；不是资讯热度">
      <span className={`track-metric-text is-${trackTierTone(tier)}`}>{tier}</span>
    </Tooltip>
  );
}

/**
 * 赛道卡的两个角标：评级说"值不值得配研究精力"，热度档位说"市场是不是已经在交易它"。
 * 两者经常背离，S 级 T4 是还没被发现，C 级 T0 是正在被炒作，所以必须并排显示，
 * 不能合成一个综合角标。
 */
export function TrackGradeTags({
  grade,
  tier,
  score
}: {
  grade?: string | null;
  tier?: string | null;
  score?: number | null;
}) {
  if (!grade) return <Tag color="default">暂无评分</Tag>;
  return (
    <span className="track-grade-tags">
      <Tooltip title="六维综合评级与均分">
        <Tag color={gradeTagColor(grade)}>
          {grade}
          {typeof score === "number" && Number.isFinite(score) ? ` ${score.toFixed(1)}` : ""}
        </Tag>
      </Tooltip>
      {tier ? <Tooltip title="研究员对市场关注的分档，T0 最高；不是资讯热度"><Tag color={heatTierTagColor(tier)}>关注 {tier}</Tag></Tooltip> : null}
    </span>
  );
}

export const confidenceOptions = [
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" }
];

export const confidenceLabel = (value?: string | null) => optionLabel(confidenceOptions, value);

export function formatTime(value?: string | null) {
  if (!value) return "-";
  return value.replace("T", " ").slice(0, 19);
}

export function StatusTag({ status, compact = false }: { status?: string | null; compact?: boolean }) {
  const label = thesisStatusOptions.find((item) => item.value === status)?.label || status || "未知";
  if (compact) {
    const tone = status === "active" ? "active" : status === ARCHIVED_STATUS ? "archived" : "candidate";
    return (
      <span className={`track-status-dot is-${tone}`}>
        <i aria-hidden="true" />
        <span>{label}</span>
      </span>
    );
  }
  const color = status === "active" ? "green" : status === ARCHIVED_STATUS ? "default" : "blue";
  return <Tag color={color}>{label}</Tag>;
}

export function DirectionTag({ direction }: { direction?: string | null }) {
  const color = directionTagColor(direction);
  const label = directionLabel(direction);
  return <Tag color={color}>{label}</Tag>;
}

export function directionLabel(direction?: string | null) {
  return direction === "support" ? "支持" : direction === "weaken" ? "削弱" : direction === "noise" ? "噪音" : "中性";
}

export function directionTagColor(direction?: string | null) {
  return direction === "support" ? "green" : direction === "weaken" ? "red" : direction === "noise" ? "default" : "blue";
}

export function directionAccentColor(direction?: string | null) {
  if (direction === "support") return "var(--ll-success)";
  if (direction === "weaken") return "var(--ll-danger)";
  if (direction === "noise") return "var(--ll-muted)";
  return "var(--ll-accent)";
}

export function candidateTitle(candidate: TrackCandidate) {
  return candidate.tag?.name || "未命名赛道";
}
