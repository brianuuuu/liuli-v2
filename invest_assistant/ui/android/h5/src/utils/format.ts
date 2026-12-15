export function formatDateTime(value?: string | null) {
  if (!value) return "时间未知";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.replace("T", " ").slice(0, 16);
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(date);
}

export function formatDay(value?: string | null) {
  if (!value) return "较早";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.slice(0, 10);
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "long",
    day: "numeric",
    weekday: "short"
  }).format(date);
}

/** 与后端 BEIJING_TZ 对齐的 YYYY-MM-DD 日键，用于匹配按日汇总统计。 */
export function formatDayKey(value?: string | null) {
  if (!value) return "unknown";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    const match = /^\d{4}-\d{2}-\d{2}/.exec(value.trim());
    return match ? match[0] : "unknown";
  }
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(date);
}

export function formatMoney(value?: number | null) {
  const amount = value ?? 0;
  if (Math.abs(amount) >= 100_000_000) return `¥${(amount / 100_000_000).toFixed(2)}亿`;
  if (Math.abs(amount) >= 10_000) return `¥${(amount / 10_000).toFixed(1)}万`;
  return `¥${amount.toFixed(0)}`;
}

export function formatNumber(value?: number | null, digits = 0, fixed = false) {
  return (value ?? 0).toLocaleString("zh-CN", {
    minimumFractionDigits: fixed ? digits : 0,
    maximumFractionDigits: digits
  });
}

const MODULE_LABELS: Record<string, string> = {
  market_radar: "市场雷达",
  track_discovery: "赛道发现",
  stock_analysis: "个股分析",
  alert_center: "预警中心",
  portfolio: "投资组合",
  knowledge_base: "知识库"
};

export function formatModule(value?: string | null) {
  if (!value) return "";
  return MODULE_LABELS[value] ?? value;
}

/**
 * 列表摘要是从报告正文截出来的 Markdown，卡片里按纯文本显示：
 * 去掉加粗/斜体/行内代码标记、标题与引用前缀，链接和图片只留文字。
 */
export function plainMarkdownText(value?: string | null) {
  if (!value) return "";
  return value
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>)\s*/gm, "")
    .replace(/(\*\*|__|`)/g, "")
    .replace(/(^|[^\w*])\*(?!\s)([^*]+?)\*/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}
