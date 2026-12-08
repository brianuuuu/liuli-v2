import { CheckCircleFilled, ClockCircleOutlined, CloseCircleFilled, LoadingOutlined, PlayCircleOutlined } from "@ant-design/icons";
import { Button } from "antd";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import type {
  WorkbenchAiJob,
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

type RunFilter = "all" | "failed" | "manual";
type RecentRunItem = WorkbenchRunLog & { job_name: string; display_name: string; exists?: boolean };

type OpsRailProps = {
  data: WorkbenchOperations;
  runningKey: string | null;
  onRun: (jobName: string) => void;
};

export function OpsRail({ data, runningKey, onRun }: OpsRailProps) {
  const [now, setNow] = useState(() => Date.now());
  const hasActiveQueue = data.active_queue.length > 0;
  const activeJobNames = useMemo(() => new Set(data.active_queue.map((item) => item.job_name)), [data.active_queue]);

  useEffect(() => {
    if (!hasActiveQueue) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasActiveQueue]);

  return (
    <aside className="todo-rail">
      <RailCard title="AI 任务">
        {data.ai_jobs.map((job) => (
          <AiJobRow key={job.job_name} job={job} now={now} submitting={runningKey === job.job_name} onRun={onRun} />
        ))}
      </RailCard>
      <QueueCard queue={data.active_queue} upcoming={data.upcoming_jobs} now={now} />
      <FailedJobs data={data} now={now} runningKey={runningKey} onRun={onRun} />
      <RecentRunsCard runs={data.recent_runs} activeJobNames={activeJobNames} runningKey={runningKey} onRun={onRun} />
    </aside>
  );
}

function RailCard({ title, extra, children }: { title: string; extra?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="todo-rail-card">
      <header>
        <span>{title}</span>
        {extra}
      </header>
      <div className="todo-rail-body">{children}</div>
    </section>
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

function AiJobRow({
  job,
  now,
  submitting,
  onRun
}: {
  job: WorkbenchAiJob;
  now: number;
  submitting: boolean;
  onRun: (jobName: string) => void;
}) {
  const active = job.active_request;
  const hasPending = job.pending > 0;
  return (
    <div className="todo-job-row">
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
          {job.next_run_at ? <span className="todo-job-next-inline">· 下次 {clockTime(job.next_run_at)}</span> : null}
        </div>
      </div>
      <Button
        size="small"
        type={hasPending && !active ? "primary" : "default"}
        icon={<PlayCircleOutlined />}
        loading={submitting}
        disabled={!job.exists || Boolean(active)}
        onClick={() => onRun(job.job_name)}
      >
        {job.exists ? "执行" : "未接入"}
      </Button>
    </div>
  );
}

function QueueCard({
  queue,
  upcoming,
  now
}: {
  queue: WorkbenchQueueItem[];
  upcoming: WorkbenchUpcomingJob[];
  now: number;
}) {
  const navigate = useNavigate();
  const runningCount = queue.filter((item) => item.status === "running").length;
  const queuedCount = queue.filter((item) => item.status === "pending").length;

  const extra = (
    <div className="todo-rail-header-extra">
      {queue.length > 0 ? (
        <>
          {runningCount > 0 ? <span className="todo-count-pill running">{runningCount} 执行</span> : null}
          {queuedCount > 0 ? <span className="todo-count-pill warning">{queuedCount} 排队</span> : null}
        </>
      ) : (
        <span className="todo-count-pill neutral">空闲</span>
      )}
      <button
        type="button"
        className="todo-rail-link"
        onClick={() => navigate("/console", { state: { tab: "jobs" } })}
      >
        任务中心
      </button>
    </div>
  );

  return (
    <RailCard title="任务队列" extra={extra}>
      {queue.length > 0 ? (
        <div className="todo-queue-list">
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
      ) : upcoming.length > 0 ? (
        <div className="todo-upcoming-list">
          {upcoming.slice(0, 2).map((job) => (
            <div className="todo-upcoming-row" key={job.job_name}>
              <ClockCircleOutlined className="todo-status-icon muted" />
              <span className="todo-upcoming-name">{job.display_name}</span>
              <span className="todo-upcoming-time">{shortTime(job.next_run_at)}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="todo-queue-idle">
          <CheckCircleFilled className="todo-status-icon success" />
          <span>无排队任务</span>
        </div>
      )}
    </RailCard>
  );
}

function FailedJobs({
  data,
  now,
  runningKey,
  onRun
}: OpsRailProps & { now: number }) {
  const navigate = useNavigate();
  const jobs = data.failed_jobs;
  if (!jobs.length) return null;

  return (
    <RailCard title="异常任务" extra={<span className="todo-count-pill danger">{jobs.length}</span>}>
      <div className="todo-failed-list">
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
    </RailCard>
  );
}

function RecentRunsCard({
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
    <RailCard
      title="最近执行"
      extra={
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
      }
    >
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
                  <span className={`todo-run-trigger ${run.trigger_type === "manual" ? "manual" : "schedule"}`}>
                    {triggerLabel(run.trigger_type)}
                  </span>
                  <span className="todo-run-duration">{formatDuration(run.duration_ms)}</span>
                </div>
                <div className="todo-run-row-sub">
                  <span className="todo-run-time">{shortTime(run.finished_at)}</span>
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
    </RailCard>
  );
}
