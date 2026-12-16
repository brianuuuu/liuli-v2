export type DisclosureViewMode = "all" | "periodic";

const PERIODIC_DISCLOSURE_TYPES = new Set([
  "annual_report",
  "interim_report",
  "quarterly_report"
]);

const DISCLOSURE_TYPE_LABELS: Record<string, string> = {
  annual_report: "年报",
  interim_report: "半年报",
  quarterly_report: "季报",
  announcement: "公告"
};

const DISCLOSURE_PARSE_STATUS_LABELS: Record<string, string> = {
  pending: "待同步",
  downloaded: "已同步",
  parsed: "已解析",
  parse_failed: "解析失败"
};

const DISCLOSURE_SOURCE_LABELS: Record<string, string> = {
  cninfo: "巨潮",
  manual: "手工"
};

export function isPeriodicDisclosure(disclosureType?: string | null): boolean {
  return Boolean(disclosureType && PERIODIC_DISCLOSURE_TYPES.has(disclosureType));
}

export function disclosureTypeLabel(disclosureType?: string | null): string {
  if (!disclosureType) return "公告";
  return DISCLOSURE_TYPE_LABELS[disclosureType] ?? disclosureType;
}

export function disclosureReportPeriod(
  disclosureType?: string | null,
  reportPeriod?: string | null
): string | null {
  if (!isPeriodicDisclosure(disclosureType)) return null;
  const value = reportPeriod?.trim();
  if (!value || /^\d{6}$/.test(value)) return null;
  return value;
}

export function disclosureParseStatusLabel(status?: string | null): string {
  if (!status) return "-";
  return DISCLOSURE_PARSE_STATUS_LABELS[status] ?? status;
}

export function disclosureSourceLabel(source?: string | null): string {
  if (!source) return "-";
  return DISCLOSURE_SOURCE_LABELS[source] ?? source;
}

export function filterDisclosures<T extends { disclosure_type?: string | null }>(
  rows: readonly T[],
  mode: DisclosureViewMode = "all"
): T[] {
  return mode === "periodic" ? rows.filter((row) => isPeriodicDisclosure(row.disclosure_type)) : [...rows];
}
