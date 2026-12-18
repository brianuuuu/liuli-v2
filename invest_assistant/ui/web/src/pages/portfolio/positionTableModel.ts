import type { PortfolioPosition } from "../../types/api";

const MARKET_CLOSE_MINUTES = 15 * 60;
const INTRADAY_STALE_MINUTES = 30;

function parseQuoteStamp(value?: string | null): { date: string; minutes: number; full: string } | null {
  if (!value) return null;
  const normalized = value.replace("T", " ").trim();
  if (normalized.length < 16) return null;
  const date = normalized.slice(0, 10);
  const hour = Number(normalized.slice(11, 13));
  const minute = Number(normalized.slice(14, 16));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(hour) || Number.isNaN(minute)) return null;
  return { date, minutes: hour * 60 + minute, full: normalized.slice(0, 16) };
}

/** 找出本页持仓里最新的行情时间戳（按标准 YYYY-MM-DD HH:mm 字典序比较，与浏览器时区无关） */
export function findLatestQuoteTime(positions: Pick<PortfolioPosition, "quote_time">[]): string | null {
  let latest: string | null = null;
  for (const item of positions) {
    const stamp = parseQuoteStamp(item.quote_time);
    if (stamp && (!latest || stamp.full > latest)) {
      latest = stamp.full;
    }
  }
  return latest;
}

/**
 * 判断单只持仓行情是否滞后：
 * - 跨自然日落后于最新一条行情 -> 滞后；
 * - 同一自然日 15:00 及之后已属 A 股收盘价 -> 不算滞后（避免盘后 15:36 刷新把 15:00 收盘价误标黄）；
 * - 同一自然日 15:00 之前落后最新一条超过 30 分钟 -> 滞后。
 */
export function isQuoteStale(quoteTime?: string | null, latestQuoteTime?: string | null): boolean {
  const quote = parseQuoteStamp(quoteTime);
  const latest = parseQuoteStamp(latestQuoteTime);
  if (!quote || !latest) return false;
  if (quote.date < latest.date) return true;
  if (quote.date > latest.date) return false;
  if (quote.minutes >= MARKET_CLOSE_MINUTES) return false;
  return latest.minutes - quote.minutes > INTRADAY_STALE_MINUTES;
}

function localTodayDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** 当日行情精简为 HH:mm，非当日（昨收/跨日滞后）保留 MM-DD HH:mm 避免误判日期 */
export function formatCompactQuoteTime(
  quoteTime?: string | null,
  latestQuoteTime?: string | null,
  referenceDate: string = localTodayDate()
): string {
  const quote = parseQuoteStamp(quoteTime);
  if (!quote) return "-";
  const baseDate = referenceDate || parseQuoteStamp(latestQuoteTime)?.date || null;
  if (baseDate && quote.date === baseDate) {
    return quote.full.slice(11, 16);
  }
  return quote.full.slice(5, 16);
}

export function summarizePositions(positions: PortfolioPosition[], totalAssets: number) {
  let upCount = 0;
  let downCount = 0;
  let flatCount = 0;
  let totalMarketValue = 0;
  let maxMarketValue = 0;
  let dayPnlSum = 0;
  let hasDayPnl = false;

  for (const item of positions) {
    const mv = Number(item.market_value ?? 0);
    totalMarketValue += mv;
    if (mv > maxMarketValue) maxMarketValue = mv;

    const pnl = item.day_pnl;
    if (pnl !== null && pnl !== undefined && Number.isFinite(pnl)) {
      dayPnlSum += pnl;
      hasDayPnl = true;
    }

    const change = pnl ?? item.day_pct;
    if (change !== null && change !== undefined && Number.isFinite(change)) {
      if (change > 0) upCount += 1;
      else if (change < 0) downCount += 1;
      else flatCount += 1;
    }
  }

  return {
    upCount,
    downCount,
    flatCount,
    totalMarketValue,
    maxMarketValue,
    positionRatioPct: totalAssets > 0 ? (totalMarketValue / totalAssets) * 100 : null,
    totalDayPnl: hasDayPnl ? dayPnlSum : null
  };
}
