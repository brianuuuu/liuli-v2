import { CheckCircleFilled, ClockCircleOutlined, CloseCircleFilled, LoadingOutlined, PlayCircleOutlined } from "@ant-design/icons";
import { Button } from "antd";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import type {
  WorkbenchAiJob,
  WorkbenchFailedJob,
  WorkbenchOperations,
  WorkbenchQueueItem,
  WorkbenchRunLog,
  WorkbenchRunRequest,
  WorkbenchUpcomingJob
} from "../../../api/console";
import { STOCK_EVENT_REVIEW_JOB_NAME, TRACK_EVENT_REVIEW_JOB_NAME } from "../../../api/jobs";
import { clockTime, elapsedDuration, formatDuration, shortTime } from "./todoFormat";

// 任务中心的 display_name 偏内部叫法，工作台按"它替我做什么"命名
const aiJobLabels: Record<string, string> = {
  [TRACK_EVENT_REVIEW_JOB_NAME]: "AI 审核赛道材料",
  [STOCK_EVENT_REVIEW_JOB_NAME]: "AI 审核标的材料",
  "market_radar.extract_daily_hotwords_deepseek": "AI 筛选热词"
};

export type OpsTabKey = "recent" | "queue" | "ai" | "failed";
type RunFilter = "all" | "failed" | "manual";
type RecentRunItem = WorkbenchRunLog & { job_name: string; display_name: string; exists?: boolean };

type OpsRailProps = {
  data: WorkbenchOperations;
  activeTab: OpsTabKey;
  onTabChange: (tab: OpsTabKey) => void;
  runningKey: string | null;
  onRun: (jobName: string) => void;
};

export function OpsRail({ data, activeTab, onTabChange, runningKey, onRun }: OpsRailProps) {
  const navigate = useNavigate();
  const [now, setNow] = useState(() => Date.now());
  const hasActiveQueue = data.active_queue.length > 0;
  const activeJobNames = useMemo(() => new Set(data.active_queue.map((item) => item.job_name)), [data.active_queue]);
  const aiPendingTotal = useMemo(() => data.ai_jobs.reduce((sum, job) => sum + job.pending, 0), [data.ai_jobs]);

  useEffect(() => {
    if (!hasActiveQueue) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasActiveQueue]);

  const tabs: { key: OpsTabKey; label: string; count: number; tone?: "warning" | "danger" | "running" }[] = [
    { key: "recent", label: "最近执行", count: data.recent_runs.length },
    {
      key: "queue",
      label: "任务队列",
      count: data.active_queue.length,
      tone: data.active_queue.length ? "running" : undefined
    },
    {
      key: "ai",
      label: "AI 任务",
      count: aiPendingTotal,
      tone: aiPendingTotal ? "warning" : undefined
    },
    {
      key: "failed",
      label: "异常",
      count: data.failed_jobs.length,
      tone: data.failed_jobs.length ? "danger" : undefined
    }
  ];

  return (
    <aside className="todo-rail">
      <nav className="todo-tabs todo-rail-tabs" role="tablist" aria-label="任务运行视图">
        {tabs.map((item) => {
          const countClass = item.count
            ? item.tone
              ? `todo-tab-count ${item.tone}`
              : "todo-tab-count"
            : "todo-tab-count zero";
          return (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={item.key === activeTab}
              className={item.key === activeTab ? "todo-tab active" : "todo-tab"}
              onClick={() => onTabChange(item.key)}
            >
              <span>{item.label}</span>
              <span className={countClass}>{item.count}</span>
            </button>
          );
        })}
        <button
          type="button"
          className="todo-rail-link todo-tabs-hint"
          onClick={() => navigate("/console", { state: { tab: "jobs" } })}
        >
          任务中心
        </button>
      </nav>
      <div className="todo-rail-body-pane">
        {activeTab === "recent" ? (
          <RecentRunsPanel runs={data.recent_runs} activeJobNames={activeJobNames} runningKey={runningKey} onRun={onRun} />
        ) : activeTab === "queue" ? (
          <QueuePanel queue={data.active_queue} upcoming={data.upcoming_jobs} now={now} />
        ) : activeTab === "ai" ? (
          <AiJobsPanel jobs={data.ai_jobs} now={now} runningKey={runningKey} onRun={onRun} />
        ) : (
          <FailedJobsPanel jobs={data.failed_jobs} now={now} runningKey={runningKey} onRun={onRun} />
        )}
      </div>
    </aside>
  );
}

function RunStatusIcon({ status }: { status: string }) {
  if (status === "success") return <CheckCircleFilled className="todo-status-icon success" />;
  if (status === "running" || status === "pending") return <LoadingOutlined className="todo-status-icon running" />;
  return <CloseCircleFilled className="todo-status-icon danger" />;
}

function triggerLabel(triggerType?: string | null) {
  if (triggerType === "manual") return "手动";
  if (triggerType === "schedule") return "定时";
  return triggerType || "-";
}

function runOutcomeText(run: WorkbenchRunLog) {
  if (run.status !== "success") {
    return run.error_message || "执行失败";
  }
  const changed = run.inserted_count + run.updated_count;
  if (changed > 0) return `写入 ${changed}`;
  if (run.processed_count > 0) return `处理 ${run.processed_count}`;
  if ((run.fetched_count ?? 0) > 0) return `抓取 ${run.fetched_count}`;
  return "处理 0";
}

function activeText(request: WorkbenchRunRequest, now: number) {
  return request.status === "running"
    ? `执行中 · ${elapsedDuration(request.started_at || request.requested_at, now)}`
    : `排队中 · ${elapsedDuration(request.requested_at, now)}`;
}

function lastRunText(run: WorkbenchRunLog) {
  return [clockTime(run.finished_at), runOutcomeText(run), formatDuration(run.duration_ms)].join(" · ");
}

function hasMeaningfulJson(raw?: string | null): boolean {
  if (!raw) return false;
  const trimmed = raw.trim();
  return Boolean(trimmed && trimmed !== "{}" && trimmed !== "[]" && trimmed !== "null");
}

function formatJsonSnippet(raw?: string | null): string | null {
  if (!hasMeaningfulJson(raw)) return null;
  try {
    return JSON.stringify(JSON.parse(raw!), null, 2);
  } catch {
    return raw!;
  }
}

function AiJobsPanel({
  jobs,
  now,
  runningKey,
  onRun
}: {
  jobs: WorkbenchAiJob[];
  now: number;
  runningKey: string | null;
  onRun: (jobName: string) => void;
}) {
  return (
    <div className="todo-rail-scroll">
      {jobs.map((job) => {
        const active = job.active_request;
        const hasPending = job.pending > 0;
        return (
          <div className="todo-job-row" key={job.job_name}>
            <div className="todo-job-main">
              <div className="todo-job-title">
                <span>{aiJobLabels[job.job_name] || job.display_name}</span>
                {hasPending ? <span className="todo-count-pill warning">{job.pending}</span> : null}
              </div>
              <div className="todo-job-meta">
                {active ? (
                  <>
                    <LoadingOutlined className="todo-status-icon running" />
                    <span>{activeText(active, now)}</span>
                  </>
                ) : job.last_run ? (
                  <>
                    <RunStatusIcon status={job.last_run.status} />
                    <span>{lastRunText(job.last_run)}</span>
                  </>
                ) : (
                  <span>尚未运行</span>
                )}
              </div>
              {job.next_run_at ? <div className="todo-job-next">下次定时 {shortTime(job.next_run_at)}</div> : null}
            </div>
            <Button
              size="small"
              type={hasPending && !active ? "primary" : "default"}
              icon={<PlayCircleOutlined />}
              loading={runningKey === job.job_name}
              disabled={!job.exists || Boolean(active)}
              onClick={() => onRun(job.job_name)}
            >
              {job.exists ? "执行" : "未接入"}
            </Button>
          </div>
        );
      })}
    </div>
  );
}

function QueuePanel({
  queue,
  upcoming,
  now
}: {
  queue: WorkbenchQueueItem[];
  upcoming: WorkbenchUpcomingJob[];
  now: number;
}) {
  const runningCount = queue.filter((item) => item.status === "running").length;
  const queuedCount = queue.filter((item) => item.status === "pending").length;

  return (
    <>
      <div className="todo-rail-subbar">
        <div className="todo-rail-header-extra">
          {queue.length > 0 ? (
            <>
              {runningCount > 0 ? <span className="todo-count-pill running">{runningCount} 执行中</span> : null}
              {queuedCount > 0 ? <span className="todo-count-pill warning">{queuedCount} 排队中</span> : null}
            </>
          ) : (
            <span className="todo-queue-subbar-idle">
              <CheckCircleFilled className="todo-status-icon success" />
              队列空闲
            </span>
          )}
        </div>
        <span className="todo-rail-subbar-meta">
          {upcoming.length ? `计划任务 ${upcoming.length} 项` : ""}
        </span>
      </div>
      <div className="todo-rail-scroll">
        {queue.length > 0 ? (
          <div className="todo-queue-section">
            <div className="todo-queue-section-title">当前队列</div>
            {queue.map((item) => (
              <div className={`todo-queue-row ${item.status}`} key={item.id}>
                {item.status === "running" ? (
                  <LoadingOutlined className="todo-status-icon running" />
                ) : (
                  <span className="todo-queue-rank">#{item.queue_position ?? "-"}</span>
                )}
                <span className="todo-queue-name" title={item.job_name}>
                  {item.display_name}
                </span>
                <span className="todo-queue-time">
                  {item.status === "running"
                    ? `已跑 ${elapsedDuration(item.started_at || item.requested_at, now)}`
                    : `已等 ${elapsedDuration(item.requested_at, now)}`}
                </span>
              </div>
            ))}
          </div>
        ) : null}

        {upcoming.length > 0 ? (
          <div className="todo-queue-section">
            <div className="todo-queue-section-title">即将定时执行</div>
            {upcoming.map((job) => (
              <div className="todo-upcoming-row" key={job.job_name}>
                <ClockCircleOutlined className="todo-status-icon muted" />
                <span className="todo-upcoming-name">{job.display_name}</span>
                <span className="todo-upcoming-time">{shortTime(job.next_run_at)}</span>
              </div>
            ))}
          </div>
        ) : queue.length === 0 ? (
          <div className="todo-pane-empty">
            <CheckCircleFilled />
            <span>队列空闲，暂无待执行计划</span>
          </div>
        ) : null}
      </div>
    </>
  );
}

function FailedJobsPanel({
  jobs,
  now,
  runningKey,
  onRun
}: {
  jobs: WorkbenchFailedJob[];
  now: number;
  runningKey: string | null;
  onRun: (jobName: string) => void;
}) {
  const navigate = useNavigate();

  if (!jobs.length) {
    return (
      <div className="todo-pane-empty">
        <CheckCircleFilled />
        <span>全部任务运行正常</span>
      </div>
    );
  }

  return (
    <div className="todo-rail-scroll">
      {jobs.map((job) => (
        <div className="todo-failed-row" key={job.job_name}>
          <div className="todo-failed-head">
            <CloseCircleFilled className="todo-status-icon danger" />
            <span className="todo-failed-name">{job.display_name}</span>
            <span className="todo-failed-time">{shortTime(job.last_run_at)}</span>
          </div>
          {job.error_message ? <div className="todo-failed-error">{job.error_message}</div> : null}
          <div className="todo-failed-actions">
            <Button
              size="small"
              type="link"
              loading={runningKey === job.job_name}
              disabled={!job.exists || Boolean(job.active_request)}
              onClick={() => onRun(job.job_name)}
            >
              {job.active_request ? activeText(job.active_request, now) : "重跑"}
            </Button>
            <Button size="small" type="link" onClick={() => navigate("/console", { state: { tab: "jobs" } })}>
              查看日志
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}

function RecentRunsPanel({
  runs,
  activeJobNames,
  runningKey,
  onRun
}: {
  runs: RecentRunItem[];
  activeJobNames: Set<string>;
  runningKey: string | null;
  onRun: (jobName: string) => void;
}) {
  const navigate = useNavigate();
  const [filter, setFilter] = useState<RunFilter>("all");
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const failedCount = useMemo(() => runs.filter((run) => run.status !== "success").length, [runs]);
  const filteredRuns = useMemo(() => {
    if (filter === "failed") return runs.filter((run) => run.status !== "success");
    if (filter === "manual") return runs.filter((run) => run.trigger_type === "manual");
    return runs;
  }, [filter, runs]);

  const filterOptions: { key: RunFilter; label: string }[] = [
    { key: "all", label: "全部" },
    { key: "failed", label: failedCount ? `失败 ${failedCount}` : "失败" },
    { key: "manual", label: "手动" }
  ];

  return (
    <>
      <div className="todo-rail-subbar">
        <div className="todo-run-filters" role="tablist" aria-label="执行记录筛选">
          {filterOptions.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={filter === item.key}
              className={filter === item.key ? "todo-run-filter active" : "todo-run-filter"}
              onClick={() => setFilter(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <span className="todo-rail-subbar-meta">共 {filteredRuns.length} 条</span>
      </div>
      <div className="todo-rail-scroll">
        {filteredRuns.length ? (
          filteredRuns.map((run) => {
            const expanded = expandedId === run.id;
            const isFailed = run.status !== "success";
            const paramsText = expanded ? formatJsonSnippet(run.params_json) : null;
            const resultText = expanded ? formatJsonSnippet(run.result_json) : null;
            return (
              <div className={expanded ? "todo-run-item expanded" : "todo-run-item"} key={run.id}>
                <button
                  type="button"
                  className="todo-run-row"
                  aria-expanded={expanded}
                  onClick={() => setExpandedId(expanded ? null : run.id)}
                >
                  <div className="todo-run-row-top">
                    <RunStatusIcon status={run.status} />
                    <span className="todo-run-name" title={run.display_name}>
                      {run.display_name}
                    </span>
                    <span className="todo-run-duration">{formatDuration(run.duration_ms)}</span>
                  </div>
                  <div className="todo-run-row-sub">
                    <span className="todo-run-meta-left">
                      <span className="todo-run-time">{shortTime(run.finished_at)}</span>
                      <span className={`todo-run-trigger ${run.trigger_type === "manual" ? "manual" : "schedule"}`}>
                        {triggerLabel(run.trigger_type)}
                      </span>
                    </span>
                    <span className={isFailed ? "todo-run-outcome danger" : "todo-run-outcome"} title={run.error_message || undefined}>
                      {runOutcomeText(run)}
                    </span>
                  </div>
                </button>
                {expanded ? (
                  <div className="todo-run-detail">
                    <div className="todo-run-detail-grid">
                      <span>开始</span>
                      <strong>{shortTime(run.started_at)}</strong>
                      <span>结束</span>
                      <strong>{shortTime(run.finished_at)}</strong>
                      <span>统计</span>
                      <strong>
                        抓取 {run.fetched_count ?? 0} · 处理 {run.processed_count} · 新增 {run.inserted_count} · 更新 {run.updated_count}
                      </strong>
                    </div>
                    {run.error_message ? <div className="todo-run-detail-error">{run.error_message}</div> : null}
                    {paramsText ? (
                      <div className="todo-run-detail-json">
                        <span>参数</span>
                        <pre>{paramsText}</pre>
                      </div>
                    ) : null}
                    {resultText ? (
                      <div className="todo-run-detail-json">
                        <span>结果</span>
                        <pre>{resultText}</pre>
                      </div>
                    ) : null}
                    {isFailed ? (
                      <div className="todo-run-detail-actions">
                        {run.exists !== false ? (
                          <Button
                            size="small"
                            type="link"
                            loading={runningKey === run.job_name}
                            disabled={activeJobNames.has(run.job_name)}
                            onClick={() => onRun(run.job_name)}
                          >
                            {activeJobNames.has(run.job_name) ? "进行中" : "重跑"}
                          </Button>
                        ) : null}
                        <Button size="small" type="link" onClick={() => navigate("/console", { state: { tab: "jobs" } })}>
                          控制台日志
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })
        ) : (
          <div className="todo-rail-empty">{filter === "all" ? "暂无执行记录" : "当前筛选下暂无记录"}</div>
        )}
      </div>
    </>
  );
}
