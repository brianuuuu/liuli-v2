/** 归档 = 软删除，等同回收站，不进任何默认列表。 */
export const ARCHIVED_STATUS = "archived";

/** 按研究优先级排列：重点跟踪 > 候选 > 观察；归档置于末尾。 */
export const poolStatusOptions = [
  { value: "focused", label: "重点跟踪" },
  { value: "candidate", label: "候选" },
  { value: "watching", label: "观察" },
  { value: ARCHIVED_STATUS, label: "归档" }
];

export function formatTime(value?: string | null) {
  if (!value) return "-";
  return value.replace("T", " ").slice(0, 19);
}

export function StatusTag({ status }: { status?: string | null }) {
  const tone =
    status === "focused"
      ? "focused"
      : status === "watching"
        ? "watching"
        : status === ARCHIVED_STATUS
          ? "archived"
          : "candidate";
  const label = poolStatusOptions.find((item) => item.value === status)?.label || status || "未知";
  return (
    <span className={`stock-status-dot is-${tone}`}>
      <i aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
