import type { Report } from "../../types/api";
import type { PortfolioScopeBarProps } from "./PortfolioScopeBar";

// 周报可在下周补发或修订，归属周以标题中的复盘区间为准。
const weeklyTitle = /^琉璃实盘组合(?:[（(](.+)[）)])?-(\d{4}-\d{2}-\d{2})至(\d{4}-\d{2}-\d{2})-周复盘(?:[（(](阶段复盘|修订版)[）)])?$/;

type WeeklyVersion = {
  id: number;
  kind: string;
  publishedAt: string;
};

function validDate(date: string) {
  const time = Date.parse(date);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(date);
}

export function groupWeeklyReports(reports: Report[], portfolioId: number | null, options: PortfolioScopeBarProps["options"]) {
  const groups = new Map<string, WeeklyVersion[]>();
  for (const report of reports) {
    if (report.status !== "published" || !/^(md|markdown)$/i.test(report.file_format ?? "")) continue;
    const match = weeklyTitle.exec(report.title.trim());
    if (!match) continue;
    const [, account, start, end, kind = "正式版"] = match;
    if (!validDate(start) || !validDate(end) || start > end) continue;

    // 未绑定 ID 的单账户周报仅在名称唯一时归属到该组合。
    if (report.target_type === "portfolio" && report.target_id != null) {
      if (report.target_id !== portfolioId) continue;
    } else if (account) {
      const matches = options.filter((item) => item.label === account);
      if (matches.length !== 1 || matches[0].value !== portfolioId) continue;
    } else if (portfolioId !== null) {
      continue;
    }

    const period = `${start} 至 ${end}`;
    const versions = groups.get(period) ?? [];
    versions.push({ id: report.id, kind, publishedAt: report.publish_time || report.created_at || "" });
    groups.set(period, versions);
  }

  return Array.from(groups, ([period, versions]) => ({
    period,
    versions: versions.sort((a, b) =>
      Number(a.kind === "阶段复盘") - Number(b.kind === "阶段复盘") ||
      (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0) ||
      b.id - a.id
    )
  })).sort((a, b) => b.period.localeCompare(a.period));
}
