import { showTagError } from "../../../components/common/TagIdentities";
import { DownOutlined, SearchOutlined } from "@ant-design/icons";
import { Button, Dropdown, Form, Input, Modal, Select, Space, Table, Tooltip, message } from "antd";
import type { MenuProps } from "antd";
import type { ColumnsType } from "antd/es/table";
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { apiErrorDetail } from "../../../api/client";
import { createStockPoolItem, listStockPool, updateStockPoolItem } from "../../../api/stockAnalysis";
import { searchStocks } from "../../../api/stocks";
import { listTracks } from "../../../api/trackDiscovery";
import { CountLabel } from "../../../components/common/CountLabel";
import { DataPanel } from "../../../components/common/DataPanel";
import { EmptyAction } from "../../../components/common/EmptyAction";
import { useAsyncData } from "../../../hooks/useAsyncData";
import type { Stock, StockPoolItem } from "../../../types/api";
import { earningsFollowUpTip } from "../earningsFollowUp";
import { TREND_LEVELS } from "../trendPresentation";
import { ARCHIVED_STATUS, formatTime, poolStatusOptions, StatusTag } from "./shared";

type PoolFormValues = {
  stock_id: number;
  status: string;
  track_ids?: number[];
};

const RATING_ORDER = ["S+", "S", "S-", "A+", "A", "A-", "B+", "B", "B-", "C+", "C", "C-", "D"];
const STATUS_ORDER = poolStatusOptions.map((item) => item.value);

function compareNullable<T>(
  left: T | null | undefined,
  right: T | null | undefined,
  sortOrder: "ascend" | "descend" | null | undefined,
  compare: (a: T, b: T) => number
) {
  const leftEmpty = left === null || left === undefined;
  const rightEmpty = right === null || right === undefined;
  if (leftEmpty && rightEmpty) return 0;
  if (leftEmpty) return sortOrder === "descend" ? -1 : 1;
  if (rightEmpty) return sortOrder === "descend" ? 1 : -1;
  return compare(left, right);
}

function ratingScore(value?: string | null): number | null {
  const key = String(value || "").trim().toUpperCase();
  if (!key) return null;
  const index = RATING_ORDER.indexOf(key);
  return index >= 0 ? RATING_ORDER.length - index : 0;
}

type PoolTierTone = "peak" | "strong" | "medium" | "weak";

function ratingTone(value?: string | null): PoolTierTone {
  const key = String(value || "").trim().toUpperCase();
  if (key.startsWith("S")) return "peak";
  if (key.startsWith("A")) return "strong";
  if (key.startsWith("B")) return "medium";
  return "weak";
}

function poolTrendTone(value?: string | null): PoolTierTone {
  const key = String(value || "").trim().toUpperCase();
  if (key === "T0") return "peak";
  if (key === "T1") return "strong";
  if (key === "T2") return "medium";
  return "weak";
}

function formatCompactPoolDate(value?: string | null): string {
  const datePart = formatTime(value).slice(0, 10);
  if (!datePart || datePart === "-") return "—";
  const currentYear = String(new Date().getFullYear());
  return datePart.startsWith(`${currentYear}-`) ? datePart.slice(5) : datePart;
}

function statusIndex(value?: string | null): number | null {
  const index = STATUS_ORDER.indexOf(String(value || ""));
  return index >= 0 ? index : null;
}

function trendIndex(value?: string | null): number | null {
  const index = TREND_LEVELS.indexOf(String(value || "").toUpperCase() as (typeof TREND_LEVELS)[number]);
  return index >= 0 ? index : null;
}

function activeTrackIds(record: StockPoolItem): number[] {
  return (record.tracks || []).filter((track) => track.status !== ARCHIVED_STATUS).map((track) => track.id);
}

export function PoolSection() {
  const [statusFilter, setStatusFilter] = useState<string | undefined>();
  const [followUpOnly, setFollowUpOnly] = useState(false);
  const [trackFilter, setTrackFilter] = useState<number | undefined>();
  const [keyword, setKeyword] = useState("");
  // 归档等同软删除：后端默认不返回，只有切到"归档"这个回收站视图才单独去取。
  const archivedView = statusFilter === ARCHIVED_STATUS;
  const pool = useAsyncData(
    useCallback(() => (archivedView ? listStockPool({ status: ARCHIVED_STATUS }) : listStockPool()), [archivedView]),
    []
  );
  const tracks = useAsyncData(useCallback(() => listTracks(), []), []);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<StockPoolItem | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [updatingStatusId, setUpdatingStatusId] = useState<number | null>(null);
  const [stockOptions, setStockOptions] = useState<Stock[]>([]);
  const [stockSearchLoading, setStockSearchLoading] = useState(false);
  const [form] = Form.useForm<PoolFormValues>();

  const statusButtons = useMemo(() => {
    const counts = pool.data.reduce((acc, item) => {
      if (item.status) {
        acc[item.status] = (acc[item.status] || 0) + 1;
      }
      return acc;
    }, {} as Record<string, number>);

    // 回收站和常规列表是两份数据，只给当前这份标计数，免得另一份显示成 0。
    const counted = (value: string | undefined, total: number) =>
      (value === ARCHIVED_STATUS) === archivedView ? total : undefined;

    return [
      { value: undefined, label: "全部", count: counted(undefined, pool.data.length) },
      ...poolStatusOptions.map((opt) => ({
        value: opt.value,
        label: opt.label,
        count: counted(opt.value, counts[opt.value] || 0)
      }))
    ];
  }, [pool.data, archivedView]);

  const followUpCount = useMemo(() => pool.data.filter((item) => item.earnings_follow_up).length, [pool.data]);

  const trackOptions = useMemo(
    () =>
      tracks.data
        .filter((item) => item.status !== ARCHIVED_STATUS)
        .map((item) => ({ value: item.id, label: item.name })),
    [tracks.data]
  );

  const trackFilterOptions = useMemo(() => {
    const counts = new Map<number, number>();
    for (const item of pool.data) {
      for (const track of item.tracks || []) {
        counts.set(track.id, (counts.get(track.id) || 0) + 1);
      }
    }
    return [...trackOptions]
      .sort((a, b) => (counts.get(b.value) || 0) - (counts.get(a.value) || 0))
      .map((opt) => {
        const count = counts.get(opt.value) || 0;
        return { value: opt.value, label: count ? `${opt.label} (${count})` : opt.label };
      });
  }, [pool.data, trackOptions]);

  const rows = useMemo(() => {
    const normalizedKeyword = keyword.trim().toLowerCase();
    return pool.data.filter((item) => {
      if (statusFilter && item.status !== statusFilter) return false;
      // 归档视图没有财报提醒，切过去时忽略这个筛选，免得列表被筛空。
      if (!archivedView && followUpOnly && !item.earnings_follow_up) return false;
      if (trackFilter !== undefined && !(item.tracks || []).some((track) => track.id === trackFilter)) return false;
      if (!normalizedKeyword) return true;
      return [
        item.stock_name,
        item.stock_code,
        item.symbol,
        ...(item.tracks || []).map((track) => track.name)
      ].some((field) => String(field || "").toLowerCase().includes(normalizedKeyword));
    });
  }, [pool.data, statusFilter, followUpOnly, archivedView, trackFilter, keyword]);

  const selectStockOptions = useMemo(
    () =>
      stockOptions.map((item) => ({
        value: item.id,
        label: `${item.symbol || item.stock_code} ${item.stock_name || item.name || ""}`.trim()
      })),
    [stockOptions]
  );

  useEffect(() => {
    if (!open) return;
    form.resetFields();
    if (!editing) {
      form.setFieldsValue({ status: "candidate", track_ids: [] });
      return;
    }
    setStockOptions([
      {
        id: editing.stock_id,
        symbol: editing.symbol,
        stock_code: editing.stock_code,
        stock_name: editing.stock_name
      }
    ]);
    form.setFieldsValue({
      stock_id: editing.stock_id,
      status: editing.status,
      track_ids: activeTrackIds(editing)
    });
  }, [editing, form, open]);

  function openCreate() {
    setEditing(null);
    setStockOptions([]);
    setOpen(true);
  }

  function openEdit(record: StockPoolItem) {
    setEditing(record);
    setOpen(true);
  }

  function closeModal() {
    setOpen(false);
    setEditing(null);
    form.resetFields();
    setStockOptions([]);
  }

  async function searchStockOptions(searchText: string) {
    const value = searchText.trim();
    if (!value) {
      setStockOptions([]);
      return;
    }
    setStockSearchLoading(true);
    try {
      setStockOptions(await searchStocks(value));
    } finally {
      setStockSearchLoading(false);
    }
  }

  async function submit() {
    let values: PoolFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    const payload = {
      stock_id: values.stock_id,
      status: values.status,
      source: editing?.source || "manual",
      reason: editing?.reason || null,
      track_ids: values.track_ids || []
    };
    setSubmitting(true);
    try {
      if (editing) {
        await updateStockPoolItem(editing.id, payload);
      } else {
        const saved = await createStockPoolItem(payload);
        if (saved.reused) {
          openEdit(saved);
          message.info("标的已在池中，已打开编辑");
          return;
        }
      }
      message.success("标的池已更新");
      closeModal();
      await pool.refresh();
    } catch (error) {
      showTagError(error);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleQuickStatusChange(record: StockPoolItem, nextStatus: string) {
    if (nextStatus === record.status) return;
    setUpdatingStatusId(record.id);
    try {
      await updateStockPoolItem(record.id, {
        stock_id: record.stock_id,
        status: nextStatus,
        source: record.source || "manual",
        reason: record.reason || null,
        track_ids: activeTrackIds(record)
      });
      const label = poolStatusOptions.find((item) => item.value === nextStatus)?.label || nextStatus;
      message.success(nextStatus === ARCHIVED_STATUS ? "已移入归档" : `已切换为「${label}」`);
      await pool.refresh();
    } catch (error) {
      message.error(apiErrorDetail(error));
    } finally {
      setUpdatingStatusId(null);
    }
  }

  function statusMenu(record: StockPoolItem): MenuProps {
    const activeItems = poolStatusOptions
      .filter((item) => item.value !== ARCHIVED_STATUS)
      .map((item) => ({
        key: item.value,
        disabled: item.value === record.status,
        label: <StatusTag status={item.value} />
      }));
    return {
      items: [
        ...activeItems,
        { type: "divider" },
        {
          key: ARCHIVED_STATUS,
          disabled: record.status === ARCHIVED_STATUS,
          label: <StatusTag status={ARCHIVED_STATUS} />
        }
      ],
      onClick: ({ key }) => void handleQuickStatusChange(record, String(key))
    };
  }

  const maxAbsGap = useMemo(
    () => Math.max(...pool.data.map((item) => Math.abs(Number(item.expectation_gap_rate || 0))), 0.1),
    [pool.data]
  );

  const columns: ColumnsType<StockPoolItem> = [
    {
      title: "标的",
      dataIndex: "stock_name",
      width: "22%",
      ellipsis: { showTitle: false },
      render: (value, record) => {
        const stockLabel = value || record.symbol || record.stock_code || `Stock ID ${record.stock_id}`;
        const code = record.stock_code || record.symbol;
        const showCode = Boolean(code && code !== stockLabel);
        return (
          <Link to={`/stock-analysis/stocks/${record.stock_id}`} className="stock-pool-target-link">
            <span className="stock-pool-target-name" title={stockLabel}>{stockLabel}</span>
            {showCode ? <span className="stock-pool-target-code">{code}</span> : null}
            {record.earnings_follow_up ? (
              <Tooltip title={earningsFollowUpTip(record.earnings_follow_up)}>
                <i className="earnings-follow-up-dot" aria-label="财报待研究" />
              </Tooltip>
            ) : null}
          </Link>
        );
      }
    },
    {
      title: "绑定赛道",
      dataIndex: "tracks",
      width: "20%",
      render: (value: StockPoolItem["tracks"]) => {
        if (!value?.length) return <span className="stock-pool-empty">—</span>;
        return (
          <span className="stock-pool-tracks">
            {value.map((track, idx) => (
              <Fragment key={track.id}>
                {idx > 0 ? <span className="stock-pool-track-sep" aria-hidden="true">·</span> : null}
                <Link to={`/track-discovery/tracks/${track.id}`} className="stock-pool-track-link">
                  {track.name}
                </Link>
              </Fragment>
            ))}
          </span>
        );
      }
    },
    {
      title: "状态",
      dataIndex: "status",
      width: 112,
      sorter: (a, b, sortOrder) =>
        compareNullable(statusIndex(a.status), statusIndex(b.status), sortOrder, (x, y) => x - y),
      render: (value, record) => (
        <Dropdown trigger={["click"]} disabled={updatingStatusId === record.id} menu={statusMenu(record)}>
          <button
            type="button"
            className="stock-pool-status-trigger"
            disabled={updatingStatusId === record.id}
            aria-label="切换标的分组"
          >
            <StatusTag status={value} />
            <DownOutlined className="stock-pool-status-caret" />
          </button>
        </Dropdown>
      )
    },
    {
      title: "评级",
      dataIndex: "investment_level",
      width: 74,
      align: "center",
      sortDirections: ["descend", "ascend"],
      sorter: (a, b, sortOrder) =>
        compareNullable(ratingScore(a.investment_level), ratingScore(b.investment_level), sortOrder, (x, y) => x - y),
      render: (value?: string | null) =>
        value ? <span className={`stock-pool-tier is-${ratingTone(value)}`}>{value}</span> : <span className="stock-pool-empty">—</span>
    },
    {
      title: "预期差",
      dataIndex: "expectation_gap_rate",
      width: "18%",
      align: "right",
      sortDirections: ["descend", "ascend"],
      sorter: (a, b, sortOrder) =>
        compareNullable(a.expectation_gap_rate, b.expectation_gap_rate, sortOrder, (x, y) => Number(x) - Number(y)),
      render: (value?: number | null) => {
        const numeric = value == null ? Number.NaN : Number(value);
        if (!Number.isFinite(numeric)) return <span className="stock-pool-empty">—</span>;
        const pct = Math.min(100, Math.max(8, Math.round((Math.abs(numeric) / maxAbsGap) * 100)));
        const tone = numeric > 0 ? "is-pos" : numeric < 0 ? "is-neg" : "is-flat";
        const text = `${numeric > 0 ? "+" : ""}${(numeric * 100).toFixed(1)}%`;
        return (
          <span className="stock-pool-gap-cell">
            <span className="stock-pool-gap-bar" aria-hidden="true">
              <span className="stock-pool-gap-half is-neg">
                {numeric < 0 ? <span className="stock-pool-gap-fill is-neg" style={{ width: `${pct}%` }} /> : null}
              </span>
              <span className="stock-pool-gap-half is-pos">
                {numeric > 0 ? <span className="stock-pool-gap-fill is-pos" style={{ width: `${pct}%` }} /> : null}
              </span>
            </span>
            <span className={`stock-pool-gap-val ${tone}`}>{text}</span>
          </span>
        );
      }
    },
    {
      title: <Tooltip title="T0 最强，T5 最弱">趋势</Tooltip>,
      dataIndex: "trend_level",
      width: 74,
      align: "center",
      sorter: (a, b, sortOrder) =>
        compareNullable(trendIndex(a.trend_level), trendIndex(b.trend_level), sortOrder, (x, y) => x - y),
      render: (value?: string | null) =>
        value ? <span className={`stock-pool-tier is-${poolTrendTone(value)}`}>{value}</span> : <span className="stock-pool-empty">—</span>
    },
    {
      title: "更新",
      dataIndex: "updated_at",
      width: 84,
      align: "right",
      sortDirections: ["descend", "ascend"],
      sorter: (a, b, sortOrder) =>
        compareNullable(a.updated_at || null, b.updated_at || null, sortOrder, (x, y) => x.localeCompare(y)),
      render: (value: string | null | undefined, record) => {
        if (!value && !record.created_at) return <span className="stock-pool-empty">—</span>;
        return (
          <Tooltip
            title={
              <>
                <div>更新：{formatTime(value)}</div>
                <div>创建：{formatTime(record.created_at)}</div>
              </>
            }
          >
            <span className="stock-pool-time">{formatCompactPoolDate(value || record.created_at)}</span>
          </Tooltip>
        );
      }
    },
    {
      title: "操作",
      key: "actions",
      width: 64,
      align: "right",
      render: (_, record) => (
        <Button size="small" type="text" className="stock-pool-action-btn" onClick={() => openEdit(record)}>
          编辑
        </Button>
      )
    }
  ];

  const hasFilters = Boolean(statusFilter || followUpOnly || trackFilter !== undefined || keyword.trim());

  return (
    <>
      <DataPanel
        toolbar={
          <>
            <Space size={4} className="toolbar-status-buttons">
              {statusButtons.map((item) => (
                <Button
                  key={item.value || "all"}
                  size="small"
                  className={statusFilter === item.value ? "toolbar-filter-button active" : "toolbar-filter-button"}
                  onClick={() => setStatusFilter(item.value)}
                >
                  <CountLabel label={item.label} count={item.count} />
                </Button>
              ))}
            </Space>
            {archivedView ? null : (
              <>
                <div className="data-panel-toolbar-divider" />
                <Button
                  size="small"
                  className={
                    followUpOnly
                      ? "toolbar-filter-button active"
                      : followUpCount === 0
                        ? "toolbar-filter-button is-zero"
                        : "toolbar-filter-button"
                  }
                  onClick={() => setFollowUpOnly((value) => !value)}
                >
                  <CountLabel label="待研究财报" count={followUpCount} />
                </Button>
              </>
            )}
            <div className="data-panel-toolbar-spacer" />
            <Space size={8} wrap className="stock-pool-toolbar-actions">
              <Select
                size="small"
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder="全部赛道"
                value={trackFilter}
                onChange={(value) => setTrackFilter(value)}
                options={trackFilterOptions}
                loading={tracks.loading}
                style={{ width: 148 }}
              />
              <Input
                size="small"
                allowClear
                prefix={<SearchOutlined />}
                placeholder="搜索名称 / 代码"
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                style={{ width: 164 }}
              />
              <Button size="small" type="primary" onClick={openCreate}>
                加入标的
              </Button>
            </Space>
          </>
        }
      >
        <Table
          rowKey="id"
          size="small"
          className="stock-pool-table"
          loading={pool.loading}
          dataSource={rows}
          columns={columns}
          scroll={{ x: 900 }}
          pagination={{ defaultPageSize: 20, showSizeChanger: true, pageSizeOptions: [20, 50, 100] }}
          locale={{
            emptyText: (
              <EmptyAction
                description={
                  archivedView && !pool.data.length
                    ? "暂无归档标的"
                    : hasFilters
                      ? "没有匹配的标的"
                      : "暂无标的池数据"
                }
              />
            )
          }}
        />
      </DataPanel>

      <Modal
        title={editing ? "编辑标的" : "加入标的池"}
        open={open}
        confirmLoading={submitting}
        onCancel={closeModal}
        onOk={() => void submit()}
        destroyOnHidden
        forceRender
      >
        <Form form={form} layout="vertical" preserve={false}>
          <Form.Item name="stock_id" label="标的" rules={[{ required: true, message: "请选择标的" }]}>
            <Select
              showSearch
              filterOption={false}
              disabled={Boolean(editing)}
              placeholder="搜索股票代码 / 名称 / 拼音"
              options={selectStockOptions}
              loading={stockSearchLoading}
              onSearch={(value) => void searchStockOptions(value)}
              notFoundContent={stockSearchLoading ? "搜索中" : "请输入关键词搜索"}
            />
          </Form.Item>
          <Form.Item name="status" label="状态" rules={[{ required: true, message: "请选择状态" }]}>
            <Select options={poolStatusOptions} />
          </Form.Item>
          <Form.Item name="track_ids" label="绑定赛道">
            <Select
              mode="multiple"
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="选择一个或多个赛道"
              options={trackOptions}
              loading={tracks.loading}
            />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
