import type { PortfolioReviewCalendarItem, PortfolioReviewCurvePoint } from "../../types/api";

export type DrawdownWindow = {
  peakDate: string;
  troughDate: string;
  drawdownPct: number;
};

/** 找出与后端 _max_drawdown_pct 同口径的最大回撤峰值日到谷底日区间 */
export function findMaxDrawdownWindow(points: PortfolioReviewCurvePoint[]): DrawdownWindow | null {
  if (points.length < 2) return null;
  let peak = 0;
  let peakDate = points[0].date;
  let maxDrawdown = 0;
  let best: DrawdownWindow | null = null;
  for (const point of points) {
    const value = Number(point.portfolio_return_pct ?? 0);
    if (value > peak) {
      peak = value;
      peakDate = point.date;
    }
    const dd = value - peak;
    if (dd < maxDrawdown) {
      maxDrawdown = dd;
      best = { peakDate, troughDate: point.date, drawdownPct: dd };
    }
  }
  return best;
}

/** 找出悬停日历格（日 / 月 / 年 key）在曲线上的起止日期区间 */
export function findHighlightDateSpan(
  points: PortfolioReviewCurvePoint[],
  bucketKey: string | null
): [string, string] | null {
  if (!bucketKey || !points.length) return null;
  let first: string | null = null;
  let last: string | null = null;
  for (const point of points) {
    if (point.date === bucketKey || point.date.startsWith(`${bucketKey}-`)) {
      if (!first) first = point.date;
      last = point.date;
    }
  }
  return first && last ? [first, last] : null;
}

/** 同年横轴只显示 MM-DD；跨年时紧凑显示 YY-MM-DD */
export function formatCurveAxisDate(dateStr: string, points: PortfolioReviewCurvePoint[]): string {
  if (!dateStr || dateStr.length < 10) return dateStr || "";
  if (points.length <= 1) return dateStr.slice(5);
  const firstYear = points[0].date.slice(0, 4);
  const lastYear = points[points.length - 1].date.slice(0, 4);
  return firstYear === lastYear ? dateStr.slice(5) : dateStr.slice(2);
}

/** 统一带符号百分比：避免 -0.00%，正数带 +、负数用数学减号 − */
export function formatSignedPct(value?: number | null): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "-";
  const rounded = Math.round(value * 100) / 100;
  if (rounded === 0) return "0.00%";
  return `${rounded > 0 ? "+" : "−"}${Math.abs(rounded).toFixed(2)}%`;
}

export function calendarTitleForGranularity(granularity: string): string {
  if (granularity === "day") return "每日盈亏";
  if (granularity === "year") return "年度盈亏";
  return "每月盈亏";
}

export function summarizeCalendar(items: PortfolioReviewCalendarItem[]) {
  const filled = items
    .map((item) => item.return_pct)
    .filter((value): value is number => value !== null && value !== undefined && Number.isFinite(value));
  let up = 0;
  let down = 0;
  let flat = 0;
  for (const value of filled) {
    const rounded = Math.round(value * 100) / 100;
    if (rounded > 0) up += 1;
    else if (rounded < 0) down += 1;
    else flat += 1;
  }
  const decided = up + down;
  return {
    up,
    down,
    flat,
    winRatePct: decided > 0 ? (up / decided) * 100 : null,
    best: filled.length ? Math.max(...filled) : null,
    worst: filled.length ? Math.min(...filled) : null
  };
}
