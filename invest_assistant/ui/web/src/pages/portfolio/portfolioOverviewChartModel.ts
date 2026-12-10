import type { PortfolioOverviewAllocationRow, PortfolioValueSnapshot } from "../../types/api";

export type SnapshotRangeKey = "1m" | "3m" | "6m" | "all";

export const SNAPSHOT_RANGE_OPTIONS: { key: SnapshotRangeKey; label: string }[] = [
  { key: "1m", label: "近1月" },
  { key: "3m", label: "近3月" },
  { key: "6m", label: "近6月" },
  { key: "all", label: "全部" }
];

export const lightAllocationColors = [
  "#2563eb",
  "#0d9488",
  "#d97706",
  "#6d28d9",
  "#d14d3e",
  "#0284c7",
  "#65a30d",
  "#be4b82",
  "#64748b"
];

export const darkAllocationColors = [
  "#3b82f6",
  "#2aa89c",
  "#d99b38",
  "#8b7ce8",
  "#d6685a",
  "#4ba3c3",
  "#79ad55",
  "#c26e98",
  "#7b8794"
];

export function allocationColorsForMode(mode: "light" | "dark") {
  return mode === "dark" ? darkAllocationColors : lightAllocationColors;
}

export type AllocationSliceItem = {
  key: string;
  label: string;
  stockCode?: string | null;
  marketValue: number;
  weight: number;
  dayPct: number | null;
  isOther?: boolean;
  children?: { label: string; marketValue: number }[];
};

export type AllocationChartModel = {
  items: AllocationSliceItem[];
  total: number;
  count: number;
  top5Pct: number;
};

/**
 * 标的市值占比数据整理：按市值降序；超过 maxDirect + 1 只时把尾部（至少 2 只）合并为"其他"，
 * 避免 10+ 持仓时色板循环和细条不可读，同时不会出现"其他 (1只)"的无意义折叠。
 */
export function buildAllocationModel(
  rawItems: PortfolioOverviewAllocationRow[],
  maxDirect = 8
): AllocationChartModel {
  const sorted = rawItems
    .filter((item) => Number(item.market_value) > 0)
    .sort((a, b) => Number(b.market_value) - Number(a.market_value));
  const total = sorted.reduce((sum, item) => sum + Number(item.market_value), 0);
  const top5Sum = sorted.slice(0, 5).reduce((sum, item) => sum + Number(item.market_value), 0);
  const top5Pct = total > 0 ? (top5Sum / total) * 100 : 0;

  const toSlice = (item: PortfolioOverviewAllocationRow, idx: number): AllocationSliceItem => {
    const value = Number(item.market_value);
    return {
      key: String(item.stock_id ?? item.stock_code ?? `${item.label}-${idx}`),
      label: item.label,
      stockCode: item.stock_code,
      marketValue: value,
      weight: total > 0 ? (value / total) * 100 : 0,
      dayPct: item.day_pct ?? null
    };
  };

  if (sorted.length <= maxDirect + 1) {
    return {
      items: sorted.map(toSlice),
      total,
      count: sorted.length,
      top5Pct
    };
  }

  const head = sorted.slice(0, maxDirect).map(toSlice);
  const tail = sorted.slice(maxDirect);
  const tailValue = tail.reduce((sum, item) => sum + Number(item.market_value), 0);
  const tailWithPct = tail.filter((item) => item.day_pct !== null && item.day_pct !== undefined);
  const tailPctDenom = tailWithPct.reduce((sum, item) => sum + Number(item.market_value), 0);
  const tailDayPct =
    tailPctDenom > 0
      ? tailWithPct.reduce((sum, item) => sum + Number(item.market_value) * Number(item.day_pct), 0) / tailPctDenom
      : null;

  head.push({
    key: "__other__",
    label: `其他 (${tail.length}只)`,
    stockCode: null,
    marketValue: tailValue,
    weight: total > 0 ? (tailValue / total) * 100 : 0,
    dayPct: tailDayPct,
    isOther: true,
    children: tail.map((item) => ({ label: item.label, marketValue: Number(item.market_value) }))
  });

  return {
    items: head,
    total,
    count: sorted.length,
    top5Pct
  };
}

/** 仅"全部"按需拉取全量快照，近1/3/6月共用 180 天请求并在前端切片 */
export function snapshotRequestDays(range: SnapshotRangeKey): number {
  return range === "all" ? 3650 : 180;
}

function parseIsoDayMs(dateStr: string): number {
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return Number.NaN;
  return Date.UTC(y, m - 1, d);
}

export function filterSnapshotsByRange(
  rows: PortfolioValueSnapshot[],
  range: SnapshotRangeKey
): PortfolioValueSnapshot[] {
  if (range === "all" || rows.length <= 2) return rows;
  const lastMs = parseIsoDayMs(rows[rows.length - 1].snapshot_date);
  if (Number.isNaN(lastMs)) return rows;
  const windowDays = range === "1m" ? 30 : range === "3m" ? 90 : 180;
  const cutoffMs = lastMs - windowDays * 86_400_000;
  const filtered = rows.filter((item) => parseIsoDayMs(item.snapshot_date) >= cutoffMs);
  if (filtered.length >= 2) return filtered;
  return rows.slice(-Math.min(2, rows.length));
}

/** 同年快照横轴只显示 MM-DD；跨年时紧凑显示 YY-MM-DD，避免依赖 ECharts 刻度索引 */
export function formatSnapshotAxisDate(
  dateStr: string,
  rows: PortfolioValueSnapshot[]
): string {
  if (!dateStr || dateStr.length < 10) return dateStr || "";
  if (rows.length <= 1) return dateStr.slice(5);
  const firstYear = rows[0].snapshot_date.slice(0, 4);
  const lastYear = rows[rows.length - 1].snapshot_date.slice(0, 4);
  return firstYear === lastYear ? dateStr.slice(5) : dateStr.slice(2);
}

export function formatMoney(value?: number | null): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "-";
  return value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatMoneyInt(value?: number | null): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "-";
  return Math.round(value).toLocaleString("zh-CN");
}

export function formatCompactWan(value?: number | null, digits = 2): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "-";
  if (Math.abs(value) < 1000) return `¥${formatMoneyInt(value)}`;
  return `${(value / 10000).toFixed(digits)}万`;
}

export function formatWanAxisLabel(value: number): string {
  if (Math.abs(value) < 10000 && value !== 0) {
    return `${Math.round(value).toLocaleString("zh-CN")}`;
  }
  const wan = value / 10000;
  return `${Math.abs(wan - Math.round(wan)) < 1e-6 ? wan.toFixed(0) : wan.toFixed(1)}万`;
}

export function formatSignedPercent(value?: number | null): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "-";
  return `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
}

export function formatSignedMoney(value?: number | null): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "-";
  const roundedCents = Math.round(Math.abs(value) * 100);
  if (roundedCents === 0) return "0.00";
  return `${value > 0 ? "+" : "−"}${formatMoney(roundedCents / 100)}`;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
