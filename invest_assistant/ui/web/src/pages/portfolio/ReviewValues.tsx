import { CheckOutlined, ClockCircleOutlined, CloseOutlined, MinusOutlined } from "@ant-design/icons";
import { formatSignedPct } from "./performanceReviewModel";
import { pnlColor } from "./portfolioFormat";
import { adviceExecutionLabels } from "./positionChangeLabels";
import { statusLabels } from "./tradeReviewModel";

export function ReviewStatus({ value }: { value: string }) {
  const Icon = ["correct", "hit", "executed"].includes(value) ? CheckOutlined
    : ["wrong", "miss"].includes(value) ? CloseOutlined : value === "pending" ? ClockCircleOutlined : MinusOutlined;
  return <span className={`review-status is-${value}`}><Icon />{statusLabels[value] || adviceExecutionLabels[value] || value}</span>;
}

export function reviewPercent(value?: number | null) {
  if (value == null) return <span className="review-missing">—</span>;
  return <span style={{ color: pnlColor(Math.round(value * 10000)) }}>{formatSignedPct(value * 100)}</span>;
}

export function reviewAmount(value?: number | null, signed = false, compact = false) {
  if (value == null) return <span className="review-missing">—</span>;
  const amount = Math.round(Math.abs(value));
  const sign = signed && amount ? (value > 0 ? "+" : "−") : "";
  const text = compact && Math.abs(value) >= 10000 ? `${(Math.abs(value) / 10000).toFixed(2)} 万` : amount.toLocaleString("zh-CN");
  return <span style={{ color: signed && amount ? pnlColor(value) : undefined }}>{sign}{text}</span>;
}

export function reviewExcessPoints(value?: number | null) {
  if (value == null) return <span className="review-missing">—</span>;
  const rounded = Math.round(value * 10000) / 100;
  const text = rounded === 0 ? "0.00" : `${rounded > 0 ? "+" : "−"}${Math.abs(rounded).toFixed(2)}`;
  return <span>{text} 个百分点</span>;
}
