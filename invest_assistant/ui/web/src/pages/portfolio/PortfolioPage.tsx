import { DownOutlined, EllipsisOutlined, ReloadOutlined } from "@ant-design/icons";
import { Button, Divider, Dropdown, Form, Input, InputNumber, Modal, Select, Space, Switch, Table, Tag, Tooltip, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useCallback, useEffect, useMemo, useState } from "react";
import { moduleTabs } from "../../app/navigation";
import {
  createPortfolio,
  createPortfolioCashFlow,
  deletePortfolio,
  deletePosition,
  getPortfolioDashboard,
  getPortfolioOverview,
  listAdjustAdviceCandidates,
  listPortfolioCashFlows,
  listPortfolioPositionChanges,
  listPortfolioValueSnapshots,
  listPortfolios,
  refreshAllPortfolioQuotes,
  recordPortfolioTrade,
  refreshPortfolioQuotes,
  updatePortfolio
} from "../../api/portfolio";
import { searchStocks } from "../../api/stocks";
import { EmptyAction } from "../../components/common/EmptyAction";
import { CountLabel } from "../../components/common/CountLabel";
import { PageHeader } from "../../components/common/PageHeader";
import { WorkbenchCard } from "../../components/common/WorkbenchCard";
import { ModuleTabs } from "../../components/layout/ModuleTabs";
import { useAsyncData } from "../../hooks/useAsyncData";
import { PerformanceReview, type ReviewPeriod } from "./PerformanceReview";
import { AllocationPieCard, PortfolioValueCurveCard } from "./PortfolioOverviewCharts";
import { PortfolioScopeBar } from "./PortfolioScopeBar";
import { invalidateTradeReviewCache, TradeReview } from "./TradeReview";
import { formatPercent, pnlColor } from "./portfolioFormat";
import { formatSignedPct } from "./performanceReviewModel";
import { formatMoney, formatSignedMoney, overviewRatios, snapshotRequestDays, type SnapshotRangeKey } from "./portfolioOverviewChartModel";
import { findLatestQuoteTime, formatCompactQuoteTime, isQuoteStale, summarizePositions } from "./positionTableModel";
import { PositionChangeEditModal } from "./PositionChangeEditModal";
import { adviceCandidateLabel, reasonTypeLabels, reasonTypeOptions } from "./positionChangeLabels";
import type {
  AdjustAdviceCandidate,
  Portfolio,
  PortfolioCashFlow,
  PortfolioDashboard,
  PortfolioOverview,
  PortfolioPosition,
  PortfolioPositionChange,
  PortfolioValueSnapshot,
  PositionChangeReasonType,
  Stock
} from "../../types/api";

type PortfolioFormValue = {
  name: string;
  base_currency?: string;
};

type PositionFormValue = {
  portfolio_id?: number;
  stock_id: number;
  quantity: number;
  change_date?: string;
  change_note?: string;
  change_price?: number | null;
  change_reason_type?: PositionChangeReasonType;
  change_advice_item_id?: number;
  change_sync_cash?: boolean;
};

type TradesView = "changes" | "cash";

type CashFlowFormValue = {
  portfolio_id?: number;
  flow_type: string;
  amount: number;
  flow_date?: string;
  note?: string;
};

const flowTypeLabels: Record<string, string> = {
  deposit: "入金",
  withdraw: "出金",
  adjustment: "现金校准",
  dividend: "分红",
  interest: "利息",
  trade: "调仓"
};

/** 股数是整数，不套金额的两位小数格式 */
function formatShares(value?: number | null) {
  if (value === null || value === undefined) return "-";
  return value.toLocaleString("zh-CN", { maximumFractionDigits: 2 });
}

/** 记录时间只到分钟，作为次要信息 */
function formatRecordTime(value?: string | null) {
  if (!value) return "-";
  return value.replace("T", " ").slice(0, 16);
}

/**
 * 资金流水金额的显示：入金、分红、利息为 +，出金为 −，调仓按存储的符号（买入为负）；
 * 现金校准记的是校准后的余额而不是变动额，写成"= 余额"，不和变动额混看。
 */
function flowAmountText(record: PortfolioCashFlow) {
  if (record.flow_type === "adjustment") return `= ${formatMoney(record.amount)}`;
  const signed = record.flow_type === "withdraw" ? -Math.abs(record.amount) : record.flow_type === "trade" ? record.amount : Math.abs(record.amount);
  return `${signed > 0 ? "+" : signed < 0 ? "−" : ""}${formatMoney(Math.abs(signed))}`;
}

function flowAmountColor(record: PortfolioCashFlow) {
  if (record.flow_type === "withdraw") return "var(--ll-down)";
  if (record.flow_type === "adjustment") return undefined;
  // 调仓同步的现金流水带符号：买入扣现金为负，卖出回笼现金为正
  if (record.flow_type === "trade" && record.amount < 0) return "var(--ll-down)";
  return "var(--ll-up)";
}

function todayText() {
  return new Date().toISOString().slice(0, 10);
}

export function PortfolioPage() {
  const [activeTab, setActiveTab] = useState("portfolios");
  const [overviewPortfolioId, setOverviewPortfolioId] = useState<number | null>(null);
  const [snapshotRange, setSnapshotRange] = useState<SnapshotRangeKey>("6m");
  const [selectedPortfolioId, setSelectedPortfolioId] = useState<number | null>(null);
  const [reviewPortfolioId, setReviewPortfolioId] = useState<number | null>(null);
  const [reviewPeriod, setReviewPeriod] = useState<ReviewPeriod>("year");
  const [tradesView, setTradesView] = useState<TradesView>("changes");
  const [portfolioModalOpen, setPortfolioModalOpen] = useState(false);
  const [editingPortfolio, setEditingPortfolio] = useState<Portfolio | null>(null);
  const [positionModalOpen, setPositionModalOpen] = useState(false);
  const [editingPosition, setEditingPosition] = useState<PortfolioPosition | null>(null);
  const [cashFlowModalOpen, setCashFlowModalOpen] = useState(false);
  const [editingChange, setEditingChange] = useState<PortfolioPositionChange | null>(null);
  const [stockOptions, setStockOptions] = useState<{ value: number; label: string; searchText: string }[]>([]);
  const [saving, setSaving] = useState(false);
  const [portfolioForm] = Form.useForm<PortfolioFormValue>();
  const [positionForm] = Form.useForm<PositionFormValue>();
  const [adviceCandidates, setAdviceCandidates] = useState<AdjustAdviceCandidate[]>([]);
  const watchedStockId = Form.useWatch("stock_id", positionForm);
  const watchedChangeDate = Form.useWatch("change_date", positionForm);
  const watchedReasonType = Form.useWatch("change_reason_type", positionForm);
  const watchedPositionPortfolioId = Form.useWatch("portfolio_id", positionForm);
  const watchedQuantity = Form.useWatch("quantity", positionForm);
  const [cashFlowForm] = Form.useForm<CashFlowFormValue>();

  const portfolios = useAsyncData(useCallback(listPortfolios, []), []);
  const overview = useAsyncData<PortfolioOverview | null>(
    useCallback(() => getPortfolioOverview(overviewPortfolioId), [overviewPortfolioId]),
    null
  );
  const snapshotDays = snapshotRequestDays(snapshotRange);
  const snapshots = useAsyncData<PortfolioValueSnapshot[]>(
    useCallback(() => listPortfolioValueSnapshots(overviewPortfolioId, snapshotDays), [overviewPortfolioId, snapshotDays]),
    []
  );
  // 实盘持仓与调仓记录共用：null 表示所有组合
  const dashboard = useAsyncData<PortfolioDashboard | null>(
    useCallback(() => getPortfolioDashboard(selectedPortfolioId), [selectedPortfolioId]),
    null
  );
  const cashFlows = useAsyncData<PortfolioCashFlow[]>(
    useCallback(() => listPortfolioCashFlows(selectedPortfolioId), [selectedPortfolioId]),
    []
  );
  const positionChanges = useAsyncData<PortfolioPositionChange[]>(
    useCallback(() => listPortfolioPositionChanges(selectedPortfolioId), [selectedPortfolioId]),
    []
  );

  useEffect(() => {
    if (!positionModalOpen || watchedReasonType !== "ai_advice" || !watchedStockId) {
      setAdviceCandidates([]);
      return;
    }
    const changeDate = /^\d{4}-\d{2}-\d{2}$/.test(watchedChangeDate || "") ? watchedChangeDate : null;
    let cancelled = false;
    const portfolioId = editingPosition?.portfolio_id ?? watchedPositionPortfolioId ?? selectedPortfolioId;
    listAdjustAdviceCandidates(watchedStockId, changeDate, portfolioId).then((rows) => {
      if (!cancelled) setAdviceCandidates(rows);
    });
    return () => {
      cancelled = true;
    };
  }, [positionModalOpen, watchedReasonType, watchedStockId, watchedChangeDate, watchedPositionPortfolioId, editingPosition, selectedPortfolioId]);

  const selectedPortfolio = useMemo(
    () => portfolios.data.find((item) => item.id === selectedPortfolioId) ?? null,
    [portfolios.data, selectedPortfolioId]
  );
  const portfolioNames = useMemo(() => new Map(portfolios.data.map((item) => [item.id, item.name])), [portfolios.data]);
  // 组合切换条的选项；"所有组合"由切换条自己补在最前
  const portfolioOptions = useMemo(() => portfolios.data.map((item) => ({ value: item.id, label: item.name })), [portfolios.data]);

  async function reloadAll(nextPortfolioId?: number | null) {
    invalidateTradeReviewCache();
    await portfolios.refresh();
    if (nextPortfolioId !== undefined) {
      setSelectedPortfolioId(nextPortfolioId);
    }
    await Promise.all([overview.refresh(), snapshots.refresh(), dashboard.refresh(), cashFlows.refresh(), positionChanges.refresh()]);
  }

  function openCreatePortfolio() {
    setEditingPortfolio(null);
    portfolioForm.setFieldsValue({ name: "", base_currency: "CNY" });
    setPortfolioModalOpen(true);
  }

  function openRenamePortfolio() {
    if (!selectedPortfolio) return;
    setEditingPortfolio(selectedPortfolio);
    portfolioForm.setFieldsValue({ name: selectedPortfolio.name, base_currency: selectedPortfolio.base_currency || "CNY" });
    setPortfolioModalOpen(true);
  }

  async function submitPortfolio() {
    const values = await portfolioForm.validateFields();
    setSaving(true);
    try {
      const saved = editingPortfolio
        ? await updatePortfolio(editingPortfolio.id, values)
        : await createPortfolio({ name: values.name, base_currency: values.base_currency || "CNY" });
      message.success(editingPortfolio ? "组合已重命名" : "组合已创建");
      setPortfolioModalOpen(false);
      await reloadAll(saved.id);
    } finally {
      setSaving(false);
    }
  }

  async function removePortfolio() {
    if (!selectedPortfolioId) return;
    try {
      await deletePortfolio(selectedPortfolioId);
      invalidateTradeReviewCache();
      message.success("组合已删除");
      setSelectedPortfolioId(null);
      await portfolios.refresh();
    } catch (error) {
      message.error("只能删除没有持仓、分组、现金、流水、快照或复盘的空组合");
    }
  }

  function openCreatePosition() {
    setEditingPosition(null);
    positionForm.resetFields();
    positionForm.setFieldsValue({ change_sync_cash: true });
    setStockOptions([]);
    setPositionModalOpen(true);
  }

  function openEditPosition(record: PortfolioPosition) {
    setEditingPosition(record);
    positionForm.setFieldsValue({ stock_id: record.stock_id, quantity: record.quantity, change_sync_cash: true });
    setStockOptions([{ value: record.stock_id, label: `${record.stock_name || record.stock_code} ${record.stock_code || ""}`.trim(), searchText: `${record.stock_name || ""} ${record.stock_code || ""}` }]);
    setPositionModalOpen(true);
  }

  function openCashFlow(flowType = "deposit") {
    cashFlowForm.setFieldsValue({ portfolio_id: undefined, flow_type: flowType, amount: undefined, flow_date: todayText(), note: "" });
    setCashFlowModalOpen(true);
  }

  async function searchStockOptions(keyword: string) {
    if (!keyword.trim()) {
      setStockOptions([]);
      return;
    }
    const rows = await searchStocks(keyword);
    setStockOptions(
      rows.map((item: Stock) => ({
        value: item.id,
        label: `${item.stock_name || item.name || item.stock_code || item.symbol} ${item.stock_code || item.symbol || ""}`.trim(),
        searchText: [item.stock_name, item.name, item.stock_code, item.symbol, item.name_pinyin, item.name_abbr].filter(Boolean).join(" ")
      }))
    );
  }

  async function submitPosition() {
    const values = await positionForm.validateFields();
    const portfolioId = editingPosition?.portfolio_id ?? selectedPortfolioId ?? values.portfolio_id;
    if (!portfolioId) return;
    setSaving(true);
    try {
      // 表单填的是调整后总数，换算成相对最新持仓的一笔增量调仓；
      // 现有股数现取，不用页面缓存，手机上刚记过的调仓也算得对
      const latest = await getPortfolioDashboard(portfolioId);
      const held = latest.positions.find((item) => item.stock_id === values.stock_id)?.quantity ?? 0;
      const delta = Number(values.quantity) - Number(held);
      if (delta === 0) {
        message.info("股数没有变化");
        return;
      }
      const corporateAction = values.change_reason_type === "corporate_action";
      await recordPortfolioTrade(portfolioId, {
        stock_id: values.stock_id,
        side: Number(values.quantity) === 0 ? "close" : delta > 0 ? "buy" : "sell",
        quantity: Number(values.quantity) === 0 ? null : Math.abs(delta),
        price: corporateAction ? null : values.change_price ?? null,
        trade_date: values.change_date || null,
        reason_type: values.change_reason_type || null,
        advice_item_id: values.change_reason_type === "ai_advice" ? values.change_advice_item_id ?? null : null,
        sync_cash: !corporateAction && Boolean(values.change_sync_cash),
        note: values.change_note || null
      });
      invalidateTradeReviewCache();
      message.success(editingPosition ? "持仓已调整" : "持仓已录入");
      setPositionModalOpen(false);
      await Promise.all([dashboard.refresh(), overview.refresh(), snapshots.refresh(), positionChanges.refresh(), cashFlows.refresh()]);
    } catch (error) {
      const detail = (error as { response?: { data?: { detail?: unknown } } }).response?.data?.detail;
      message.error(typeof detail === "string" ? `保存失败：${detail}` : "保存失败，请重试");
    } finally {
      setSaving(false);
    }
  }

  // 只列与本次加减方向一致的建议：加仓对应增持，减仓和清仓对应减持；方向未定时全列
  const formPortfolioId = editingPosition?.portfolio_id ?? selectedPortfolioId ?? watchedPositionPortfolioId;
  const heldQuantity = dashboard.data?.positions.find((item) => item.portfolio_id === formPortfolioId && item.stock_id === watchedStockId)?.quantity ?? 0;
  const adviceDirection = watchedQuantity === undefined || watchedQuantity === null || Number(watchedQuantity) === Number(heldQuantity)
    ? null
    : Number(watchedQuantity) > Number(heldQuantity) ? "add" : "reduce";
  const directionalCandidates = adviceDirection ? adviceCandidates.filter((item) => item.action === adviceDirection) : adviceCandidates;

  function selectAdviceCandidate(id?: number) {
    const candidate = adviceCandidates.find((item) => item.id === id);
    if (candidate?.core_logic && !positionForm.getFieldValue("change_note")) {
      positionForm.setFieldsValue({ change_note: candidate.core_logic });
    }
  }

  async function submitCashFlow() {
    const values = await cashFlowForm.validateFields();
    const portfolioId = selectedPortfolioId ?? values.portfolio_id;
    if (!portfolioId) return;
    setSaving(true);
    try {
      await createPortfolioCashFlow(portfolioId, {
        flow_type: values.flow_type,
        amount: values.amount,
        flow_date: values.flow_date,
        note: values.note || null
      });
      message.success("资金流水已记录");
      setCashFlowModalOpen(false);
      await Promise.all([dashboard.refresh(), cashFlows.refresh(), overview.refresh(), snapshots.refresh()]);
    } finally {
      setSaving(false);
    }
  }

  async function removePosition(record: PortfolioPosition) {
    await deletePosition(record.portfolio_id, record.id);
    invalidateTradeReviewCache();
    message.success("持仓已删除");
    await Promise.all([dashboard.refresh(), overview.refresh(), snapshots.refresh(), positionChanges.refresh()]);
  }

  async function refreshQuotes() {
    setSaving(true);
    try {
      const result = selectedPortfolioId ? await refreshPortfolioQuotes(selectedPortfolioId) : await refreshAllPortfolioQuotes();
      message.success(`实时价格已刷新：${result.updated_count} 个标的`);
      if (result.warnings.length) {
        message.warning(`有 ${result.warnings.length} 个标的未取到报价`);
      }
      await Promise.all([dashboard.refresh(), overview.refresh(), snapshots.refresh()]);
    } finally {
      setSaving(false);
    }
  }

  // 占比的分母是总资产（持仓市值 + 现金），与当日涨跌幅口径一致
  const positionsList = dashboard.data?.positions ?? [];
  const positionTotalAssets = Number(dashboard.data?.summary.market_value ?? 0) + Number(dashboard.data?.summary.cash_amount ?? 0);
  const positionSummary = summarizePositions(positionsList, positionTotalAssets);
  // 同一交易日 15:00 后均视为最终收盘价，避免盘后刷新把 15:00 收盘价误标滞后
  const latestQuoteTime = findLatestQuoteTime(positionsList);
  const positionColumns: ColumnsType<PortfolioPosition> = [
    {
      title: "标的",
      dataIndex: "stock_name",
      width: 180,
      render: (value, record) => (
        <span className="review-stock">
          {value || record.stock_code || "-"}
          {record.stock_code && value ? <small>{record.stock_code}</small> : null}
        </span>
      )
    },
    { title: "股数", dataIndex: "quantity", width: 92, align: "right", render: (value) => <span className="tabular-num">{formatShares(value)}</span> },
    {
      title: "现价",
      dataIndex: "current_price",
      width: 92,
      align: "right",
      // 只有非实时行情才标出来，实时行情是常态不必每行写来源
      render: (value: number | null | undefined, record) =>
        value === null || value === undefined ? <Typography.Text type="secondary">-</Typography.Text> : record.price_source && record.price_source.includes("realtime") ? (
          <span className="tabular-num">{formatMoney(value)}</span>
        ) : (
          <Tooltip title={`非实时行情${record.price_source ? `：${record.price_source}` : "：未刷新过行情"}`}>
            <span className="estimated-price tabular-num">{formatMoney(value)}</span>
          </Tooltip>
        )
    },
    {
      title: "市值",
      dataIndex: "market_value",
      width: 122,
      align: "right",
      defaultSortOrder: "descend",
      sorter: (a, b) => Number(a.market_value ?? 0) - Number(b.market_value ?? 0),
      render: (value) => <span className="tabular-num">{formatMoney(value)}</span>
    },
    {
      title: <Tooltip title="市值 / 总资产（持仓市值 + 现金）">占比</Tooltip>,
      key: "weight",
      width: 92,
      align: "right",
      sorter: (a, b) => Number(a.market_value ?? 0) - Number(b.market_value ?? 0),
      render: (_, record) => {
        if (positionTotalAssets <= 0) return "-";
        const mv = Number(record.market_value ?? 0);
        const weightPct = (mv / positionTotalAssets) * 100;
        const barPct = positionSummary.maxMarketValue > 0 ? Math.max(4, Math.min(100, (mv / positionSummary.maxMarketValue) * 100)) : 0;
        return (
          <div className="position-weight-cell tabular-num">
            <span>{formatPercent(weightPct)}</span>
            <span className="position-weight-track" aria-hidden="true">
              <span className="position-weight-bar" style={{ width: `${barPct.toFixed(1)}%` }} />
            </span>
          </div>
        );
      }
    },
    {
      title: "当日盈亏",
      dataIndex: "day_pnl",
      width: 112,
      align: "right",
      sorter: (a, b) => Number(a.day_pnl ?? 0) - Number(b.day_pnl ?? 0),
      render: (value?: number | null) => <span className="tabular-num" style={{ color: pnlColor(value) }}>{formatSignedMoney(value)}</span>
    },
    {
      title: "当日涨跌幅",
      dataIndex: "day_pct",
      width: 108,
      align: "right",
      sorter: (a, b) => Number(a.day_pct ?? 0) - Number(b.day_pct ?? 0),
      render: (value?: number | null) => <span className="tabular-num" style={{ color: pnlColor(value) }}>{formatSignedPct(value)}</span>
    },
    {
      title: "更新时间",
      dataIndex: "quote_time",
      width: 98,
      align: "right",
      render: (value?: string | null) => {
        const fullTime = formatRecordTime(value);
        const compactTime = formatCompactQuoteTime(value, latestQuoteTime);
        const stale = isQuoteStale(value, latestQuoteTime);
        return (
          <Tooltip title={stale ? `${fullTime} · 行情落后最新报价，可能未刷新到` : fullTime !== "-" ? fullTime : undefined}>
            <span className={stale ? "record-time is-stale" : "record-time"}>{compactTime}</span>
          </Tooltip>
        );
      }
    },
    {
      // 删除持仓是低频的危险操作，收进行尾菜单，不在每行铺一个红字
      title: "操作",
      key: "actions",
      width: 92,
      align: "right",
      render: (_, record) => (
        <Space size={2}>
          <Button size="small" type="link" onClick={() => openEditPosition(record)}>调整</Button>
          <Dropdown
            trigger={["click"]}
            placement="bottomRight"
            menu={{
              items: [{ key: "delete", label: "删除持仓", danger: true }],
              onClick: () => confirmRemovePosition(record)
            }}
          >
            <Button size="small" type="text" aria-label="更多操作" icon={<EllipsisOutlined />} />
          </Dropdown>
        </Space>
      )
    }
  ];

  const cashFlowColumns: ColumnsType<PortfolioCashFlow> = [
    { title: "日期", dataIndex: "flow_date", width: 104 },
    { title: "类型", dataIndex: "flow_type", width: 96, render: (value) => flowTypeLabels[value] || value },
    {
      title: <Tooltip title="现金校准显示的是校准后的余额（= 号），其余为变动额">金额</Tooltip>,
      dataIndex: "amount",
      width: 140,
      align: "right",
      render: (_, record) => <Typography.Text style={{ color: flowAmountColor(record) }}>{flowAmountText(record)}</Typography.Text>
    },
    { title: "备注", dataIndex: "note", ellipsis: true, render: (value) => value || null },
    { title: "记录时间", dataIndex: "created_at", width: 132, render: (value) => <span className="record-time">{formatRecordTime(value)}</span> }
  ];
  // 与调仓复盘的调仓来源表同一套写法：来源用普通文字、增减不上红绿、估算价灰字、关联建议用完整日期
  const positionChangeColumns: ColumnsType<PortfolioPositionChange> = [
    { title: "日期", dataIndex: "change_date", width: 104 },
    {
      title: "标的",
      dataIndex: "stock_name",
      width: 200,
      render: (value, record) => (
        <span className="review-stock">
          {value || record.stock_code || record.stock_id}
          {record.stock_code && value ? <small>{record.stock_code}</small> : null}
        </span>
      )
    },
    { title: "调整前", dataIndex: "quantity_before", width: 88, align: "right", render: formatShares },
    { title: "调整后", dataIndex: "quantity_after", width: 88, align: "right", render: formatShares },
    {
      title: "增减",
      dataIndex: "quantity_delta",
      width: 88,
      align: "right",
      render: (value: number) => `${value > 0 ? "+" : "−"}${formatShares(Math.abs(value))}`
    },
    {
      title: <Tooltip title="灰色为未填成交价、按调仓日收盘价估算">成交价</Tooltip>,
      dataIndex: "price",
      width: 88,
      align: "right",
      render: (value: number | null | undefined, record) =>
        value === null || value === undefined ? <Typography.Text type="secondary">-</Typography.Text> : record.price_source === "estimated" ? (
          <Tooltip title="未填成交价，按调仓日收盘价估算">
            <span className="estimated-price">{formatMoney(value)}</span>
          </Tooltip>
        ) : formatMoney(value)
    },
    {
      title: "来源",
      dataIndex: "reason_type",
      width: 150,
      render: (value: string | null | undefined, row) => row.researcher_name || row.researcher_code || (value ? reasonTypeLabels[value] || value : <Tag>未标注</Tag>)
    },
    {
      title: "关联建议",
      dataIndex: "advice_target_trade_date",
      width: 104,
      render: (value?: string | null) => value ?? <Typography.Text type="secondary">-</Typography.Text>
    },
    {
      title: "调仓理由",
      dataIndex: "note",
      ellipsis: { showTitle: false },
      render: (value?: string | null) => (value ? <Tooltip title={value} placement="topLeft">{value}</Tooltip> : null)
    },
    { title: "记录时间", dataIndex: "created_at", width: 132, render: (value) => <span className="record-time">{formatRecordTime(value)}</span> },
    {
      title: "操作",
      key: "actions",
      width: 64,
      render: (_, record) => <Button size="small" type="link" onClick={() => setEditingChange(record)}>编辑</Button>
    }
  ];

  // 所有组合时在第二列标出每行属于哪个组合
  function withPortfolioColumn<T extends { portfolio_id: number }>(columns: ColumnsType<T>): ColumnsType<T> {
    if (selectedPortfolioId) return columns;
    const portfolioColumn: ColumnsType<T>[number] = {
      title: "组合",
      dataIndex: "portfolio_id",
      width: 108,
      render: (value: number) => <span className="position-portfolio-name">{portfolioNames.get(value) || value}</span>
    };
    return [columns[0], portfolioColumn, ...columns.slice(1)];
  }

  function renderMetrics(summary?: PortfolioOverview["summary"]) {
    const { positionPct, cashPct, netReturnPct } = overviewRatios(summary);
    const balances = [
      { label: "持仓市值", value: summary?.position_market_value, share: "仓位", pct: positionPct, color: "var(--ll-accent)" },
      { label: "现金余额", value: summary?.cash_amount, share: "现金占比", pct: cashPct, color: "#2aa89c" }
    ];
    return (
      <div className="portfolio-summary metric-grid">
        <div className="metric-panel">
          <div className="metric-panel-label">总资产</div>
          <div className="metric-panel-value">{formatMoney(summary?.total_value)}</div>
          <div className="metric-panel-sub">
            当日盈亏
            <b style={{ color: pnlColor(summary?.day_pnl) }}>{formatSignedMoney(summary?.day_pnl)}</b>
            {summary?.day_pct != null && <b style={{ color: pnlColor(summary.day_pct) }}>{formatSignedPct(summary.day_pct)}</b>}
          </div>
        </div>
        {balances.map(({ label, value, share, pct, color }) => (
          <div className="metric-panel" key={label}>
            <div className="metric-panel-label">{label}</div>
            <div className="metric-panel-value">{formatMoney(value)}</div>
            <div className="metric-panel-sub">
              {share} <b>{formatPercent(pct)}</b>
              {pct !== null && pct >= 0 && pct <= 100 && (
                <span className="portfolio-share-track" aria-hidden="true">
                  <span style={{ width: `${pct}%`, backgroundColor: color }} />
                </span>
              )}
            </div>
          </div>
        ))}
        <div className="metric-panel">
          <div className="metric-panel-label">年度盈亏</div>
          <div className="metric-panel-value" style={{ color: pnlColor(summary?.year_pnl) }}>{formatSignedMoney(summary?.year_pnl)}</div>
          <Tooltip title="年度盈亏 ÷（年初资产 + 年内净入金），未年化">
            <div className="metric-panel-sub">
              净投入收益率 <b style={{ color: pnlColor(netReturnPct) }}>{formatSignedPct(netReturnPct)}</b>
            </div>
          </Tooltip>
        </div>
      </div>
    );
  }

  function renderOverview() {
    const data = overview.data;
    const quoteTime = findLatestQuoteTime(data?.pie_items ?? []);
    return (
      <div className="portfolio-dashboard portfolio-overview">
        <PortfolioScopeBar
          value={overviewPortfolioId}
          options={portfolioOptions}
          onChange={setOverviewPortfolioId}
          extra={(
            <>
              {quoteTime && <time className="record-time" dateTime={quoteTime} title={quoteTime}>行情更新 {quoteTime.slice(5)}</time>}
              <Tooltip title="刷新看板">
                <Button size="small" type="text" aria-label="刷新看板" icon={<ReloadOutlined />} loading={overview.loading || snapshots.loading} onClick={() => Promise.all([overview.refresh(), snapshots.refresh()])} />
              </Tooltip>
            </>
          )}
        />
        {renderMetrics(data?.summary)}
        <div className="portfolio-overview-grid">
          <AllocationPieCard items={data?.pie_items ?? []} />
          <PortfolioValueCurveCard
            rows={snapshots.data}
            range={snapshotRange}
            onRangeChange={setSnapshotRange}
          />
        </div>
      </div>
    );
  }

  function confirmRemovePosition(record: PortfolioPosition) {
    Modal.confirm({
      title: `删除持仓 ${record.stock_name || record.stock_code || ""}？`,
      content: "只删除这条持仓，不会生成调仓记录。",
      okText: "删除",
      okButtonProps: { danger: true },
      cancelText: "取消",
      onOk: () => removePosition(record)
    });
  }

  function confirmRemovePortfolio() {
    Modal.confirm({
      title: `删除组合 ${selectedPortfolio?.name || ""}？`,
      content: "仅空组合可删除。",
      okText: "删除组合",
      okButtonProps: { danger: true },
      cancelText: "取消",
      onOk: removePortfolio
    });
  }

  function renderPositions() {
    if (!portfolios.loading && !portfolios.data.length) {
      return <WorkbenchCard><EmptyAction description="暂无组合，请先新建组合" /></WorkbenchCard>;
    }
    const summary = dashboard.data?.summary;
    const totalAssets = summary ? Number(summary.market_value ?? 0) + Number(summary.cash_amount ?? 0) : null;
    const positions = dashboard.data?.positions ?? [];
    // 顶栏的配置摘要：集中度（前五大、最大单只）和现金比例，分母都是总资产；指标卡只有金额，这里补比例
    const byValue = [...positions].sort((a, b) => Number(b.market_value ?? 0) - Number(a.market_value ?? 0));
    const ratioOf = (value: number) => (totalAssets ? (value / totalAssets) * 100 : null);
    const top5Ratio = ratioOf(byValue.slice(0, 5).reduce((sum, item) => sum + Number(item.market_value ?? 0), 0));
    const largest = byValue[0];
    const largestRatio = largest ? ratioOf(Number(largest.market_value ?? 0)) : null;
    const cashRatio = ratioOf(Number(summary?.cash_amount ?? 0));
    return (
      <div className="portfolio-dashboard">
        <PortfolioScopeBar
          value={selectedPortfolioId}
          options={portfolioOptions}
          onChange={setSelectedPortfolioId}
          extra={(
            <Space size={4}>
              {/* 组合管理收进一个菜单：选"所有组合"时重命名、删除显示为不可用，一眼可辨 */}
              <Dropdown
                trigger={["click"]}
                menu={{
                  items: [
                    { key: "create", label: "新建组合" },
                    { key: "rename", label: "重命名", disabled: !selectedPortfolio },
                    { type: "divider" },
                    { key: "delete", label: "删除组合", danger: true, disabled: !selectedPortfolio }
                  ],
                  onClick: ({ key }) => {
                    if (key === "create") openCreatePortfolio();
                    if (key === "rename") openRenamePortfolio();
                    if (key === "delete") confirmRemovePortfolio();
                  }
                }}
              >
                <Button size="small" type="text">组合管理 <DownOutlined /></Button>
              </Dropdown>
              <Tooltip title={selectedPortfolioId ? "刷新当前组合行情" : "刷新所有组合行情"}>
                <Button size="small" type="text" aria-label="刷新行情" icon={<ReloadOutlined />} onClick={refreshQuotes} loading={saving} />
              </Tooltip>
            </Space>
          )}
        />
        {/* 总资产 = 持仓市值 + 现金；当日盈亏和涨跌幅按总资产算，名称与组合看板一致 */}
        <div className="portfolio-summary metric-grid">
          <div className="metric-panel"><div className="metric-panel-label">总资产</div><div className="metric-panel-value tabular-num">{formatMoney(totalAssets)}</div></div>
          <div className="metric-panel"><div className="metric-panel-label">持仓市值</div><div className="metric-panel-value tabular-num">{formatMoney(summary?.market_value)}</div></div>
          <div className="metric-panel"><div className="metric-panel-label">现金余额</div><div className="metric-panel-value tabular-num">{formatMoney(summary?.cash_amount)}</div></div>
          <div className="metric-panel">
            <div className="metric-panel-label">当日盈亏</div>
            <div className="metric-panel-value tabular-num" style={{ color: pnlColor(summary?.day_pnl) }}>{formatSignedMoney(summary?.day_pnl)}</div>
            <div className="metric-panel-sub tabular-num" style={{ color: pnlColor(summary?.day_pct) }}>{formatSignedPct(summary?.day_pct)}</div>
          </div>
        </div>
        <section className="tabbed-table-panel positions-table-panel">
          <div className="data-panel-toolbar tabbed-table-toolbar">
            <span className="tabbed-table-title">持仓 <b>{positions.length}</b> 只</span>
            {totalAssets ? (
              <span className="positions-brief">
                {/* 不超过五只时"前五大"就是全部持仓，没有信息量，不显示 */}
                {positions.length > 5 && top5Ratio !== null ? <span>前五大 <b>{formatPercent(top5Ratio)}</b></span> : null}
                {largest && largestRatio !== null ? (
                  <span>最大单只 <b>{formatPercent(largestRatio)}</b>（{largest.stock_name || largest.stock_code}）</span>
                ) : null}
                {cashRatio !== null ? <span>现金 <b>{formatPercent(cashRatio)}</b></span> : null}
              </span>
            ) : null}
            {/* 操作平铺不收进下拉；竖线只隔开不同类：持仓操作 | 现金操作，同类之间不加 */}
            <Space size={0} separator={<Divider vertical />} className="tabbed-table-actions">
              <Button size="small" type="text" onClick={openCreatePosition}>新增持仓</Button>
              <Space size={2}>
                <Button size="small" type="text" autoInsertSpace={false} onClick={() => openCashFlow("deposit")}>入金</Button>
                <Button size="small" type="text" autoInsertSpace={false} onClick={() => openCashFlow("withdraw")}>出金</Button>
                <Button size="small" type="text" onClick={() => openCashFlow("adjustment")}>现金校准</Button>
              </Space>
            </Space>
          </div>
          <Table
            rowKey="id"
            size="small"
            className="positions-table"
            loading={dashboard.loading}
            dataSource={positions}
            columns={withPortfolioColumn(positionColumns)}
            showSorterTooltip={false}
            locale={{ emptyText: "暂无实盘持仓，请新增持仓" }}
            pagination={false}
          />
          {positions.length > 0 ? (
            <div className="position-change-footer">
              <div className="position-change-footer-summary tabular-num">
                <span>红盘 <b style={{ color: "var(--ll-up)" }}>{positionSummary.upCount}</b> 只</span>
                <span>绿盘 <b style={{ color: "var(--ll-down)" }}>{positionSummary.downCount}</b> 只</span>
                {positionSummary.flatCount > 0 ? <span>平盘 <b>{positionSummary.flatCount}</b> 只</span> : null}
                <span>
                  持仓合计 <b>{formatMoney(positionSummary.totalMarketValue)}</b>
                  {positionSummary.positionRatioPct !== null ? (
                    <span className="position-change-footer-eval">（仓位 {positionSummary.positionRatioPct.toFixed(2)}%）</span>
                  ) : null}
                </span>
                {positionSummary.totalDayPnl !== null ? (
                  <span>
                    当日盈亏 <b style={{ color: pnlColor(positionSummary.totalDayPnl) }}>{formatSignedMoney(positionSummary.totalDayPnl)}</b>
                  </span>
                ) : null}
              </div>
            </div>
          ) : null}
        </section>
      </div>
    );
  }

  function renderTrades() {
    if (!portfolios.loading && !portfolios.data.length) {
      return <WorkbenchCard><EmptyAction description="暂无组合，请先新建组合" /></WorkbenchCard>;
    }
    const views: { value: TradesView; label: string; count: number }[] = [
      { value: "changes", label: "持仓调整", count: positionChanges.data.length },
      { value: "cash", label: "资金流水", count: cashFlows.data.length }
    ];
    return (
      <div className="portfolio-dashboard">
        <PortfolioScopeBar value={selectedPortfolioId} options={portfolioOptions} onChange={setSelectedPortfolioId} />
        {/* 本页叫调仓记录，持仓调整在前；两张表合成一个框、顶栏切换，与调仓复盘统计区同一写法 */}
        <section className="tabbed-table-panel">
          <div className="data-panel-toolbar tabbed-table-toolbar">
            <Space size={4} className="toolbar-status-buttons">
              {views.map((item) => (
                <Button
                  key={item.value}
                  size="small"
                  className={tradesView === item.value ? "toolbar-filter-button active" : "toolbar-filter-button"}
                  onClick={() => setTradesView(item.value)}
                >
                  <CountLabel label={item.label} count={item.count} />
                </Button>
              ))}
            </Space>
            {tradesView === "cash" ? (
              <Space size={6} className="tabbed-table-actions">
                <Button size="small" autoInsertSpace={false} onClick={() => openCashFlow("deposit")}>入金</Button>
                <Button size="small" autoInsertSpace={false} onClick={() => openCashFlow("withdraw")}>出金</Button>
                <Button size="small" onClick={() => openCashFlow("adjustment")}>现金校准</Button>
              </Space>
            ) : null}
          </div>
          {tradesView === "changes" ? (
            <Table
              rowKey="id"
              size="small"
              loading={positionChanges.loading}
              dataSource={positionChanges.data}
              columns={withPortfolioColumn(positionChangeColumns)}
              locale={{ emptyText: "暂无调仓记录；在实盘持仓页调整股数后会自动留痕" }}
              pagination={{ defaultPageSize: 10, showSizeChanger: false, hideOnSinglePage: true }}
            />
          ) : (
            <Table
              rowKey="id"
              size="small"
              loading={cashFlows.loading}
              dataSource={cashFlows.data}
              columns={withPortfolioColumn(cashFlowColumns)}
              locale={{ emptyText: "暂无资金流水" }}
              pagination={{ defaultPageSize: 10, showSizeChanger: false, hideOnSinglePage: true }}
            />
          )}
        </section>
      </div>
    );
  }

  function renderPerformance() {
    return (
      <PerformanceReview
        portfolioId={reviewPortfolioId}
        portfolioOptions={portfolioOptions}
        onPortfolioChange={setReviewPortfolioId}
        period={reviewPeriod}
        onPeriodChange={setReviewPeriod}
      />
    );
  }

  function renderReview() {
    return (
      <TradeReview
        portfolioId={reviewPortfolioId}
        portfolioOptions={portfolioOptions}
        onPortfolioChange={setReviewPortfolioId}
      />
    );
  }

  function renderContent() {
    if (activeTab === "portfolios") return renderOverview();
    if (activeTab === "performance") return renderPerformance();
    if (activeTab === "positions") return renderPositions();
    if (activeTab === "risk") return renderTrades();
    return renderReview();
  }

  return (
    <>
      <PageHeader title="组合管理" />
      <ModuleTabs activeKey={activeTab} items={moduleTabs.portfolio} onChange={setActiveTab} />
      {renderContent()}
      <Modal title={editingPortfolio ? "重命名组合" : "新建组合"} open={portfolioModalOpen} onCancel={() => setPortfolioModalOpen(false)} onOk={submitPortfolio} confirmLoading={saving} destroyOnClose>
        <Form form={portfolioForm} layout="vertical" initialValues={{ base_currency: "CNY" }}>
          <Form.Item name="name" label="组合名称" rules={[{ required: true, message: "请输入组合名称" }]}>
            <Input placeholder="例如：主实盘" />
          </Form.Item>
          <Form.Item name="base_currency" label="基准货币">
            <Input placeholder="CNY" />
          </Form.Item>
        </Form>
      </Modal>
      <Modal title={editingPosition ? `调整股数 · ${portfolioNames.get(editingPosition.portfolio_id) || ""}` : "新增持仓"} open={positionModalOpen} onCancel={() => setPositionModalOpen(false)} onOk={submitPosition} confirmLoading={saving} destroyOnClose>
        <Form form={positionForm} layout="vertical">
          {!selectedPortfolioId && !editingPosition ? (
            <Form.Item name="portfolio_id" label="组合" rules={[{ required: true, message: "请选择组合" }]}>
              <Select placeholder="请选择组合" options={portfolios.data.map((item) => ({ value: item.id, label: item.name }))} />
            </Form.Item>
          ) : null}
          <Form.Item name="stock_id" label="标的" rules={[{ required: true, message: "请选择标的" }]}>
            <Select
              showSearch
              disabled={Boolean(editingPosition)}
              placeholder="请选择标的"
              filterOption={(input, option) => String(option?.searchText || option?.label || "").toLowerCase().includes(input.toLowerCase())}
              onSearch={searchStockOptions}
              options={stockOptions}
            />
          </Form.Item>
          <Form.Item name="quantity" label="股数" rules={[{ required: true, message: "请输入股数" }]}>
            <InputNumber min={0} precision={2} style={{ width: "100%" }} />
          </Form.Item>
          <Form.Item name="change_date" label="调仓日期" extra="留空按今天记录">
            <Input placeholder="YYYY-MM-DD" />
          </Form.Item>
          <Form.Item
            name="change_price"
            label="调仓价格"
            extra={
              watchedReasonType === "corporate_action"
                ? "公司行为不记价格"
                : `留空按调仓日收盘价估算${editingPosition?.current_price ? `，现价 ${formatMoney(editingPosition.current_price)}` : ""}`
            }
          >
            <InputNumber min={0} precision={3} style={{ width: "100%" }} disabled={watchedReasonType === "corporate_action"} placeholder="实际成交价，选填" />
          </Form.Item>
          {watchedReasonType === "corporate_action" ? null : (
            <Form.Item name="change_sync_cash" label="同步现金" valuePropName="checked" extra="按 变动股数 × 调仓价格 增减现金余额；手续费、税费等误差仍靠现金校准">
              <Switch />
            </Form.Item>
          )}
          <Form.Item name="change_reason_type" label="理由来源">
            <Select allowClear placeholder="选填" options={reasonTypeOptions} />
          </Form.Item>
          {watchedReasonType === "ai_advice" ? (
            <Form.Item name="change_advice_item_id" label="关联微操建议">
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder="选填"
                notFoundContent="暂无匹配建议"
                onChange={selectAdviceCandidate}
                options={directionalCandidates.map((item) => ({
                  value: item.id,
                  disabled: Boolean(item.linked_change),
                  label: adviceCandidateLabel(item)
                }))}
              />
            </Form.Item>
          ) : null}
          <Form.Item name="change_note" label="调仓理由">
            <Input.TextArea rows={3} placeholder="选填" />
          </Form.Item>
        </Form>
      </Modal>
      <PositionChangeEditModal
        change={editingChange}
        portfolioName={editingChange ? portfolioNames.get(editingChange.portfolio_id) : undefined}
        onClose={() => setEditingChange(null)}
        onSaved={() => {
          setEditingChange(null);
          invalidateTradeReviewCache();
          void positionChanges.refresh();
        }}
      />
      <Modal title="记录资金流水" open={cashFlowModalOpen} onCancel={() => setCashFlowModalOpen(false)} onOk={submitCashFlow} confirmLoading={saving} destroyOnClose>
        <Form form={cashFlowForm} layout="vertical">
          {!selectedPortfolioId ? (
            <Form.Item name="portfolio_id" label="组合" rules={[{ required: true, message: "请选择组合" }]}>
              <Select placeholder="请选择组合" options={portfolios.data.map((item) => ({ value: item.id, label: item.name }))} />
            </Form.Item>
          ) : null}
          <Form.Item name="flow_type" label="类型" rules={[{ required: true, message: "请选择类型" }]}>
            <Select
              options={[
                { value: "deposit", label: "入金" },
                { value: "withdraw", label: "出金" },
                { value: "adjustment", label: "现金校准" },
                { value: "dividend", label: "分红" },
                { value: "interest", label: "利息" }
              ]}
            />
          </Form.Item>
          <Form.Item name="amount" label="金额" rules={[{ required: true, message: "请输入金额" }]}>
            <InputNumber min={0} precision={2} style={{ width: "100%" }} />
          </Form.Item>
          <Form.Item name="flow_date" label="日期">
            <Input placeholder="YYYY-MM-DD" />
          </Form.Item>
          <Form.Item name="note" label="备注">
            <Input.TextArea rows={3} />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
