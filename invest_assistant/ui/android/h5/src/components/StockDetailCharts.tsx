import * as echarts from "echarts/core";
import { BarChart, LineChart } from "echarts/charts";
import { GridComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import { useEffect, useRef } from "react";
import {
  OVERVIEW_BAR_MAX_POINTS,
  OVERVIEW_TREND_CHART_HEIGHT,
  STOCK_CHART_BAR_MAX_WIDTH,
  STOCK_CHART_BAR_RADIUS,
  researchTrendTone,
  stockChartPalette,
  type ChartMode,
  type ResearchTrendDirection
} from "./stockCharts";

echarts.use([BarChart, LineChart, GridComponent, CanvasRenderer]);

/**
 * 标的详情的图表都是纯展示：系列设 silent 不吃触摸，手指从图上起手也能横滑切子页签。
 * 选项对象每次渲染都是新的，按内容签名去重，父组件重渲染、横滑预挂载时不重建图表。
 */
function useEchart(option: unknown, height: number) {
  const ref = useRef<HTMLDivElement>(null);
  const optionRef = useRef(option);
  optionRef.current = option;
  const signature = JSON.stringify(option);
  useEffect(() => {
    if (!ref.current) return;
    const chart = echarts.init(ref.current);
    chart.setOption(optionRef.current as never);
    const resize = () => chart.resize();
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      chart.dispose();
    };
  }, [signature]);
  return <div className="stock-detail-chart" style={{ height }} ref={ref} />;
}

export function ScoreTrendBar({ labels, values }: { labels: string[]; values: number[] }) {
  const palette = stockChartPalette();
  return useEchart({
    animationDuration: 260,
    grid: { left: 26, right: 8, top: 12, bottom: 24 },
    xAxis: {
      type: "category",
      data: labels,
      axisLabel: { color: palette.text, fontSize: 10, interval: 0, hideOverlap: true },
      axisLine: { lineStyle: { color: palette.grid } },
      axisTick: { show: false }
    },
    yAxis: {
      type: "value",
      min: 0,
      max: 10,
      interval: 5,
      axisLabel: { color: palette.text, fontSize: 10 },
      splitLine: { lineStyle: { color: palette.grid } }
    },
    series: [{
      type: "bar",
      silent: true,
      barMaxWidth: STOCK_CHART_BAR_MAX_WIDTH,
      itemStyle: { color: palette.accent, borderRadius: STOCK_CHART_BAR_RADIUS },
      data: values
    }]
  }, 180);
}

export type ResearchTrendKind = "score" | "trend" | "valuation";
export type ResearchTrendPoint = { date: string; value: number; label: string };

function hexToRgba(hex: string, alpha: number) {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function verticalFade(color: string, topAlpha: number) {
  return {
    type: "linear" as const,
    x: 0,
    y: 0,
    x2: 0,
    y2: 1,
    colorStops: [
      { offset: 0, color: hexToRgba(color, topAlpha) },
      { offset: 1, color: hexToRgba(color, 0) }
    ]
  };
}

function formatTrendDate(date: string, sameYear: boolean) {
  return sameYear ? date.slice(5) : `${date.slice(2, 4)}/${date.slice(5, 7)}`;
}

function scoreDisplayLabels(points: ResearchTrendPoint[]) {
  const parsed = points.map((point) => {
    const [first, ...rest] = point.label.split(" ");
    if (!rest.length) return { grade: "", score: point.label };
    return { grade: first, score: rest.join(" ") };
  });
  const grades = new Set(parsed.map((item) => item.grade).filter((grade) => grade && grade !== "-"));
  const sameGrade = grades.size <= 1;
  return parsed.map((item, index) => {
    if (sameGrade || !item.grade || item.grade === "-") return item.score;
    return index === 0 || item.grade !== parsed[index - 1].grade ? `${item.grade} ${item.score}` : item.score;
  });
}

function barAxisRange(values: number[]) {
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const diff = rawMax - rawMin;
  if (diff === 0) {
    return { min: 0, max: rawMax > 0 ? rawMax * 1.35 : 1 };
  }
  const padBelow = Math.max(diff * 1.2, rawMax * 0.12);
  const min = rawMin >= 0 ? Math.max(0, rawMin - padBelow) : rawMin - padBelow;
  return { min, max: rawMax + diff * 0.15 };
}

function sparkAxisRange(values: number[]) {
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const diff = rawMax - rawMin;
  const span = diff > 0 ? diff : Math.max(Math.abs(rawMax) * 0.1, 1);
  return { min: rawMin - span * 0.24, max: rawMax + span * 0.3 };
}

function selectSparkLabelIndices(values: number[]) {
  const last = values.length - 1;
  const picked = new Set<number>([0, last]);
  if (values.length <= 2) return picked;
  let minIdx = 1;
  let maxIdx = 1;
  for (let i = 1; i < last; i++) {
    if (values[i] < values[minIdx]) minIdx = i;
    if (values[i] > values[maxIdx]) maxIdx = i;
  }
  for (const idx of [maxIdx, minIdx]) {
    if ([...picked].every((existing) => Math.abs(existing - idx) >= 2)) {
      picked.add(idx);
    }
  }
  return picked;
}

/** 趋势阶梯图只保留首点、变档拐点和末点，隐藏连续未变档位的中间圆点。 */
export function trendKeyPointIndices(points: Pick<ResearchTrendPoint, "value">[]) {
  const last = points.length - 1;
  const indices: number[] = [];
  points.forEach((point, index) => {
    if (index === 0 || index === last || point.value !== points[index - 1].value) {
      indices.push(index);
    }
  });
  return indices;
}

/**
 * 概览指标卡图表配置：
 * - 评分与合理市值在记录 ≤ 4 期时用圆角细柱图，超过 4 期自动切换去轴轻量曲线；
 * - 趋势用去噪拐点阶梯线，纵轴按实际出现档位缩放；
 * - 三张图统一隐藏左纵轴列、固定左右边距，保证跨卡左对齐。
 */
const OVERVIEW_GRID = { left: 12, right: 12, top: 22, bottom: 22, containLabel: false };

function lineAxisConfig(dates: string[], palette: ReturnType<typeof stockChartPalette>) {
  const edgeAlign = dates.length > 1
    ? { alignMinLabel: "left" as const, alignMaxLabel: "right" as const }
    : {};
  return {
    type: "category" as const,
    boundaryGap: dates.length === 1,
    data: dates,
    axisLabel: {
      color: palette.subtle,
      fontSize: 11,
      margin: 7,
      hideOverlap: true,
      showMinLabel: true,
      showMaxLabel: true,
      ...edgeAlign
    },
    axisLine: { show: true, lineStyle: { color: palette.grid } },
    axisTick: { show: false }
  };
}

function pointDotStyle(isLast: boolean, tone: string, panel: string) {
  return isLast
    ? { color: tone, borderColor: hexToRgba(tone, 0.24), borderWidth: 4 }
    : { color: panel, borderColor: tone, borderWidth: 2 };
}

export function buildResearchTrendOption({
  kind,
  direction = "flat",
  points,
  mode
}: {
  kind: ResearchTrendKind;
  direction?: ResearchTrendDirection;
  points: ResearchTrendPoint[];
  mode?: ChartMode;
}) {
  const palette = stockChartPalette(mode);
  const tone = researchTrendTone(direction, palette);
  const sameYear = new Set(points.map((point) => point.date.slice(0, 4))).size <= 1;
  const dates = points.map((point) => formatTrendDate(point.date, sameYear));
  const last = points.length - 1;
  const values = points.map((point) => point.value);
  const displayLabels = kind === "score" ? scoreDisplayLabels(points) : points.map((point) => point.label);

  if (kind !== "trend" && points.length <= OVERVIEW_BAR_MAX_POINTS) {
    const { min, max } = barAxisRange(values);
    return {
      animationDuration: 260,
      grid: OVERVIEW_GRID,
      xAxis: {
        type: "category" as const,
        boundaryGap: true,
        data: dates,
        axisLabel: { color: palette.subtle, fontSize: 11, interval: 0, hideOverlap: true, margin: 7 },
        axisLine: { show: true, lineStyle: { color: palette.grid } },
        axisTick: { show: false }
      },
      yAxis: { type: "value" as const, show: false, min, max },
      series: [{
        type: "bar" as const,
        silent: true,
        barWidth: points.length <= 2 ? 30 : 24,
        data: points.map((point, index) => {
          const isLast = index === last;
          return {
            value: point.value,
            itemStyle: {
              color: isLast ? tone : palette.barMuted,
              opacity: isLast ? 0.92 : 0.7,
              borderRadius: [5, 5, 2, 2]
            },
            label: {
              show: true,
              position: "top" as const,
              distance: 5,
              formatter: displayLabels[index],
              color: isLast ? tone : palette.text,
              fontSize: 11,
              fontWeight: isLast ? 650 : 500
            }
          };
        })
      }]
    };
  }

  if (kind === "trend") {
    const minRank = Math.min(...values);
    const maxRank = Math.max(...values);
    const keySet = new Set(trendKeyPointIndices(points));
    return {
      animationDuration: 260,
      grid: OVERVIEW_GRID,
      xAxis: lineAxisConfig(dates, palette),
      yAxis: {
        type: "value" as const,
        inverse: true,
        show: false,
        min: Math.max(-0.5, minRank - 0.65),
        max: Math.min(5.5, maxRank + 0.65)
      },
      series: [{
        type: "line" as const,
        silent: true,
        step: "end" as const,
        symbol: "circle",
        lineStyle: { width: 2, color: tone },
        areaStyle: { origin: "end" as const, color: verticalFade(tone, 0.12) },
        data: points.map((point, index) => {
          const isKey = keySet.has(index);
          const isLast = index === last;
          const steppedDown = index > 0 && point.value > points[index - 1].value;
          const position = isLast && steppedDown ? "left" : !isLast && index > 0 && steppedDown ? "bottom" : "top";
          const align = position === "left" || points.length === 1
            ? undefined
            : index === 0 ? "left" : isLast ? "right" : "center";
          return {
            value: point.value,
            symbolSize: isLast ? 8 : isKey ? 6 : 0,
            itemStyle: pointDotStyle(isLast, tone, palette.panel),
            label: isKey ? {
              show: true,
              position,
              align,
              distance: position === "left" ? 8 : 6,
              formatter: point.label,
              color: isLast ? tone : palette.text,
              fontSize: 11,
              fontWeight: isLast ? 650 : 500
            } : { show: false }
          };
        })
      }]
    };
  }

  const { min, max } = sparkAxisRange(values);
  const labeledIndices = selectSparkLabelIndices(values);
  return {
    animationDuration: 260,
    grid: OVERVIEW_GRID,
    xAxis: lineAxisConfig(dates, palette),
    yAxis: { type: "value" as const, show: false, min, max },
    series: [{
      type: "line" as const,
      silent: true,
      symbol: "circle",
      lineStyle: { width: 2, color: tone },
      areaStyle: { color: verticalFade(tone, 0.16) },
      data: points.map((point, index) => {
        const isLast = index === last;
        const showLabel = labeledIndices.has(index);
        return {
          value: point.value,
          symbolSize: isLast ? 8 : showLabel ? 6 : 4,
          itemStyle: pointDotStyle(isLast, tone, palette.panel),
          label: showLabel ? {
            show: true,
            position: "top" as const,
            align: index === 0 ? "left" : isLast ? "right" : "center",
            distance: 6,
            formatter: displayLabels[index],
            color: isLast ? tone : palette.text,
            fontSize: 11,
            fontWeight: isLast ? 650 : 500
          } : { show: false }
        };
      })
    }]
  };
}

export function ResearchTrendLine({ kind, direction = "flat", points }: {
  kind: ResearchTrendKind;
  direction?: ResearchTrendDirection;
  points: ResearchTrendPoint[];
}) {
  return useEchart(buildResearchTrendOption({ kind, direction, points }), OVERVIEW_TREND_CHART_HEIGHT);
}
