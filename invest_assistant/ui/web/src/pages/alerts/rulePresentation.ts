const RULE_TYPE_LABELS: Record<string, string> = {
  heat: "热度异动",
  job_failure: "任务失败"
};

const TARGET_TYPE_LABELS: Record<string, string> = {
  job: "任务",
  stock: "标的",
  track: "赛道",
  hotword: "热词"
};

function parseRuleCondition(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

export function formatRuleType(ruleType: unknown): string {
  const key = String(ruleType || "");
  return RULE_TYPE_LABELS[key] || key || "—";
}

export function formatRuleScope(record: Record<string, unknown>): string {
  const ruleType = String(record.rule_type || "");
  const condition = parseRuleCondition(record.condition_json);
  if (ruleType === "job_failure") {
    const jobName = String(condition.job_name || "").trim();
    return jobName ? `任务 · ${jobName}` : "全部任务";
  }
  const targetType = String(record.target_type || "");
  const targetLabel = TARGET_TYPE_LABELS[targetType] || targetType;
  const targetId = record.target_id;
  if (!targetLabel) return "—";
  return targetId !== null && targetId !== undefined && targetId !== ""
    ? `${targetLabel} #${targetId}`
    : `全部${targetLabel}`;
}

export function formatRuleConditionSummary(record: Record<string, unknown>): string {
  const ruleType = String(record.rule_type || "");
  const condition = parseRuleCondition(record.condition_json);
  if (ruleType === "job_failure") {
    const parts = ["执行失败即告警"];
    const minLogId = Number(condition.min_log_id || 0);
    if (minLogId > 0) parts.push(`日志 #>${minLogId}`);
    return parts.join(" · ");
  }
  if (ruleType === "heat") {
    const parts: string[] = [];
    const window = String(condition.window || "24h");
    parts.push(`${window} 窗口`);
    if (condition.min_heat !== undefined && condition.min_heat !== null && condition.min_heat !== "") {
      parts.push(`热度 ≥ ${condition.min_heat}`);
    }
    if (condition.min_trigger_count !== undefined && condition.min_trigger_count !== null && condition.min_trigger_count !== "") {
      parts.push(`命中 ≥ ${condition.min_trigger_count}`);
    }
    if (condition.min_rank_change !== undefined && condition.min_rank_change !== null && condition.min_rank_change !== "") {
      parts.push(`排名上升 ≥ ${condition.min_rank_change}`);
    }
    return parts.join(" · ");
  }
  const raw = String(record.condition_json || "").trim();
  return raw && raw !== "{}" ? raw : "—";
}

export function ruleEventLevelValue(record: Record<string, unknown>): string {
  const condition = parseRuleCondition(record.condition_json);
  return String(condition.event_level || "warning");
}
