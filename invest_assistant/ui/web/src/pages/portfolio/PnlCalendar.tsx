import { Tooltip } from "antd";
import type { CSSProperties } from "react";
import { useLiuliTheme } from "../../app/theme";
import type { PortfolioReviewCalendarItem } from "../../types/api";
import { formatSignedPct, summarizeCalendar } from "./performanceReviewModel";

type Cell = { key: string; label: string; value: number | null } | null;

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

/**
 * 按周期排成方格：当月按星期 7 列，当年 4×3 个月，全部按年。
 * 后端只给有数据的格子，这里补齐整月 / 整年，非交易日和无数据的格子留空。
 */
function buildCells(granularity: string, items: PortfolioReviewCalendarItem[]): { columns: number; header?: string[]; cells: Cell[] } {
  const values = new Map(items.map((item) => [item.key, item.return_pct ?? null]));
  const first = items[0]?.key;
  if (granularity === "day" && first) {
    const month = first.slice(0, 7);
    const [year, monthIndex] = month.split("-").map(Number);
    const days = new Date(year, monthIndex, 0).getDate();
    const offset = (new Date(year, monthIndex - 1, 1).getDay() + 6) % 7;
    const cells: Cell[] = Array.from({ length: offset }, () => null);
    for (let day = 1; day <= days; day += 1) {
      const key = `${month}-${String(day).padStart(2, "0")}`;
      cells.push({ key, label: String(day), value: values.get(key) ?? null });
    }
    return { columns: 7, header: WEEKDAYS, cells };
  }
  if (granularity === "month" && first) {
    const year = first.slice(0, 4);
    const cells = Array.from({ length: 12 }, (_, index) => {
      const key = `${year}-${String(index + 1).padStart(2, "0")}`;
      return { key, label: `${index + 1}月`, value: values.get(key) ?? null };
    });
    return { columns: 4, cells };
  }
  return { columns: 4, cells: items.map((item) => ({ key: item.key, label: item.label, value: item.return_pct ?? null })) };
}

function toneClass(value: number | null | undefined) {
  if (value === null || value === undefined) return undefined;
  const rounded = Math.round(value * 100) / 100;
  return rounded > 0 ? "is-up" : rounded < 0 ? "is-down" : undefined;
}

/** 通透低饱和热力色块：直接混入主题 --ll-up / --ll-down，浅深色主题都清爽不发闷 */
function cellStyle(value: number | null, maxAbs: number, dark: boolean): CSSProperties | undefined {
  if (value === null) return undefined;
  const rounded = Math.round(value * 100) / 100;
  if (rounded === 0) return undefined;
  const strength = Math.min(1, Math.abs(value) / maxAbs);
  const bgPct = Math.round(dark ? 10 + strength * 22 : 7 + strength * 16);
  const borderPct = Math.round(dark ? 24 + strength * 28 : 20 + strength * 24);
  const toneVar = rounded > 0 ? "var(--ll-up)" : "var(--ll-down)";
  return {
    background: `color-mix(in srgb, ${toneVar} ${bgPct}%, transparent)`,
    borderColor: `color-mix(in srgb, ${toneVar} ${borderPct}%, transparent)`
  };
}

type PnlCalendarProps = {
  granularity: string;
  items: PortfolioReviewCalendarItem[];
  activeKey?: string | null;
  onHoverCell?: (key: string | null) => void;
};

export function PnlCalendar({ granularity, items, activeKey, onHoverCell }: PnlCalendarProps) {
  const { resolvedMode } = useLiuliTheme();
  const dark = resolvedMode === "dark";
  const { columns, header, cells } = buildCells(granularity, items);
  const filled = items
    .map((item) => item.return_pct)
    .filter((value): value is number => value !== null && value !== undefined && Number.isFinite(value));
  const maxAbs = Math.max(0.01, ...filled.map((value) => Math.abs(value)));
  const unit = granularity === "day" ? "天" : granularity === "year" ? "年" : "月";
  const stats = summarizeCalendar(items);

  return (
    <div className="pnl-calendar" aria-label="盈亏日历">
      {header ? (
        <div className="pnl-calendar-header" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
          {header.map((item) => <span key={item}>{item}</span>)}
        </div>
      ) : null}
      <div className={`pnl-calendar-grid pnl-calendar-grid--${granularity}`} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {cells.map((cell, index) => {
          if (!cell) return <div key={`blank-${index}`} className="pnl-calendar-cell is-blank" />;
          const hasData = cell.value !== null;
          const isActive = hasData && activeKey === cell.key;
          const valueTone = toneClass(cell.value);
          const className = [
            "pnl-calendar-cell",
            hasData ? "is-filled" : "is-empty",
            isActive ? "is-active" : ""
          ].filter(Boolean).join(" ");
          return (
            <Tooltip
              key={cell.key}
              title={hasData ? `${cell.key} 盈亏率 ${formatSignedPct(cell.value)}` : `${cell.key} 无记录`}
            >
              <div
                className={className}
                style={cellStyle(cell.value, maxAbs, dark)}
                onMouseEnter={hasData && onHoverCell ? () => onHoverCell(cell.key) : undefined}
                onMouseLeave={hasData && onHoverCell ? () => onHoverCell(null) : undefined}
              >
                <span className="pnl-calendar-cell-label">{cell.label}</span>
                {hasData ? (
                  <span className={`pnl-calendar-cell-value${valueTone ? ` ${valueTone}` : ""}`}>
                    {formatSignedPct(cell.value)}
                  </span>
                ) : null}
              </div>
            </Tooltip>
          );
        })}
      </div>
      <div className="pnl-calendar-footer tabular-num">
        <span>盈利 <b className="is-up">{stats.up}</b> {unit}</span>
        <span>亏损 <b className="is-down">{stats.down}</b> {unit}</span>
        {stats.flat > 0 ? <span>持平 <b>{stats.flat}</b> {unit}</span> : null}
        {stats.winRatePct !== null ? <span>胜率 <b>{stats.winRatePct.toFixed(1)}%</b></span> : null}
        {stats.best !== null ? <span>最好 <b className={toneClass(stats.best)}>{formatSignedPct(stats.best)}</b></span> : null}
        {stats.worst !== null ? <span>最差 <b className={toneClass(stats.worst)}>{formatSignedPct(stats.worst)}</b></span> : null}
      </div>
    </div>
  );
}
