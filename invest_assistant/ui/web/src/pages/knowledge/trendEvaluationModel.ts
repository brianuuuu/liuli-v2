import type { EChartsOption } from "echarts";
import { themeColors } from "../../app/themeColors.ts";
import { STOCK_CHART_BAR_MAX_WIDTH, STOCK_CHART_BAR_RADIUS, stockChartPalette } from "../stock-analysis/stockChartPalette.ts";
import { TREND_LEVELS } from "../stock-analysis/trendPresentation.ts";
import type {
  TrendEvaluationGroup,
  TrendEvaluationItem,
  TrendEvaluationLevelSummary,
  TrendEvaluationRead,
  TrendEvaluationSummary,
  TrendEvaluationWeek
} from "../../types/api";

export type EvalMetric = "mean" | "median";
export type EvalChartMode = "bar" | "matrix" | "curve";
export type EvalDrillFilter = "all" | "miss_high" | "miss_low";

export const SMALL_SAMPLE_THRESHOLD = 5;
export const SMALL_WINDOW_SAMPLES = 10;
export const SMALL_WINDOW_WEEKS = 3;

const SERIES_COLORS_LIGHT = ["#2563eb", "#0891b2", "#7c3aed", "#d97706", "#ea580c", "#64748b"];
const SERIES_COLORS_DARK = ["#60a5fa", "#22d3ee", "#a78bfa", "#fbbf24", "#fb923c", "#94a3b8"];

export function formatWeekLabel(week: Pick<TrendEvaluationWeek, "week_start" | "week_end">): string {
  const start = week.week_start.slice(5);
  const end = week.week_end.slice(5);
  return start.slice(0, 2) === end.slice(0, 2) ? `${start}–${end.slice(3)}` : `${start}–${end}`;
}

export function formatSignedPct(value?: number | null, digits = 2): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  const pct = value * 100;
  const sign = pct > 0 ? "+" : pct < 0 ? "−" : "";
  return `${sign}${Math.abs(pct).toFixed(digits)}%`;
}

export function formatExcessPct(value?: number | null, digits = 2): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  const pct = value * 100;
  const sign = pct > 0 ? "+" : pct < 0 ? "−" : "";
  return `${sign}${Math.abs(pct).toFixed(digits)}pct`;
}

export function formatRatePct(value?: number | null): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return `${Math.round(value * 100)}%`;
}

export function pnlTone(value?: number | null): "up" | "down" | "flat" {
  if (value === null || value === undefined || Math.abs(value) < 1e-6) return "flat";
  return value > 0 ? "up" : "down";
}

export function groupReturn(group: TrendEvaluationGroup, metric: EvalMetric): number | null {
  return (metric === "mean" ? group.mean_return : group.median_return) ?? null;
}

export function groupExcess(group: TrendEvaluationGroup, metric: EvalMetric): number | null {
  return (metric === "mean" ? group.excess_mean : group.excess_median) ?? null;
}

export function weekSpread(week: TrendEvaluationWeek, metric: EvalMetric): number | null {
  return (metric === "mean" ? week.spread_mean : week.spread_median) ?? null;
}

export function levelCumulative(row: TrendEvaluationLevelSummary, metric: EvalMetric): number | null {
  return (metric === "mean" ? row.cumulative_mean : row.cumulative_median) ?? null;
}

export function levelCumulativeExcess(row: TrendEvaluationLevelSummary, metric: EvalMetric): number | null {
  return (metric === "mean" ? row.excess_cumulative_mean : row.excess_cumulative_median) ?? null;
}

export function levelAvgWeeklyExcess(row: TrendEvaluationLevelSummary, metric: EvalMetric): number | null {
  return (metric === "mean" ? row.avg_weekly_excess_mean : row.avg_weekly_excess_median) ?? null;
}

/** 矩阵单元格热力背景：按幅度轻度着红/绿半透明色，深浅主题自适应。 */
export function matrixCellHeatBg(value?: number | null): string | undefined {
  if (value === null || value === undefined || Number.isNaN(value) || Math.abs(value) < 0.005) return undefined;
  const pct = Math.min(22, Math.round(7 + (Math.abs(value) / 0.1) * 15));
  const colorVar = value > 0 ? "var(--ll-up)" : "var(--ll-down)";
  return `color-mix(in srgb, ${colorVar} ${pct}%, transparent)`;
}

export function pickSummaryKpis(summary: TrendEvaluationSummary, metric: EvalMetric) {
  return {
    highCumulative: (metric === "mean" ? summary.high_cumulative_mean : summary.high_cumulative_median) ?? null,
    lowCumulative: (metric === "mean" ? summary.low_cumulative_mean : summary.low_cumulative_median) ?? null,
    excessHigh: (metric === "mean" ? summary.excess_high_cumulative_mean : summary.excess_high_cumulative_median) ?? null,
    spread: (metric === "mean" ? summary.spread_cumulative_mean : summary.spread_cumulative_median) ?? null,
    positiveSpreadWeeks: metric === "mean" ? summary.positive_spread_weeks_mean : summary.positive_spread_weeks_median,
    validSpreadWeeks: summary.valid_spread_weeks,
    benchmarkCumulative: summary.benchmark_cumulative_return ?? null,
    highMatchedBenchmark: summary.high_matched_benchmark_return ?? summary.benchmark_cumulative_return ?? null,
    highWeeksCount: summary.high_weeks_count ?? summary.weeks_count
  };
}

export function isMisjudgmentItem(item: TrendEvaluationItem, kind: "miss_high" | "miss_low"): boolean {
  if (kind === "miss_high") {
    if (item.trend_level !== "T0" && item.trend_level !== "T1" && item.trend_level !== "T2") return false;
    return item.excess_return !== null && item.excess_return !== undefined ? item.excess_return < 0 : item.weekly_return < 0;
  }
  if (item.trend_level !== "T4" && item.trend_level !== "T5") return false;
  return item.weekly_return > 0 && (item.excess_return === null || item.excess_return === undefined || item.excess_return > 0);
}

export function filterDrillItems(
  items: TrendEvaluationItem[],
  selectedLevel: string | null,
  filter: EvalDrillFilter
): TrendEvaluationItem[] {
  return items.filter((item) => {
    if (selectedLevel && item.trend_level !== selectedLevel) return false;
    if (filter === "miss_high") return isMisjudgmentItem(item, "miss_high");
    if (filter === "miss_low") return isMisjudgmentItem(item, "miss_low");
    return true;
  });
}

export function findRevisionWeekKey(weeks: TrendEvaluationWeek[], updatedAt?: string | null): string | null {
  if (!updatedAt || weeks.length === 0) return null;
  const updatedDate = updatedAt.slice(0, 10);
  if (updatedDate < weeks[0].base_date || updatedDate > weeks[weeks.length - 1].week_end) return null;
  const matched = weeks.find((week) => updatedDate <= week.week_end);
  return matched ? matched.week_key : null;
}

export function buildWeeklyBarOption(
  week: TrendEvaluationWeek,
  metric: EvalMetric,
  selectedLevel: string | null,
  mode: "light" | "dark"
): EChartsOption {
  const colors = themeColors(mode);
  const palette = stockChartPalette(mode);
  const labels = week.groups.map((g) => `${g.level} (${g.count})`);
  const data = week.groups.map((g) => {
    const raw = groupReturn(g, metric);
    const val = raw === null ? null : Number((raw * 100).toFixed(2));
    const isPositive = val !== null && val >= 0;
    const isDimmed = Boolean(selectedLevel && selectedLevel !== g.level);
    return {
      value: val,
      level: g.level,
      count: g.count,
      upCount: g.up_count,
      excess: groupExcess(g, metric),
      label: {
        position: isPositive ? ("top" as const) : ("bottom" as const)
      },
      itemStyle: {
        color: isPositive ? colors.up : colors.down,
        opacity: isDimmed ? 0.3 : 0.9,
        borderColor: selectedLevel === g.level ? colors.accent : "transparent",
        borderWidth: selectedLevel === g.level ? 2 : 0,
        borderRadius: isPositive ? STOCK_CHART_BAR_RADIUS : [0, 0, 4, 4]
      }
    };
  });

  const benchPct =
    week.benchmark_return !== null && week.benchmark_return !== undefined
      ? Number((week.benchmark_return * 100).toFixed(2))
      : null;

  return {
    animationDuration: 260,
    grid: { left: 52, right: 20, top: 28, bottom: 38 },
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      backgroundColor: colors.panel,
      borderColor: colors.border,
      textStyle: { color: colors.text, fontSize: 12 },
      formatter: (params: unknown) => {
        const list = Array.isArray(params) ? params : [params];
        const first = list[0] as { data?: { level?: string; count?: number; upCount?: number; value?: number | null; excess?: number | null } } | undefined;
        const d = first?.data;
        if (!d?.level) return "";
        const retText = d.value === null || d.value === undefined ? "无样本" : `${d.value > 0 ? "+" : ""}${d.value.toFixed(2)}%`;
        const exText = formatExcessPct(d.excess);
        const upText = d.count ? `${d.upCount ?? 0}/${d.count}` : "—";
        return `${d.level}（${d.count ?? 0} 只 · 上涨 ${upText}）<br/>${metric === "mean" ? "等权均值" : "中位数"}：<b>${retText}</b><br/>超额沪深300：${exText}`;
      }
    },
    xAxis: {
      type: "category",
      data: labels,
      axisLine: { lineStyle: { color: palette.grid } },
      axisTick: { show: false },
      axisLabel: { color: colors.text2, fontSize: 12 }
    },
    yAxis: {
      type: "value",
      axisLabel: { color: palette.text, fontSize: 12, formatter: "{value}%" },
      splitLine: { lineStyle: { color: palette.grid } }
    },
    series: [
      {
        name: metric === "mean" ? "等权均值" : "中位数",
        type: "bar",
        barMaxWidth: STOCK_CHART_BAR_MAX_WIDTH,
        label: {
          show: true,
          fontSize: 11,
          color: colors.text2,
          formatter: (p: { value?: unknown }) => {
            if (typeof p.value !== "number") return "";
            return `${p.value > 0 ? "+" : ""}${p.value.toFixed(2)}%`;
          }
        },
        data,
        ...(benchPct !== null
          ? {
              markLine: {
                silent: true,
                symbol: "none",
                lineStyle: { color: colors.accent, type: "dashed", width: 1.5 },
                label: {
                  formatter: `沪深300 ${benchPct > 0 ? "+" : ""}${benchPct.toFixed(2)}%`,
                  color: colors.accent,
                  fontSize: 11,
                  position: "insideEndTop"
                },
                data: [{ yAxis: benchPct }]
              }
            }
          : {})
      }
    ]
  };
}

export function buildCumulativeLineOption(
  evaluation: TrendEvaluationRead,
  metric: EvalMetric,
  selectedLevel: string | null,
  mode: "light" | "dark"
): EChartsOption {
  const colors = themeColors(mode);
  const palette = stockChartPalette(mode);
  const seriesColors = mode === "dark" ? SERIES_COLORS_DARK : SERIES_COLORS_LIGHT;
  const xLabels = evaluation.weeks.map(formatWeekLabel);
  const byLevel = metric === "mean" ? evaluation.summary.cumulative_series.mean_by_level : evaluation.summary.cumulative_series.median_by_level;
  const revisionKey = findRevisionWeekKey(evaluation.weeks, evaluation.researcher_updated_at);
  const revisionIndex = revisionKey ? evaluation.weeks.findIndex((w) => w.week_key === revisionKey) : -1;

  const series: NonNullable<EChartsOption["series"]> = TREND_LEVELS.map((level, idx) => {
    const rawValues = byLevel[level] ?? [];
    const isSelected = selectedLevel === level;
    const isDimmed = Boolean(selectedLevel && !isSelected);
    return {
      name: level,
      type: "line",
      smooth: false,
      connectNulls: true,
      symbol: "circle",
      symbolSize: isSelected ? 7 : 5,
      lineStyle: {
        width: isSelected ? 3 : 2,
        opacity: isDimmed ? 0.22 : 1,
        color: seriesColors[idx]
      },
      itemStyle: {
        color: seriesColors[idx],
        opacity: isDimmed ? 0.22 : 1
      },
      data: rawValues.map((v) => (v === null || v === undefined ? null : Number((v * 100).toFixed(2))))
    };
  });

  series.push({
    name: "沪深300",
    type: "line",
    smooth: false,
    connectNulls: true,
    symbol: "none",
    lineStyle: { width: 1.5, type: "dashed", color: colors.muted },
    itemStyle: { color: colors.muted },
    data: evaluation.summary.cumulative_series.benchmark.map((v) =>
      v === null || v === undefined ? null : Number((v * 100).toFixed(2))
    ),
    ...(revisionIndex >= 0
      ? {
          markLine: {
            silent: true,
            symbol: "none",
            lineStyle: { color: colors.accent, type: "dotted", width: 1.4 },
            label: { formatter: "Profile 更新", color: colors.accent, fontSize: 11, position: "insideEndTop" },
            data: [{ xAxis: xLabels[revisionIndex] }]
          }
        }
      : {})
  });

  return {
    animationDuration: 260,
    grid: { left: 52, right: 20, top: 34, bottom: 32 },
    legend: {
      top: 0,
      left: 0,
      itemWidth: 14,
      itemHeight: 8,
      textStyle: { color: colors.text2, fontSize: 12 }
    },
    tooltip: {
      trigger: "axis",
      backgroundColor: colors.panel,
      borderColor: colors.border,
      textStyle: { color: colors.text, fontSize: 12 },
      formatter: (params: unknown) => {
        const list = (Array.isArray(params) ? params : [params]) as { axisValue?: string; seriesName?: string; marker?: string; value?: unknown }[];
        if (!list.length) return "";
        const head = `<div style="font-weight:600;margin-bottom:4px">${list[0].axisValue ?? ""}</div>`;
        const lines = list
          .filter((item) => typeof item.value === "number")
          .map((item) => {
            const num = item.value as number;
            return `${item.marker ?? ""}${item.seriesName}: <b>${num > 0 ? "+" : ""}${num.toFixed(2)}%</b>`;
          });
        return head + lines.join("<br/>");
      }
    },
    xAxis: {
      type: "category",
      data: xLabels,
      axisLine: { lineStyle: { color: palette.grid } },
      axisTick: { show: false },
      axisLabel: { color: palette.text, fontSize: 12 }
    },
    yAxis: {
      type: "value",
      axisLabel: { color: palette.text, fontSize: 12, formatter: "{value}%" },
      splitLine: { lineStyle: { color: palette.grid } }
    },
    series
  };
}
