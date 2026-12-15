import { ReloadOutlined } from "@ant-design/icons";
import { Alert, Button, Select, Space, Spin, Tooltip } from "antd";
import { useCallback, useMemo, useState } from "react";
import { getReportContent, listReports } from "../../api/reports";
import { EmptyAction } from "../../components/common/EmptyAction";
import { MarkdownViewer } from "../../components/common/MarkdownViewer";
import { WorkbenchCard } from "../../components/common/WorkbenchCard";
import { useAsyncData } from "../../hooks/useAsyncData";
import type { Report } from "../../types/api";
import { PortfolioScopeBar, type PortfolioScopeBarProps } from "./PortfolioScopeBar";
import { groupWeeklyReports } from "./weeklyReviewModel";
import "./WeeklyReview.css";

async function loadWeeklyReports() {
  const reports: Report[] = [];
  while (true) {
    const page = await listReports({ report_kind: "portfolio", q: "周复盘", limit: 100, offset: reports.length });
    reports.push(...page.items);
    if (!page.has_more) return reports;
    if (!page.items.length) throw new Error("周报列表分页异常");
  }
}

function WeeklyReportBody({ reportId }: { reportId: number }) {
  const content = useAsyncData(useCallback(() => getReportContent(reportId), [reportId]), "");
  if (content.loading) return <Spin className="weekly-review-loading" />;
  if (content.error) {
    return <Alert type="error" showIcon title="周报正文加载失败" action={<Button size="small" onClick={content.refresh}>重试</Button>} />;
  }
  if (!content.data.trim()) return <EmptyAction description="周报正文为空" />;
  return <MarkdownViewer content={content.data} />;
}

export function WeeklyReview(scope: PortfolioScopeBarProps) {
  const reports = useAsyncData(loadWeeklyReports, []);
  const [period, setPeriod] = useState<string>();
  const [versionId, setVersionId] = useState<number>();
  const weeks = useMemo(
    () => groupWeeklyReports(reports.data, scope.value, scope.options),
    [reports.data, scope.value, scope.options]
  );
  const week = weeks.find((item) => item.period === period) ?? weeks[0];
  const version = week?.versions.find((item) => item.id === versionId) ?? week?.versions[0];

  function selectWeek(nextPeriod?: string) {
    setPeriod(nextPeriod);
    setVersionId(undefined);
  }

  function renderReport() {
    if (reports.loading) return <Spin className="weekly-review-loading" />;
    if (reports.error) {
      return <Alert type="error" showIcon title="周报列表加载失败" action={<Button size="small" onClick={reports.refresh}>重试</Button>} />;
    }
    if (!version) return <EmptyAction description={scope.value === null ? "暂无汇总周报" : "该组合暂无单独周报"} />;
    return <WeeklyReportBody key={version.id} reportId={version.id} />;
  }

  return (
    <div className="portfolio-dashboard weekly-review">
      <PortfolioScopeBar
        {...scope}
        onChange={(value) => {
          if (value !== scope.value) selectWeek();
          scope.onChange(value);
        }}
        extra={(
          <Space wrap>
            {week && !reports.error ? (
              <>
                <Select
                  size="small"
                  aria-label="复盘周次"
                  value={week.period}
                  onChange={selectWeek}
                  options={weeks.map(({ period }) => ({ value: period, label: period }))}
                  style={{ width: 222 }}
                />
                <Select
                  size="small"
                  aria-label="报告版本"
                  value={version.id}
                  onChange={setVersionId}
                  options={week.versions.map(({ id, kind, publishedAt }) => ({
                    value: id,
                    label: [kind, publishedAt.replace("T", " ").slice(0, 16), `#${id}`].filter(Boolean).join(" · ")
                  }))}
                  style={{ width: 272 }}
                />
              </>
            ) : null}
            <Tooltip title="刷新周报">
              <Button
                size="small"
                type="text"
                aria-label="刷新周报"
                icon={<ReloadOutlined />}
                loading={reports.loading}
                onClick={() => {
                  setVersionId(undefined);
                  void reports.refresh();
                }}
              />
            </Tooltip>
          </Space>
        )}
      />
      <WorkbenchCard>{renderReport()}</WorkbenchCard>
    </div>
  );
}
