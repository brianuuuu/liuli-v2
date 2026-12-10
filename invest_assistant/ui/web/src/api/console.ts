import { apiClient } from "./client";
import type { DataSourceStatus, Page } from "../types/api";

export type SystemStatus = {
  api: string;
  database: string;
  mcp: {
    status: string;
    clients: number;
    enabled_clients: number;
    tools: number;
    debug_log: string;
  };
};

export type DashboardTodoEvent = {
  id: number;
  event_level: string;
  title: string;
  message: string;
  status: string;
  event_time?: string | null;
};

export type DashboardSummary = {
  status: string;
  todo_events: DashboardTodoEvent[];
};

export type AiRequestLog = {
  id: number;
  request_id: string;
  provider: string;
  model: string;
  task_name: string;
  status: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  duration_ms: number;
  error_message?: string | null;
  created_at?: string | null;
};

export type WorkbenchRunRequest = {
  id: number;
  job_name: string;
  status: string;
  requested_at: string;
  started_at?: string | null;
  finished_at?: string | null;
};

export type WorkbenchMarketIndex = {
  code: string;
  name: string;
  price?: number | null;
  change?: number | null;
  pct_chg?: number | null;
  quote_time?: string | null;
  source?: string | null;
  status: string;
  message?: string | null;
  updated_at?: string | null;
};

export type WorkbenchPortfolioToday = {
  portfolio_count: number;
  position_count: number;
  total_value: number;
  position_market_value: number;
  cash_amount: number;
  day_pnl: number | null;
  day_pct?: number | null;
  latest_quote_time?: string | null;
};

export type WorkbenchMarketRefresh = {
  status: string;
  last_requested_at?: string | null;
  jobs: WorkbenchRunRequest[];
};

export type WorkbenchTodayReport = {
  id: number;
  title: string;
  source_module: string;
  report_type: string;
  created_at?: string | null;
  publish_time?: string | null;
};

export type TodoKind = "suggestions" | "reports" | "notes" | "alerts";

export type TodoSummary = { count: number; oldest_at?: string | null };

export type WorkbenchRunLog = {
  id: number;
  status: string;
  trigger_type: string;
  started_at?: string | null;
  finished_at?: string | null;
  duration_ms: number;
  fetched_count?: number;
  processed_count: number;
  inserted_count: number;
  updated_count: number;
  params_json?: string | null;
  result_json?: string | null;
  error_message?: string | null;
};

export type WorkbenchQueueItem = {
  id: number;
  job_name: string;
  display_name: string;
  status: string;
  queue_position?: number | null;
  requested_at: string;
  started_at?: string | null;
};

export type WorkbenchUpcomingJob = {
  job_name: string;
  display_name: string;
  next_run_at: string;
};

export type WorkbenchAiJob = {
  job_name: string;
  display_name: string;
  exists: boolean;
  pending: number;
  next_run_at?: string | null;
  last_run?: WorkbenchRunLog | null;
  active_request?: WorkbenchRunRequest | null;
};

export type WorkbenchFailedJob = {
  job_name: string;
  display_name: string;
  exists: boolean;
  last_run_at?: string | null;
  error_message?: string | null;
  active_request?: WorkbenchRunRequest | null;
};

export type WorkbenchOperations = {
  todo: Record<TodoKind, TodoSummary> & { total: number };
  ai_jobs: WorkbenchAiJob[];
  active_queue: WorkbenchQueueItem[];
  upcoming_jobs: WorkbenchUpcomingJob[];
  failed_jobs: WorkbenchFailedJob[];
  recent_runs: (WorkbenchRunLog & { job_name: string; display_name: string; exists?: boolean })[];
  health: {
    total_jobs: number;
    failed_jobs: number;
    running_jobs: number;
    queued_jobs: number;
    latest_source_at?: string | null;
    ai_today: number;
    ai_today_tokens: number;
  };
};

export type WorkbenchToday = {
  market_indices: {
    items: WorkbenchMarketIndex[];
  };
  portfolio_today: WorkbenchPortfolioToday;
  today_reports?: {
    items: WorkbenchTodayReport[];
    total: number;
    since?: string | null;
  };
  market_refresh: WorkbenchMarketRefresh;
  source_stats: {
    total: number;
    news: number;
    announcement: number;
    sentiment: number;
    report: number;
  };
  active: {
    tags: number;
    hotwords: number;
    stocks: number;
    tracks: number;
  };
  new: {
    hotwords: number;
  };
  ai: {
    today: number;
    today_tokens: number;
  };
  todo: {
    pending_suggestions: number;
    pending_reports: number;
    inbox_notes: number;
    unread_alerts: number;
    total: number;
  };
};

export type AiLogStats = {
  total: number;
  today: number;
  today_tokens: number;
};

export type AiLogDailyUsage = {
  date: string;
  requests: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
};

export type AiLogListParams = {
  limit?: number;
  offset?: number;
};

const aiLogsRequests = new Map<string, Promise<Page<AiRequestLog>>>();
let aiLogStatsRequest: Promise<AiLogStats> | null = null;
let workbenchTodayRequest: Promise<WorkbenchToday> | null = null;

export async function getSystemStatus(): Promise<SystemStatus> {
  const response = await apiClient.get<SystemStatus>("/api/console/system-status");
  return response.data;
}

export async function getDashboard(): Promise<DashboardSummary> {
  const response = await apiClient.get<DashboardSummary>("/api/console/dashboard");
  return response.data;
}

export async function getWorkbenchToday(): Promise<WorkbenchToday> {
  if (workbenchTodayRequest) return workbenchTodayRequest;
  workbenchTodayRequest = apiClient
    .get<WorkbenchToday>("/api/console/workbench-today")
    .then((response) => response.data)
    .finally(() => {
      workbenchTodayRequest = null;
    });
  return workbenchTodayRequest;
}

export async function getWorkbenchOperations(): Promise<WorkbenchOperations> {
  const response = await apiClient.get<WorkbenchOperations>("/api/console/workbench-operations");
  return response.data;
}

export async function refreshWorkbenchMarket(): Promise<{ status: string; request_ids: number[]; jobs: string[] }> {
  const response = await apiClient.post<{ status: string; request_ids: number[]; jobs: string[] }>("/api/console/workbench-today/refresh-market");
  workbenchTodayRequest = null;
  return response.data;
}

export async function getDataSources(): Promise<DataSourceStatus[]> {
  const response = await apiClient.get<DataSourceStatus[]>("/api/console/data-sources");
  return response.data;
}

export async function getAiLogStats(): Promise<AiLogStats> {
  if (aiLogStatsRequest) return aiLogStatsRequest;
  aiLogStatsRequest = apiClient
    .get<AiLogStats>("/api/console/ai-logs/stats")
    .then((response) => response.data)
    .finally(() => {
      aiLogStatsRequest = null;
    });
  return aiLogStatsRequest;
}

export async function getAiLogDailyUsage(days = 14): Promise<AiLogDailyUsage[]> {
  const response = await apiClient.get<AiLogDailyUsage[]>("/api/console/ai-logs/daily-usage", { params: { days } });
  return response.data;
}

export async function getAiLogs(params: AiLogListParams = { limit: 50, offset: 0 }): Promise<Page<AiRequestLog>> {
  const requestParams = { limit: 50, offset: 0, ...params };
  const requestKey = JSON.stringify(requestParams);
  const existingRequest = aiLogsRequests.get(requestKey);
  if (existingRequest) return existingRequest;
  const request = apiClient
    .get<Page<AiRequestLog>>("/api/console/ai-logs", { params: requestParams })
    .then((response) => response.data)
    .finally(() => {
      aiLogsRequests.delete(requestKey);
    });
  aiLogsRequests.set(requestKey, request);
  return request;
}
