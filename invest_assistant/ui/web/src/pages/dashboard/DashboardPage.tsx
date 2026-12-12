import {
  FileTextOutlined,
  RobotOutlined,
  DatabaseOutlined,
  GlobalOutlined,
  NotificationOutlined,
  MessageOutlined,
  FireOutlined,
  TagOutlined,
  AimOutlined,
  RadarChartOutlined,
  ThunderboltOutlined,
  CarryOutOutlined,
  WarningOutlined,
  SyncOutlined,
  ReloadOutlined,
  SearchOutlined
} from "@ant-design/icons";
import { Button, Input, Space, Table, Tooltip, message } from "antd";
import type { EChartsOption } from "echarts";
import { useCallback, useEffect, useMemo, useState } from "react";
import { moduleTabs } from "../../app/navigation";
import { useLiuliTheme } from "../../app/theme";
import { getWorkbenchToday, refreshWorkbenchMarket } from "../../api/console";
import { listReports, getReportContent } from "../../api/reports";
import { ChartCard } from "../../components/charts/ChartCard";
import { chartGridColor, chartTextColor } from "../../components/charts/chartTheme";
import { themeColors } from "../../app/themeColors";
import { DataPanel } from "../../components/common/DataPanel";
import { EmptyAction } from "../../components/common/EmptyAction";
import { FullScreenReader } from "../../components/common/FullScreenReader";
import { PageHeader } from "../../components/common/PageHeader";
import { WorkbenchCard } from "../../components/common/WorkbenchCard";
import { ModuleTabs } from "../../components/layout/ModuleTabs";
import { useAsyncData } from "../../hooks/useAsyncData";
import type { Page, Report } from "../../types/api";
import { DEFAULT_REPORT_PAGE_SIZE, reportPageParams, type ReportKind } from "./dashboardReports";
import { TodoWorkbench } from "./todo/TodoWorkbench";

const initialWorkbenchToday = {
  market_indices: {
    items: []
  },
  portfolio_today: {
    portfolio_count: 0,
    position_count: 0,
    total_value: 0,
    position_market_value: 0,
    cash_amount: 0,
    day_pnl: 0,
    day_pct: null,
    latest_quote_time: null
  },
  today_reports: {
    items: [],
    total: 0,
    since: null
  },
  market_refresh: {
    status: "idle",
    last_requested_at: null,
    jobs: []
  },
  source_stats: {
    total: 0,
    news: 0,
    announcement: 0,
    sentiment: 0,
    report: 0
  },
  active: {
    tags: 0,
    hotwords: 0,
    stocks: 0,
    tracks: 0
  },
  new: {
    hotwords: 0
  },
  ai: {
    today: 0,
    today_tokens: 0
  },
  todo: {
    pending_suggestions: 0,
    pending_reports: 0,
    inbox_notes: 0,
    unread_alerts: 0,
    total: 0
  }
};

function formatTime(value?: string | null) {
  if (!value) return "-";
  return value.replace("T", " ").slice(0, 19);
}

function formatShortDateTime(value?: string | null) {
  if (!value) return "-";
  return value.replace("T", " ").slice(5, 16);
}

function formatShortTime(value?: string | null, reference?: string | null) {
  if (!value) return "-";
  const normalized = value.replace("T", " ");
  const referenceDate = reference ? reference.replace("T", " ").slice(0, 10) : normalized.slice(0, 10);
  return normalized.slice(0, 10) === referenceDate ? normalized.slice(11, 16) : normalized.slice(5, 16);
}

function formatCompactNumber(value?: number | null, digits = 2) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "-";
  return Number(value).toLocaleString("zh-CN", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  });
}

function formatMoney(value?: number | null) {
  return formatCompactNumber(value, 2);
}

function formatSignedNumber(value?: number | null, suffix = "") {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "-";
  const prefix = value > 0 ? "+" : "";
  return `${prefix}${formatCompactNumber(value, 2)}${suffix}`;
}

function trendClass(value?: number | null) {
  if (value === null || value === undefined) return "flat";
  if (value > 0) return "up";
  if (value < 0) return "down";
  return "flat";
}

function marketRefreshLabel(status?: string) {
  if (status === "running") return "刷新中";
  if (status === "success") return "已完成";
  if (status === "failed") return "刷新失败";
  return "未刷新";
}

function indexBadgeText(name?: string | null, code?: string | null) {
  const label = `${name || ""} ${code || ""}`;
  if (label.includes("沪深300") || label.includes("000300")) return "300";
  if (label.includes("中证500") || label.includes("000905")) return "500";
  if (label.includes("科创")) return "科";
  if (label.includes("创业")) return "创";
  if (label.includes("深证")) return "深";
  if (label.includes("上证")) return "沪";
  return (name || code || "指").slice(0, 1);
}

type MetricItem = {
  key: string;
  label: string;
  value: number | string;
  loading?: boolean;
  icon?: React.ReactNode;
};

function MetricTile({ label, value, loading, icon }: Omit<MetricItem, "key">) {
  return (
    <div className="workbench-metric-tile-premium">
      {icon && (
        <div className="workbench-metric-icon-wrapper">
          {icon}
        </div>
      )}
      <div className="workbench-metric-content">
        <div className="workbench-metric-label">{label}</div>
        <div className="workbench-metric-value">
          {loading ? <span className="workbench-metric-loading">...</span> : value}
        </div>
      </div>
    </div>
  );
}

function MetricGroup({ title, items, columns = 3 }: { title: string; items: MetricItem[]; columns?: number }) {
  return (
    <WorkbenchCard title={title}>
      <div className={`workbench-metric-grid cols-${columns}`}>
        {items.map((item) => (
          <MetricTile
            key={item.key}
            label={item.label}
            value={item.value}
            loading={item.loading}
            icon={item.icon}
          />
        ))}
      </div>
    </WorkbenchCard>
  );
}

function TodayDashboardSection() {
  const { resolvedMode } = useLiuliTheme();
  const today = useAsyncData(useCallback(getWorkbenchToday, []), initialWorkbenchToday);
  const [marketSubmitting, setMarketSubmitting] = useState(false);
  const [marketPolling, setMarketPolling] = useState(false);

  const todaySourceCounts = today.data.source_stats;
  const todayReportCount = today.data.today_reports?.total ?? 0;
  const marketIndices = today.data.market_indices.items;
  const portfolioToday = today.data.portfolio_today;
  const marketRefresh = today.data.market_refresh;
  const marketRefreshStatus = marketPolling ? "running" : marketRefresh.status;
  const marketRefreshing = marketSubmitting || marketRefreshStatus === "running";
  const marketDataTime = marketRefresh.last_requested_at ?? portfolioToday.latest_quote_time;

  useEffect(() => {
    if (!marketPolling) return;
    const intervalId = window.setInterval(() => {
      void today.refresh();
    }, 2500);
    const timeoutId = window.setTimeout(() => {
      window.clearInterval(intervalId);
      setMarketPolling(false);
      void today.refresh();
    }, 12000);
    return () => {
      window.clearInterval(intervalId);
      window.clearTimeout(timeoutId);
    };
  }, [marketPolling, today.refresh]);

  useEffect(() => {
    if (!marketPolling) return;
    if (marketRefresh.status === "success" || marketRefresh.status === "failed") {
      setMarketPolling(false);
    }
  }, [marketPolling, marketRefresh.status]);

  async function submitRefreshMarket() {
    if (marketSubmitting || marketPolling) return;
    setMarketSubmitting(true);
    try {
      await refreshWorkbenchMarket();
      setMarketPolling(true);
      message.success("已提交行情刷新任务");
      await today.refresh();
    } catch {
      message.error("行情刷新任务提交失败");
    } finally {
      setMarketSubmitting(false);
    }
  }

  const sourceChartOption = useMemo((): EChartsOption => {
    const items = [
      { label: "新闻", value: todaySourceCounts.news },
      { label: "公告", value: todaySourceCounts.announcement },
      { label: "舆情", value: todaySourceCounts.sentiment },
      { label: "报告", value: todayReportCount }
    ];
    return {
      tooltip: { trigger: "axis" },
      grid: { left: 32, right: 18, top: 20, bottom: 32 },
      xAxis: {
        type: "category",
        data: items.map((item) => item.label),
        axisLabel: { color: chartTextColor(resolvedMode) },
        axisLine: { lineStyle: { color: chartGridColor(resolvedMode) } }
      },
      yAxis: {
        type: "value",
        minInterval: 1,
        axisLabel: { color: chartTextColor(resolvedMode) },
        splitLine: { lineStyle: { color: chartGridColor(resolvedMode) } }
      },
      series: [
        {
          type: "bar",
          barWidth: 34,
          data: items.map((item) => item.value),
          itemStyle: { color: themeColors(resolvedMode).accent, borderRadius: [4, 4, 0, 0] }
        }
      ]
    };
  }, [resolvedMode, todaySourceCounts, todayReportCount]);

  return (
    <div className="workbench-dashboard">
      <WorkbenchCard
        title="市场与组合"
        className="workbench-market-card"
        extra={
          <Space size={12} wrap>
            <span className={`workbench-market-status ${marketRefreshStatus}`}>{marketRefreshLabel(marketRefreshStatus)}</span>
            <span className="workbench-market-time">数据 {formatShortDateTime(marketDataTime)}</span>
            <Button
              size="small"
              className={`market-refresh-btn${marketRefreshing ? " is-refreshing" : ""}`}
              icon={<SyncOutlined spin={marketRefreshing} />}
              disabled={marketSubmitting || marketPolling}
              aria-busy={marketRefreshing}
              onClick={submitRefreshMarket}
            >
              刷新行情
            </Button>
          </Space>
        }
      >
        <div className="workbench-market-combo">
          <section className="workbench-market-indices">
            <div className="workbench-panel-title-row">
              <div className="workbench-panel-title">A股主要指数</div>
              <div className="workbench-market-meta">行情刷新 {formatShortTime(marketRefresh.last_requested_at, marketDataTime)}</div>
            </div>
            {marketIndices.length === 0 ? (
              <EmptyAction description="暂无实时行情" />
            ) : (
              <div className="workbench-index-grid">
                {marketIndices.map((item) => (
                  <div className={`workbench-index-tile ${item.status === "failed" ? "failed" : ""}`} key={item.code}>
                    <div className="workbench-index-top">
                      <span className="workbench-index-icon">
                        {indexBadgeText(item.name, item.code)}
                      </span>
                      <div className="workbench-index-head">
                        <span>{item.name}</span>
                        <span>{item.code}</span>
                      </div>
                    </div>
                    <div className="workbench-index-price">{formatCompactNumber(item.price)}</div>
                    <div className={`workbench-index-change ${trendClass(item.pct_chg)}`}>
                      <span>{item.status === "failed" ? "刷新失败" : formatSignedNumber(item.change)}</span>
                      <span>{item.status === "failed" ? "-" : formatSignedNumber(item.pct_chg, "%")}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
          <section className="workbench-portfolio-today">
            <div className="workbench-panel-title-row">
              <div className="workbench-panel-title">组合表现</div>
              <div className="workbench-market-meta">组合报价 {formatShortTime(portfolioToday.latest_quote_time, marketDataTime)}</div>
            </div>
            <div className="workbench-portfolio-card">
              <div className="workbench-portfolio-total">
                <span>总市值</span>
                <strong>{formatMoney(portfolioToday.total_value)}</strong>
              </div>
              <div className="workbench-portfolio-stats">
                <div>
                  <span>今日盈亏</span>
                  <strong className={trendClass(portfolioToday.day_pnl)}>{formatSignedNumber(portfolioToday.day_pnl)}</strong>
                </div>
                <div>
                  <span>今日涨跌幅</span>
                  <strong className={trendClass(portfolioToday.day_pct)}>{formatSignedNumber(portfolioToday.day_pct, "%")}</strong>
                </div>
                <div>
                  <span>持仓市值</span>
                  <strong>{formatMoney(portfolioToday.position_market_value)}</strong>
                </div>
                <div>
                  <span>现金余额</span>
                  <strong>{formatMoney(portfolioToday.cash_amount)}</strong>
                </div>
              </div>
              <div className="workbench-portfolio-meta">
                <span>{portfolioToday.portfolio_count} 个组合</span>
                <span>{portfolioToday.position_count} 个持仓</span>
              </div>
            </div>
          </section>
        </div>
      </WorkbenchCard>

      <div className="workbench-metric-sections">
        <MetricGroup
          title="新增"
          columns={3}
          items={[
            { key: "source", label: "信息流", value: todaySourceCounts.total, loading: today.loading, icon: <DatabaseOutlined /> },
            { key: "news", label: "新闻", value: todaySourceCounts.news, loading: today.loading, icon: <GlobalOutlined /> },
            { key: "announcement", label: "公告", value: todaySourceCounts.announcement, loading: today.loading, icon: <NotificationOutlined /> },
            { key: "sentiment", label: "舆情", value: todaySourceCounts.sentiment, loading: today.loading, icon: <MessageOutlined /> },
            { key: "report", label: "报告", value: todayReportCount, loading: today.loading, icon: <FileTextOutlined /> },
            { key: "hotword-new", label: "热词", value: today.data.new.hotwords, loading: today.loading, icon: <FireOutlined /> }
          ]}
        />
        <MetricGroup
          title="活跃"
          columns={2}
          items={[
            { key: "tags", label: "标签", value: today.data.active.tags, loading: today.loading, icon: <TagOutlined /> },
            { key: "hotwords", label: "热词", value: today.data.active.hotwords, loading: today.loading, icon: <FireOutlined /> },
            { key: "stocks", label: "标的", value: today.data.active.stocks, loading: today.loading, icon: <AimOutlined /> },
            { key: "tracks", label: "赛道", value: today.data.active.tracks, loading: today.loading, icon: <RadarChartOutlined /> }
          ]}
        />
        <MetricGroup
          title="统计"
          columns={2}
          items={[
            { key: "ai-count", label: "AI 操作", value: today.data.ai.today.toLocaleString("zh-CN"), loading: today.loading, icon: <RobotOutlined /> },
            { key: "ai-token", label: "Token", value: today.data.ai.today_tokens.toLocaleString("zh-CN"), loading: today.loading, icon: <ThunderboltOutlined /> },
            { key: "todo-alert", label: "未读预警", value: today.data.todo.unread_alerts, loading: today.loading, icon: <WarningOutlined /> },
            { key: "todo-total", label: "待办队列", value: today.data.todo.total, loading: today.loading, icon: <CarryOutOutlined /> }
          ]}
        />
      </div>

      <ChartCard title="今日信息流结构" option={sourceChartOption} height={260} />
    </div>
  );
}

const reportKindLabels: Record<ReportKind, string> = {
  all: "全部",
  market: "市场",
  track: "赛道",
  stock: "标的",
  portfolio: "组合"
};

const reportModuleLabels: Record<string, string> = {
  market_radar: "市场雷达",
  track_discovery: "赛道发现",
  stock_analysis: "标的分析",
  portfolio: "实盘组合",
  knowledge_base: "知识库",
  report_library: "报告库",
  alert_center: "预警中心"
};

const reportStatusLabels: Record<string, string> = {
  draft: "草稿",
  archived: "已归档"
};

function cleanReportSummary(value?: string | null): string {
  const text = String(value || "").trim();
  if (!text || /^[-*_=\s|]+$/.test(text)) return "";
  return text
    .replace(/^>\s*/, "")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .trim();
}

const initialReportPage: Page<Report> = {
  items: [],
  total: 0,
  limit: DEFAULT_REPORT_PAGE_SIZE,
  offset: 0,
  has_more: false
};

function ReportTable({
  rows,
  loading,
  page,
  pageSize,
  total,
  activeKind,
  hasKeyword,
  onOpen,
  onPageChange
}: {
  rows: Report[];
  loading: boolean;
  page: number;
  pageSize: number;
  total: number;
  activeKind: ReportKind;
  hasKeyword: boolean;
  onOpen: (record: Report) => void;
  onPageChange: (page: number, pageSize: number) => void;
}) {
  const emptyText = hasKeyword
    ? "没有匹配的报告"
    : activeKind === "all"
      ? "暂无报告"
      : `暂无${reportKindLabels[activeKind]}报告`;

  return (
    <Table
      rowKey="id"
      size="small"
      loading={loading}
      dataSource={rows}
      scroll={{ x: 720 }}
      pagination={{
        current: page,
        pageSize,
        total,
        showSizeChanger: true,
        pageSizeOptions: [20, 50, 100],
        onChange: onPageChange
      }}
      onRow={(record) => ({
        className: "report-list-row",
        onClick: () => onOpen(record)
      })}
      columns={[
        {
          title: "报告",
          dataIndex: "title",
          ellipsis: { showTitle: false },
          render: (_value, record) => {
            const summary = cleanReportSummary(record.summary);
            const preview = summary.length > 300 ? `${summary.slice(0, 300)}...` : summary;
            const statusLabel =
              record.status && record.status !== "published"
                ? reportStatusLabels[record.status] || record.status
                : null;
            return (
              <div className="report-list-cell">
                <div className="report-list-title-row">
                  <span className="report-list-title" title={record.title}>
                    {record.title}
                  </span>
                  {statusLabel ? <span className="report-list-status">{statusLabel}</span> : null}
                </div>
                {summary ? (
                  <Tooltip title={preview} placement="topLeft" styles={{ root: { maxWidth: 480 } }}>
                    <div className="report-list-summary">{summary}</div>
                  </Tooltip>
                ) : null}
              </div>
            );
          }
        },
        {
          title: "来源",
          dataIndex: "source_module",
          width: 100,
          render: (value?: string | null) => (
            <span className="report-list-meta">{reportModuleLabels[String(value || "")] || value || "-"}</span>
          )
        },
        {
          title: "时间",
          dataIndex: "created_at",
          width: 142,
          align: "right",
          render: (value?: string | null) =>
            value ? (
              <Tooltip title={formatTime(value)}>
                <span className="report-list-meta">{formatTime(value).slice(0, 16)}</span>
              </Tooltip>
            ) : (
              <span className="report-list-meta">-</span>
            )
        },
        {
          title: "操作",
          key: "actions",
          width: 68,
          align: "right",
          render: (_, record) => (
            <Button
              size="small"
              type="text"
              className="report-action-btn"
              onClick={(event) => {
                event.stopPropagation();
                onOpen(record);
              }}
            >
              阅读
            </Button>
          )
        }
      ]}
      locale={{ emptyText: <EmptyAction description={emptyText} /> }}
    />
  );
}

function LatestReportsSection() {
  const [activeKind, setActiveKind] = useState<ReportKind>("all");
  const [keyword, setKeyword] = useState("");
  const [debouncedKeyword, setDebouncedKeyword] = useState("");
  const [reportPage, setReportPage] = useState(1);
  const [reportPageSize, setReportPageSize] = useState(DEFAULT_REPORT_PAGE_SIZE);

  useEffect(() => {
    const trimmed = keyword.trim();
    if (trimmed === debouncedKeyword) return;
    const delay = trimmed ? 250 : 0;
    const timer = window.setTimeout(() => {
      setDebouncedKeyword(trimmed);
      setReportPage(1);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [keyword, debouncedKeyword]);

  const reports = useAsyncData(
    useCallback(
      async () => listReports(reportPageParams(reportPage, reportPageSize, activeKind, debouncedKeyword)),
      [activeKind, debouncedKeyword, reportPage, reportPageSize]
    ),
    initialReportPage
  );
  const [activeReport, setActiveReport] = useState<Report | null>(null);
  const [content, setContent] = useState("");
  const [contentLoading, setContentLoading] = useState(false);
  const reportKindOptions: Array<{ label: string; value: ReportKind }> = [
    { label: "全部", value: "all" },
    { label: "市场", value: "market" },
    { label: "赛道", value: "track" },
    { label: "标的", value: "stock" },
    { label: "组合", value: "portfolio" }
  ];

  async function openReport(record: Report) {
    setActiveReport(record);
    setContent("");
    if (!record.file_path) {
      setContent("暂无可读文件路径。");
      return;
    }
    setContentLoading(true);
    try {
      setContent(await getReportContent(record.id));
    } catch {
      setContent("报告文件不存在或无法读取。");
    } finally {
      setContentLoading(false);
    }
  }

  return (
    <>
      <div className="workbench-dashboard workbench-report-list">
        <DataPanel
          toolbar={
            <>
              <Space size={4} className="toolbar-status-buttons">
                {reportKindOptions.map((item) => (
                  <Button
                    key={item.value}
                    size="small"
                    className={activeKind === item.value ? "toolbar-filter-button active" : "toolbar-filter-button"}
                    onClick={() => {
                      setActiveKind(item.value);
                      setReportPage(1);
                    }}
                  >
                    {item.label}
                  </Button>
                ))}
              </Space>
              <div className="data-panel-toolbar-spacer" />
              <Space size={8} wrap className="report-toolbar-actions">
                <Input
                  size="small"
                  allowClear
                  prefix={<SearchOutlined />}
                  placeholder="搜索报告标题"
                  value={keyword}
                  onChange={(event) => setKeyword(event.target.value)}
                  style={{ width: 200 }}
                />
                <Button size="small" icon={<ReloadOutlined />} onClick={() => void reports.refresh()}>
                  刷新
                </Button>
              </Space>
            </>
          }
        >
          <ReportTable
            rows={reports.data.items}
            loading={reports.loading}
            page={reportPage}
            pageSize={reportPageSize}
            total={reports.data.total}
            activeKind={activeKind}
            hasKeyword={Boolean(debouncedKeyword)}
            onOpen={openReport}
            onPageChange={(nextPage, nextPageSize) => {
              setReportPage(nextPageSize !== reportPageSize ? 1 : nextPage);
              setReportPageSize(nextPageSize);
            }}
          />
        </DataPanel>
      </div>
      <FullScreenReader
        open={Boolean(activeReport)}
        title={activeReport?.title}
        content={content}
        isMarkdown={activeReport?.file_format === "md"}
        loading={contentLoading}
        emptyText="暂无内容"
        onClose={() => setActiveReport(null)}
      />
    </>
  );
}

export function DashboardPage() {
  const [activeTab, setActiveTab] = useState("today");

  return (
    <>
      <PageHeader title="工作台" />
      <ModuleTabs activeKey={activeTab} items={moduleTabs.dashboard} onChange={setActiveTab} />
      {activeTab === "todo" ? (
        <TodoWorkbench />
      ) : activeTab === "reports" ? (
        <LatestReportsSection />
      ) : (
        <TodayDashboardSection />
      )}
    </>
  );
}
