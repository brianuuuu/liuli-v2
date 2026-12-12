import { ReloadOutlined } from "@ant-design/icons";
import { Button, Drawer, Popconfirm, Space, Switch, Table, Tooltip, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { MouseEvent } from "react";
import { useCallback, useState } from "react";
import { moduleTabs } from "../../app/navigation";
import { apiErrorDetail } from "../../api/client";
import {
  deleteAlertEvent,
  deleteAlertRule,
  disableAlertRule,
  enableAlertRule,
  getAlertEventStats,
  listAlertEvents,
  listAlertRules,
  markAlertRead,
  markAllAlertsRead
} from "../../api/alerts";
import { CountLabel } from "../../components/common/CountLabel";
import { DataPanel } from "../../components/common/DataPanel";
import { EmptyAction } from "../../components/common/EmptyAction";
import { PageHeader } from "../../components/common/PageHeader";
import { RecordTable } from "../../components/common/RecordTable";
import { ModuleTabs } from "../../components/layout/ModuleTabs";
import { useAsyncData } from "../../hooks/useAsyncData";
import type { Page } from "../../types/api";

const EVENT_PAGE_SIZE = 20;
type StatusFilter = "all" | "unread" | "read";
// "已读"含已读和已处理：两者都是看过的事件，用户不区分
const STATUS_FILTERS: Record<StatusFilter, string[] | undefined> = {
  all: undefined,
  unread: ["unread"],
  read: ["read", "handled"]
};

const emptyEventPage: Page<Record<string, unknown>> = {
  items: [],
  total: 0,
  limit: EVENT_PAGE_SIZE,
  offset: 0,
  has_more: false
};

const emptyEventStats = { total: 0, unread: 0, read: 0, handled: 0, unhandled: 0 };

const RULE_TYPE_LABELS: Record<string, string> = {
  heat: "热度异动",
  job_failure: "任务失败"
};

function formatAlertLevel(value: unknown): { label: string; tone: "danger" | "warn" | "muted" } {
  const key = String(value || "").toLowerCase();
  if (key === "critical" || key === "severe" || key === "error") {
    return { label: "严重", tone: "danger" };
  }
  if (key === "warning" || key === "warn") {
    return { label: "警示", tone: "warn" };
  }
  return { label: "提示", tone: "muted" };
}

function formatAlertTime(value: unknown, includeSeconds = false): string {
  if (value === null || value === undefined || value === "") return "-";
  const str = String(value);
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}/.test(str)) {
    return str.replace("T", " ").slice(0, includeSeconds ? 19 : 16);
  }
  return str;
}

export function AlertsPage() {
  const [activeTab, setActiveTab] = useState("events");
  const [eventPage, setEventPage] = useState(1);
  const [eventPageSize, setEventPageSize] = useState(EVENT_PAGE_SIZE);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [viewingEvent, setViewingEvent] = useState<Record<string, unknown> | null>(null);
  const [togglingRuleId, setTogglingRuleId] = useState<number | null>(null);

  const events = useAsyncData(
    useCallback(
      async () =>
        listAlertEvents({
          limit: eventPageSize,
          offset: (eventPage - 1) * eventPageSize,
          ...(STATUS_FILTERS[statusFilter] ? { status: STATUS_FILTERS[statusFilter] } : {})
        }),
      [statusFilter, eventPage, eventPageSize]
    ),
    emptyEventPage
  );
  const stats = useAsyncData(useCallback(getAlertEventStats, []), emptyEventStats);
  const rules = useAsyncData(useCallback(listAlertRules, []), []);

  function stopRowClick(event?: MouseEvent<HTMLElement>) {
    event?.stopPropagation();
  }

  async function refreshEvents(removedFromList = false) {
    if (removedFromList && events.data.items.length <= 1 && eventPage > 1) {
      setEventPage((page) => page - 1);
      await stats.refresh();
      return;
    }
    await Promise.all([events.refresh(), stats.refresh()]);
  }

  function switchStatus(nextStatus: StatusFilter) {
    setStatusFilter(nextStatus);
    setEventPage(1);
  }

  async function handleReadEvent(record: Record<string, unknown>) {
    try {
      await markAlertRead(Number(record.id));
      message.success("预警已读");
      setViewingEvent((current) => (current && current.id === record.id ? { ...current, status: "read" } : current));
      await refreshEvents(statusFilter === "unread");
    } catch (error) {
      message.error(apiErrorDetail(error));
    }
  }

  async function handleDeleteEvent(record: Record<string, unknown>) {
    try {
      await deleteAlertEvent(Number(record.id));
      message.success("预警已删除");
      setViewingEvent((current) => (current && current.id === record.id ? null : current));
      await refreshEvents(true);
    } catch (error) {
      message.error(apiErrorDetail(error));
    }
  }

  async function handleReadAllEvents() {
    try {
      const result = await markAllAlertsRead();
      message.success(result.updated_count ? `已读 ${result.updated_count} 条预警` : "没有未读预警");
      if (statusFilter === "unread" && eventPage > 1) {
        setEventPage(1);
        await stats.refresh();
        return;
      }
      await refreshEvents();
    } catch (error) {
      message.error(apiErrorDetail(error));
    }
  }

  async function handleToggleRule(record: Record<string, unknown>, checked: boolean) {
    const id = Number(record.id);
    setTogglingRuleId(id);
    try {
      if (checked) {
        await enableAlertRule(id);
        message.success("预警规则已启用");
      } else {
        await disableAlertRule(id);
        message.success("预警规则已禁用");
      }
      await rules.refresh();
    } catch (error) {
      message.error(apiErrorDetail(error));
    } finally {
      setTogglingRuleId(null);
    }
  }

  async function handleDeleteRule(record: Record<string, unknown>) {
    try {
      await deleteAlertRule(Number(record.id));
      message.success("预警规则已删除");
      await rules.refresh();
    } catch (error) {
      message.error(apiErrorDetail(error));
    }
  }

  const eventColumns: ColumnsType<Record<string, unknown>> = [
    {
      title: "标题",
      dataIndex: "title",
      width: 268,
      ellipsis: { showTitle: false },
      render: (value: unknown, record) => {
        const unread = record.status === "unread";
        const title = String(value || "-");
        return (
          <span className={unread ? "alert-title-cell is-unread" : "alert-title-cell"} title={title}>
            {unread ? <i className="alert-unread-dot" aria-hidden="true" /> : null}
            <span className="alert-title-text">{title}</span>
          </span>
        );
      }
    },
    {
      title: "内容",
      dataIndex: "message",
      ellipsis: { showTitle: false },
      render: (value: unknown) => {
        const text = String(value || "").trim();
        if (!text) return <div className="alert-message-cell">-</div>;
        const preview = text.length > 300 ? `${text.slice(0, 300)}...` : text;
        return (
          <Tooltip title={preview} placement="topLeft" styles={{ root: { maxWidth: 480 } }}>
            <div className="alert-message-cell">{text}</div>
          </Tooltip>
        );
      }
    },
    {
      title: "级别",
      dataIndex: "event_level",
      width: 72,
      render: (value: unknown) => {
        const { label, tone } = formatAlertLevel(value);
        return <span className={`alert-level-text is-${tone}`}>{label}</span>;
      }
    },
    {
      title: "状态",
      dataIndex: "status",
      width: 72,
      render: (value: unknown) => {
        const unread = value === "unread";
        return <span className={unread ? "alert-status-text is-unread" : "alert-status-text"}>{unread ? "未读" : "已读"}</span>;
      }
    },
    {
      title: "时间",
      dataIndex: "created_at",
      width: 142,
      render: (value: unknown) => <span className="alert-time-text">{formatAlertTime(value)}</span>
    },
    {
      title: "操作",
      key: "actions",
      width: 108,
      render: (_, record) => (
        <Space size={2} onClick={stopRowClick}>
          {record.status === "unread" ? (
            <Button size="small" type="text" className="alert-action-btn" onClick={() => void handleReadEvent(record)}>
              已读
            </Button>
          ) : null}
          <Popconfirm title="删除这条预警？" okText="删除" cancelText="取消" onConfirm={() => handleDeleteEvent(record)}>
            <Button size="small" type="text" className="alert-action-btn is-danger">
              删除
            </Button>
          </Popconfirm>
        </Space>
      )
    }
  ];

  const ruleColumns: ColumnsType<Record<string, unknown>> = [
    { title: "规则", dataIndex: "name", ellipsis: true },
    {
      title: "类型",
      dataIndex: "rule_type",
      width: 130,
      render: (value: unknown) => RULE_TYPE_LABELS[String(value || "")] || String(value || "-")
    },
    {
      title: "启用",
      dataIndex: "enabled",
      width: 88,
      render: (value: unknown, record) => (
        <span onClick={stopRowClick}>
          <Switch
            size="small"
            checked={value === true}
            loading={togglingRuleId === Number(record.id)}
            aria-label={value === true ? "禁用规则" : "启用规则"}
            onChange={(checked) => void handleToggleRule(record, checked)}
          />
        </span>
      )
    },
    {
      title: "操作",
      key: "actions",
      width: 80,
      render: (_, record) => (
        <span onClick={stopRowClick}>
          <Popconfirm title="删除这条规则？" okText="删除" cancelText="取消" onConfirm={() => handleDeleteRule(record)}>
            <Button size="small" type="text" className="alert-action-btn is-danger">
              删除
            </Button>
          </Popconfirm>
        </span>
      )
    }
  ];

  const unreadCount = stats.data.unread;
  const statusViews: { value: StatusFilter; label: string; count: number }[] = [
    { value: "all", label: "全部", count: stats.data.total },
    { value: "unread", label: "未读", count: unreadCount },
    { value: "read", label: "已读", count: stats.data.read + stats.data.handled }
  ];
  const eventPagination = {
    current: eventPage,
    pageSize: eventPageSize,
    total: events.data.total,
    showSizeChanger: true,
    pageSizeOptions: [20, 50, 100],
    onChange: (nextPage: number, nextPageSize: number) => {
      setEventPage(nextPageSize !== eventPageSize ? 1 : nextPage);
      setEventPageSize(nextPageSize);
    }
  };
  const viewingLevel = viewingEvent ? formatAlertLevel(viewingEvent.event_level) : null;

  return (
    <>
      <PageHeader title="预警中心" />
      <ModuleTabs activeKey={activeTab} items={moduleTabs.alerts} onChange={setActiveTab} />
      {activeTab === "rules" ? (
        <DataPanel
          toolbar={
            <>
              <div className="data-panel-toolbar-spacer" />
              <Button size="small" icon={<ReloadOutlined />} onClick={() => void rules.refresh()}>
                刷新
              </Button>
            </>
          }
        >
          <RecordTable loading={rules.loading} data={rules.data} columns={ruleColumns} emptyText="暂无预警规则" drawerTitle="规则详情" />
        </DataPanel>
      ) : (
        <section className="tabbed-table-panel">
          <div className="data-panel-toolbar tabbed-table-toolbar">
            <Space size={4} className="toolbar-status-buttons">
              {statusViews.map((item) => (
                <Button
                  key={item.value}
                  size="small"
                  className={statusFilter === item.value ? "toolbar-filter-button active" : "toolbar-filter-button"}
                  onClick={() => switchStatus(item.value)}
                >
                  <CountLabel label={item.label} count={item.count} />
                </Button>
              ))}
            </Space>
            <div className="data-panel-toolbar-spacer" />
            {unreadCount > 0 ? (
              <Button size="small" onClick={() => void handleReadAllEvents()}>
                一键已读
              </Button>
            ) : null}
            <Button size="small" icon={<ReloadOutlined />} onClick={() => void refreshEvents()}>
              刷新
            </Button>
          </div>
          <Table
            rowKey={(record) => String(record.id)}
            size="small"
            loading={events.loading}
            dataSource={events.data.items}
            columns={eventColumns}
            scroll={{ x: 860 }}
            locale={{ emptyText: <EmptyAction description={statusFilter === "unread" ? "没有未读预警" : "暂无预警事件"} /> }}
            pagination={eventPagination}
            onRow={(record) => ({
              className: "alert-table-row",
              onClick: () => setViewingEvent(record)
            })}
          />
        </section>
      )}

      <Drawer
        title="预警详情"
        open={Boolean(viewingEvent)}
        onClose={() => setViewingEvent(null)}
        size={520}
        extra={
          viewingEvent ? (
            <Space size={6}>
              {viewingEvent.status === "unread" ? (
                <Button size="small" onClick={() => void handleReadEvent(viewingEvent)}>
                  标记已读
                </Button>
              ) : null}
              <Popconfirm title="删除这条预警？" okText="删除" cancelText="取消" onConfirm={() => handleDeleteEvent(viewingEvent)}>
                <Button size="small" type="text" className="alert-action-btn is-danger">
                  删除
                </Button>
              </Popconfirm>
            </Space>
          ) : null
        }
      >
        {viewingEvent && viewingLevel ? (
          <div className="alert-detail-body">
            <div className="alert-detail-meta">
              <span className={`alert-level-text is-${viewingLevel.tone}`}>{viewingLevel.label}</span>
              <span className="alert-detail-sep">·</span>
              <span className={viewingEvent.status === "unread" ? "alert-status-text is-unread" : "alert-status-text"}>
                {viewingEvent.status === "unread" ? "未读" : "已读"}
              </span>
              <span className="alert-detail-sep">·</span>
              <span className="alert-time-text">{formatAlertTime(viewingEvent.created_at, true)}</span>
            </div>
            <div className="alert-detail-title">{String(viewingEvent.title || "-")}</div>
            <div className="alert-detail-message">
              {String(viewingEvent.message || "").trim() ? (
                String(viewingEvent.message)
              ) : (
                <Typography.Text type="secondary">暂无详细内容</Typography.Text>
              )}
            </div>
          </div>
        ) : null}
      </Drawer>
    </>
  );
}
