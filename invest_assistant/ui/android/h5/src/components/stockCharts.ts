/**
 * 标的详情图表色板，与 Web 端 stockChartPalette 保持同一套取值，
 * 基准是 Web 估值页的「市值对比趋势」。
 */
export type ChartMode = "light" | "dark";

export function resolveChartMode(): ChartMode {
  if (typeof document === "undefined") return "light";
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

export function stockChartPalette(mode: ChartMode = resolveChartMode()) {
  const dark = mode === "dark";
  return {
    text: dark ? "#aab2bf" : "#64748b",
    subtle: dark ? "#6b7280" : "#9ca3af",
    grid: dark ? "#2b333e" : "#e5eaf1",
    accent: dark ? "#60a5fa" : "#2563eb",
    rise: dark ? "#f87171" : "#dc2626",
    fall: dark ? "#4ade80" : "#16a34a",
    panel: dark ? "#17191d" : "#ffffff",
    barMuted: dark ? "#374151" : "#cbd5e1"
  };
}

export type ResearchTrendDirection = "up" | "down" | "flat" | "first";

export function researchTrendTone(
  direction: ResearchTrendDirection,
  palette: ReturnType<typeof stockChartPalette>
) {
  if (direction === "up") return palette.rise;
  if (direction === "down") return palette.fall;
  return palette.accent;
}

export const STOCK_CHART_BAR_MAX_WIDTH = 22;
export const STOCK_CHART_BAR_RADIUS: [number, number, number, number] = [3, 3, 0, 0];
export const OVERVIEW_TREND_CHART_HEIGHT = 96;
export const OVERVIEW_BAR_MAX_POINTS = 4;
