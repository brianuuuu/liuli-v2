import type { RankingType, RankingWindow } from "../../../api/marketRadar";
import type { TagHeat } from "../../../types/api";

export type RisingRankingType = Exclude<RankingType, "all">;
export type RisingRankingWindow = Extract<RankingWindow, "7d" | "30d">;
export type HeatDirection = "up" | "down";

export const risingWindows: { value: RisingRankingWindow; label: string; baselineLabel: string }[] = [
  { value: "7d", label: "最近7天", baselineLabel: "较 1 天前排名" },
  { value: "30d", label: "最近30天", baselineLabel: "较 7 天前排名" }
];

export const risingTypes: { value: RisingRankingType; label: string }[] = [
  { value: "hotword", label: "市场热词" },
  { value: "track", label: "赛道" },
  { value: "stock", label: "标的" }
];

// 对数跃迁平滑常数与热度加权参数：避免高位微小变动失真，同时过滤全池低热度尾部噪音
const RANK_SMOOTH_K = 5;
const DENSE_POOL_THRESHOLD = 60;
const RISING_ACTIVE_MAX_RANK = 80;
const NEW_BURST_MAX_RANK = 40;
const COOLING_ACTIVE_PREV_MAX_RANK = 80;
const MIN_RISING_HEAT = 1.5;
const MIN_DENSE_ACTIVITY = 3;
const NEW_ENTRY_VELOCITY_FACTOR = 0.55;

function inferPreviousRank(item: Pick<TagHeat, "rank_no" | "previous_rank_no" | "rank_change">): number | null {
  if (item.previous_rank_no != null && Number(item.previous_rank_no) > 0) {
    return Number(item.previous_rank_no);
  }
  const curr = Number(item.rank_no || 0);
  const change = Number(item.rank_change || 0);
  if (curr > 0 && change !== 0) {
    return Math.max(1, curr + change);
  }
  return null;
}

function itemActivity(item: Pick<TagHeat, "trigger_count" | "heat_score">): number {
  return Math.max(Number(item.trigger_count || 0), Number(item.heat_score || 0));
}

export function rankVelocityScore(
  item: Pick<TagHeat, "rank_no" | "previous_rank_no" | "rank_change" | "rank_movement"> & Partial<Pick<TagHeat, "heat_score">>,
  totalRows = 60
): number {
  const curr = Math.max(1, Number(item.rank_no || 1));
  const heatWeight = Math.log1p(Math.max(1, Number(item.heat_score || 0)));
  if (item.rank_movement === "new") {
    const virtualPrev = Math.min(Math.max(totalRows, curr) + 1, Math.max(curr + 15, 65));
    return Math.log((virtualPrev + RANK_SMOOTH_K) / (curr + RANK_SMOOTH_K)) * heatWeight * NEW_ENTRY_VELOCITY_FACTOR;
  }
  const change = Number(item.rank_change || 0);
  const prev = inferPreviousRank(item);
  if (!prev || change === 0) return 0;
  if (change > 0) return Math.log((prev + RANK_SMOOTH_K) / (curr + RANK_SMOOTH_K)) * heatWeight;
  return Math.log((curr + RANK_SMOOTH_K) / (prev + RANK_SMOOTH_K)) * heatWeight;
}

function compareByVelocity(a: TagHeat, b: TagHeat, totalRows: number): number {
  const diffVelocity = rankVelocityScore(b, totalRows) - rankVelocityScore(a, totalRows);
  if (Math.abs(diffVelocity) > 1e-9) return diffVelocity;
  const byHeat = Number(b.heat_score || 0) - Number(a.heat_score || 0);
  if (byHeat !== 0) return byHeat;
  const byRank = Number(a.rank_no || 0) - Number(b.rank_no || 0);
  if (byRank !== 0) return byRank;
  return Number(a.id || 0) - Number(b.id || 0);
}

export function risingTopRows(rows: TagHeat[], limit = 10): TagHeat[] {
  const totalRows = rows.length;
  const densePool = totalRows > DENSE_POOL_THRESHOLD;
  return [...rows]
    .filter((item) => {
      const curr = Number(item.rank_no || 0);
      const heat = Number(item.heat_score || 0);
      if (heat < MIN_RISING_HEAT) return false;
      if (item.rank_movement === "up" && Number(item.rank_change || 0) > 0) {
        if (!densePool) return true;
        return curr > 0 && curr <= RISING_ACTIVE_MAX_RANK && itemActivity(item) >= MIN_DENSE_ACTIVITY;
      }
      if (item.rank_movement === "new") {
        if (!densePool) return true;
        return curr > 0 && curr <= NEW_BURST_MAX_RANK && itemActivity(item) >= MIN_DENSE_ACTIVITY;
      }
      return false;
    })
    .sort((a, b) => compareByVelocity(a, b, totalRows))
    .slice(0, limit);
}

export function coolingTopRows(rows: TagHeat[], limit = 10): TagHeat[] {
  const totalRows = rows.length;
  const densePool = totalRows > DENSE_POOL_THRESHOLD;
  return [...rows]
    .filter((item) => {
      if (item.rank_movement !== "down" || Number(item.rank_change || 0) >= 0) return false;
      if (!densePool) return true;
      const prev = inferPreviousRank(item);
      return prev !== null && prev <= COOLING_ACTIVE_PREV_MAX_RANK;
    })
    .sort((a, b) => compareByVelocity(a, b, totalRows))
    .slice(0, limit);
}

export function formatRankMovement(value: Pick<TagHeat, "rank_change" | "rank_movement">): string {
  if (value.rank_movement === "new") return "新进";
  const next = Number(value.rank_change || 0);
  if (!next) return "持平";
  return next > 0 ? `↑ ${next}` : `↓ ${Math.abs(next)}`;
}

export function formatCurrentRank(value: Pick<TagHeat, "rank_no">): string {
  const rank = Number(value.rank_no || 0);
  return rank > 0 ? `第 ${rank} 名` : "";
}

export function formatRankJourney(value: Pick<TagHeat, "rank_no" | "previous_rank_no">): string {
  const curr = Number(value.rank_no || 0);
  const prev = Number(value.previous_rank_no || 0);
  if (prev > 0 && curr > 0) return `#${prev}→#${curr}`;
  return curr > 0 ? `#${curr}` : "";
}

export function rankMovementClass(value: Pick<TagHeat, "rank_change" | "rank_movement">): string {
  if (value.rank_movement === "new") return "new";
  const next = Number(value.rank_change || 0);
  if (next > 0) return "up";
  if (next < 0) return "down";
  return "";
}
