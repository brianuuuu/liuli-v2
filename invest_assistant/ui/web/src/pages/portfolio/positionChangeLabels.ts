import type { AdjustAdviceCandidate, AdjustAdviceItem, PositionChangeReasonType } from "../../types/api";

export const reasonTypeOptions: { value: PositionChangeReasonType; label: string }[] = [
  { value: "ai_advice", label: "AI建议" },
  { value: "personal", label: "个人判断" },
  { value: "fund_allocation", label: "资金调配" },
  { value: "corporate_action", label: "公司行为" },
  { value: "other", label: "其他" }
];

export const reasonTypeLabels: Record<string, string> = {
  ...Object.fromEntries(reasonTypeOptions.map((item) => [item.value, item.label])),
  unlabeled: "未标注"
};

export const tradeDirectionLabels = { add: "增持", reduce: "减持" };
export const adviceActionLabels: Record<string, string> = { ...tradeDirectionLabels, hold: "维持", wait: "等待" };
export const marketDirectionLabels: Record<string, string> = { add: "净增持", reduce: "净减持", hold: "维持" };
export const adviceExecutionLabels: Record<string, string> = { executed: "已采纳", partial: "部分采纳", not_executed: "未关联" };
export const riskLevelLabels: Record<string, string> = { none: "无警示", watch: "观察", warning: "警示", severe: "严重" };

export function adviceTriggerLabel(item: AdjustAdviceItem, price = "") {
  if (item.trigger_status === "n_a" || item.action === "hold" || item.action === "wait") return "不适用";
  if (item.trigger_status === "touched") return `已触及${price}`;
  if (item.trigger_status === "not_touched") return `未触及${price}`;
  return "待核验";
}

/** 关联建议下拉的一项：已被别的调仓关联时写出那笔调仓，否则给价格区间 */
export function adviceCandidateLabel(item: AdjustAdviceCandidate, linked = Boolean(item.linked_change)) {
  const head = `${item.researcher_name || item.researcher_code || "未标注研究员"} · ${item.target_trade_date} ${adviceActionLabels[item.action] || item.action}${item.quantity ? ` ${item.quantity}股` : ""}`;
  if (linked && item.linked_change) {
    const delta = item.linked_change.quantity_delta;
    return `${head} · 已关联 ${item.linked_change.change_date.slice(5)} ${delta > 0 ? "+" : "−"}${Math.abs(delta)}股`;
  }
  return item.price_low !== null && item.price_low !== undefined ? `${head} · ${item.price_low}—${item.price_high}` : head;
}
