import type { ReactNode } from "react";

type StructuredJson =
  | { kind: "empty"; raw: string }
  | { kind: "block"; formatted: string };

const STATUS_KEY_PATTERN = /(^|_)(status|state|result)$/i;
const ISO_DATETIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;
const MONO_VALUE_PATTERN = /^[a-zA-Z][a-zA-Z0-9._:/-]{2,}$/;

const OK_STATUSES = new Set(["success", "ok", "done", "active", "enabled", "normal", "resolved"]);
const DANGER_STATUSES = new Set(["failed", "error", "danger", "critical", "disabled"]);
const WARN_STATUSES = new Set(["running", "queued", "pending", "warn", "warning", "partial"]);

function parseStructuredJson(value: unknown): StructuredJson | null {
  let target: unknown = null;
  if (typeof value === "object" && value !== null) {
    target = value;
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (typeof parsed === "object" && parsed !== null) {
          target = parsed;
        }
      } catch {
        return null;
      }
    }
  }
  if (!target || typeof target !== "object") return null;
  if (Array.isArray(target)) {
    return target.length === 0
      ? { kind: "empty", raw: "[]" }
      : { kind: "block", formatted: JSON.stringify(target, null, 2) };
  }
  return Object.keys(target as Record<string, unknown>).length === 0
    ? { kind: "empty", raw: "{}" }
    : { kind: "block", formatted: JSON.stringify(target, null, 2) };
}

function statusTone(key: string, text: string): "ok" | "danger" | "warn" | null {
  if (!STATUS_KEY_PATTERN.test(key)) return null;
  const normalized = text.trim().toLowerCase();
  if (OK_STATUSES.has(normalized)) return "ok";
  if (DANGER_STATUSES.has(normalized)) return "danger";
  if (WARN_STATUSES.has(normalized)) return "warn";
  return null;
}

function renderDetailValue(key: string, value: unknown): ReactNode {
  if (value === null || value === undefined || value === "") {
    return <span className="detail-value is-empty">-</span>;
  }
  if (typeof value === "boolean") {
    return <span className="detail-value">{value ? "是" : "否"}</span>;
  }

  const structured = parseStructuredJson(value);
  if (structured) {
    if (structured.kind === "empty") {
      return <span className="detail-value is-mono is-empty">{structured.raw}</span>;
    }
    return <pre className="detail-json">{structured.formatted}</pre>;
  }

  const raw = String(value);
  const text = ISO_DATETIME_PATTERN.test(raw) ? raw.replace("T", " ").slice(0, 19) : raw;
  const tone = statusTone(key, text);
  if (tone) {
    return (
      <span className={`detail-value is-status-${tone}`}>
        <i className="detail-status-dot" aria-hidden="true" />
        {text}
      </span>
    );
  }

  const isMono = typeof value === "string" && !ISO_DATETIME_PATTERN.test(raw) && MONO_VALUE_PATTERN.test(text);
  return <span className={isMono ? "detail-value is-mono" : "detail-value"}>{text}</span>;
}

export function DetailRows({ record }: { record: Record<string, unknown> }) {
  return (
    <div className="detail-list">
      {Object.entries(record).map(([key, value]) => (
        <div className="detail-row" key={key}>
          <span className="detail-key">{key}</span>
          {renderDetailValue(key, value)}
        </div>
      ))}
    </div>
  );
}
