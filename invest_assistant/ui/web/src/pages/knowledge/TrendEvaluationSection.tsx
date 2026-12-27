import { EditOutlined, InfoCircleOutlined, ReloadOutlined, SearchOutlined } from "@ant-design/icons";
import { Alert, Button, Divider, Empty, Input, Segmented, Select, Space, Spin, Table, Tag, Tooltip } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { SortOrder } from "antd/es/table/interface";
import ReactECharts from "echarts-for-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { apiErrorDetail } from "../../api/client";
import { listKnowledgeResearchers, type KnowledgeResearcher } from "../../api/knowledge";
import { getTrendEvaluation } from "../../api/stockAnalysis";
import { useLiuliTheme } from "../../app/theme";
import { CountLabel } from "../../components/common/CountLabel";
import { DataPanel } from "../../components/common/DataPanel";
import { useAsyncData } from "../../hooks/useAsyncData";
import type { TrendEvaluationItem, TrendEvaluationRead } from "../../types/api";
import { StatusTag } from "../stock-analysis/sections/shared";
import { suggestedGroupLabel, TREND_LEVELS, trendLevelTone } from "../stock-analysis/trendPresentation";
import { ResearcherEditModal } from "./ResearcherEditModal";
import {
  buildCumulativeLineOption,
  buildWeeklyBarOption,
  compareNullableNumber,
  countDrillBuckets,
  describeLevelShift,
  filterDrillItems,
  findRevisionWeekKey,
  formatExcessPct,
  formatRatePct,
  formatShortDate,
  formatSignedPct,
  formatWeekLabel,
  groupExcess,
  groupReturn,
  levelAvgWeeklyExcess,
  levelCumulative,
  levelCumulativeExcess,
  matrixCellHeatBg,
  pickSummaryKpis,
  pnlTone,
  poolStatusRank,
  SMALL_SAMPLE_THRESHOLD,
  SMALL_WINDOW_SAMPLES,
  SMALL_WINDOW_WEEKS,
  snapshotAgeDays,
  sortDrillItemsDefault,
  STALE_SNAPSHOT_DAYS,
  trendLevelRank,
  weekSpread,
  type EvalChartMode,
  type EvalDrillFilter,
  type EvalMetric
} from "./trendEvaluationModel";
import "./trendEvaluation.css";

type DrillSortState = {
  columnKey: string | null;
  order: SortOrder;
};

const ALL_RESEARCHERS = "__all__";
const DEFAULT_VALIDITY_DAYS = 28;

const WINDOW_OPTIONS = [
  { label: "近4周", value: 4 },
  { label: "近8周", value: 8 },
  { label: "近12周", value: 12 },
  { label: "近24周", value: 24 }
];

function levelTagColor(level?: string | null): string {
  const tone = trendLevelTone(level);
  if (tone === "strong") return "blue";
  if (tone === "medium") return "gold";
  return "default";
}

function pnlClassName(value?: number | null): string {
  const tone = pnlTone(value);
  if (tone === "up") return "trend-eval-up";
  if (tone === "down") return "trend-eval-down";
  return "trend-eval-flat";
}

type SummaryTableRow = {
  level: string;
  sampleCount: number;
  weeksWithData?: number;
  ret: number | null;
  excess: number | null;
  avgWeeklyExcess?: number | null;
  beatText: string;
  smallSample: boolean;
  empty: boolean;
};

export function TrendEvaluationSection() {
  const { resolvedMode } = useLiuliTheme();
  const [selectedCode, setSelectedCode] = useState<string>(ALL_RESEARCHERS);
  const [weeksWindow, setWeeksWindow] = useState<number>(8);
  const [metric, setMetric] = useState<EvalMetric>("mean");
  const [chartMode, setChartMode] = useState<EvalChartMode>("bar");
  const [activeWeekKey, setActiveWeekKey] = useState<string | null>(null);
  const [selectedLevel, setSelectedLevel] = useState<string | null>(null);
  const [drillFilter, setDrillFilter] = useState<EvalDrillFilter>("all");
  const [drillQuery, setDrillQuery] = useState<string>("");
  const [drillSort, setDrillSort] = useState<DrillSortState>({ columnKey: null, order: null });
  const [drillPage, setDrillPage] = useState<number>(1);
  const [drillPageSize, setDrillPageSize] = useState<number>(10);
  const [selectedStockId, setSelectedStockId] = useState<number | null>(null);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const autoPickedRef = useRef(false);

  const researchers = useAsyncData(useCallback(listKnowledgeResearchers, []), [] as KnowledgeResearcher[]);

  const loader = useCallback(
    () =>
      getTrendEvaluation({
        researcher_code: selectedCode === ALL_RESEARCHERS ? undefined : selectedCode,
        weeks: weeksWindow,
        validity_days: DEFAULT_VALIDITY_DAYS
      }),
    [selectedCode, weeksWindow]
  );
  const evaluation = useAsyncData<TrendEvaluationRead | null>(loader, null);
  const data = evaluation.data;

  useEffect(() => {
    if (autoPickedRef.current || !data) return;
    autoPickedRef.current = true;
    const preferred =
      data.researcher_options.find((opt) => opt.researcher_code === "trend_001" && opt.snapshot_count > 0) ||
      data.researcher_options.find((opt) => opt.snapshot_count > 0);
    if (preferred && selectedCode === ALL_RESEARCHERS) {
      setSelectedCode(preferred.researcher_code);
    }
  }, [data, selectedCode]);

  const weeks = data?.weeks ?? [];

  useEffect(() => {
    if (!weeks.length) {
      setActiveWeekKey(null);
      return;
    }
    if (!activeWeekKey || !weeks.some((w) => w.week_key === activeWeekKey)) {
      setActiveWeekKey(weeks[weeks.length - 1].week_key);
    }
  }, [weeks, activeWeekKey]);

  const activeWeek = useMemo(
    () => weeks.find((w) => w.week_key === activeWeekKey) ?? weeks[weeks.length - 1] ?? null,
    [weeks, activeWeekKey]
  );

  const editableResearcher = useMemo(() => {
    const code = selectedCode === ALL_RESEARCHERS ? null : selectedCode;
    if (!code) return null;
    return researchers.data.find((item) => item.researcher_code === code) ?? null;
  }, [researchers.data, selectedCode]);

  const researcherSelectOptions = useMemo(() => {
    const options = [{ value: ALL_RESEARCHERS, label: "全部趋势研究员" }];
    for (const item of data?.researcher_options ?? []) {
      options.push({
        value: item.researcher_code,
        label: `${item.researcher_code} · ${item.display_name} (${item.snapshot_count})`
      });
    }
    return options;
  }, [data?.researcher_options]);

  const kpis = useMemo(() => (data ? pickSummaryKpis(data.summary, metric) : null), [data, metric]);

  const revisionWeekKey = useMemo(
    () => (data ? findRevisionWeekKey(data.weeks, data.researcher_updated_at) : null),
    [data]
  );

  const revisionDateLabel = data?.researcher_updated_at ? data.researcher_updated_at.slice(0, 10) : null;

  const matrixWeeks = useMemo(() => [...weeks].reverse(), [weeks]);

  const emptyLevels = useMemo(() => {
    const set = new Set<string>();
    for (const row of data?.summary.levels ?? []) {
      if (row.total_samples === 0) set.add(row.level);
    }
    return set;
  }, [data?.summary.levels]);

  const summaryRows = useMemo<SummaryTableRow[]>(() => {
    if (!data) return [];
    if (chartMode === "bar" && activeWeek) {
      return activeWeek.groups.map((group) => {
        const beatRate =
          activeWeek.benchmark_return !== null && activeWeek.benchmark_return !== undefined && group.count > 0
            ? `${Math.round((group.beat_benchmark_count / group.count) * 100)}% (${group.beat_benchmark_count}/${group.count})`
            : "—";
        return {
          level: group.level,
          sampleCount: group.count,
          ret: groupReturn(group, metric),
          excess: groupExcess(group, metric),
          beatText: beatRate,
          smallSample: group.count > 0 && group.count < SMALL_SAMPLE_THRESHOLD,
          empty: group.count === 0
        };
      });
    }
    return data.summary.levels.map((row) => ({
      level: row.level,
      sampleCount: row.total_samples,
      weeksWithData: row.weeks_with_data,
      ret: levelCumulative(row, metric),
      excess: levelCumulativeExcess(row, metric),
      avgWeeklyExcess: levelAvgWeeklyExcess(row, metric),
      beatText: formatRatePct(row.beat_benchmark_rate),
      smallSample:
        row.total_samples > 0 &&
        (row.total_samples < SMALL_WINDOW_SAMPLES || row.weeks_with_data < SMALL_WINDOW_WEEKS),
      empty: row.total_samples === 0
    }));
  }, [data, chartMode, activeWeek, metric]);

  const drillCounts = useMemo(
    () =>
      activeWeek
        ? countDrillBuckets(activeWeek.items, selectedLevel, drillQuery)
        : { all: 0, upgraded: 0, downgraded: 0 },
    [activeWeek, selectedLevel, drillQuery]
  );

  const filteredItems = useMemo(
    () =>
      activeWeek
        ? sortDrillItemsDefault(filterDrillItems(activeWeek.items, selectedLevel, drillFilter, drillQuery), drillFilter)
        : [],
    [activeWeek, selectedLevel, drillFilter, drillQuery]
  );

  useEffect(() => {
    setDrillPage(1);
  }, [activeWeek?.week_key, selectedLevel, drillFilter, drillQuery, selectedCode]);

  function handleDrillFilterChange(next: EvalDrillFilter) {
    setDrillFilter(next);
    setDrillSort({ columnKey: null, order: null });
  }

  useEffect(() => {
    if (!filteredItems.length) {
      setSelectedStockId(null);
      return;
    }
    if (!selectedStockId || !filteredItems.some((item) => item.stock_id === selectedStockId)) {
      setSelectedStockId(filteredItems[0].stock_id);
    }
  }, [filteredItems, selectedStockId]);

  const inspectedItem = useMemo(
    () => filteredItems.find((item) => item.stock_id === selectedStockId) ?? filteredItems[0] ?? null,
    [filteredItems, selectedStockId]
  );

  const barOption = useMemo(
    () => (activeWeek ? buildWeeklyBarOption(activeWeek, metric, selectedLevel, resolvedMode) : null),
    [activeWeek, metric, selectedLevel, resolvedMode]
  );

  const curveOption = useMemo(
    () => (data && data.weeks.length > 0 ? buildCumulativeLineOption(data, metric, selectedLevel, resolvedMode) : null),
    [data, metric, selectedLevel, resolvedMode]
  );

  const barEvents = useMemo(
    () => ({
      click: (params: { data?: { level?: string } }) => {
        const clicked = params?.data?.level;
        if (!clicked) return;
        setSelectedLevel((prev) => (prev === clicked ? null : clicked));
      }
    }),
    []
  );

  const summaryColumns: ColumnsType<SummaryTableRow> =
    chartMode === "bar"
      ? [
          {
            title: "等级",
            dataIndex: "level",
            width: 58,
            render: (value: string) => <Tag color={levelTagColor(value)}>{value}</Tag>
          },
          {
            title: "样本",
            dataIndex: "sampleCount",
            align: "right",
            width: 68,
            render: (value: number, row) => (
              <span>
                {value}
                {row.smallSample && (
                  <Tooltip title={`样本少于 ${SMALL_SAMPLE_THRESHOLD} 只`}>
                    <span className="trend-eval-small-flag">!</span>
                  </Tooltip>
                )}
              </span>
            )
          },
          {
            title: "周收益",
            dataIndex: "ret",
            align: "right",
            render: (value: number | null) => <strong className={pnlClassName(value)}>{formatSignedPct(value)}</strong>
          },
          {
            title: "超额300",
            dataIndex: "excess",
            align: "right",
            render: (value: number | null) => <span className={pnlClassName(value)}>{formatExcessPct(value)}</span>
          },
          {
            title: "跑赢300",
            dataIndex: "beatText",
            align: "right",
            width: 102
          }
        ]
      : [
          {
            title: "等级",
            dataIndex: "level",
            width: 56,
            render: (value: string) => <Tag color={levelTagColor(value)}>{value}</Tag>
          },
          {
            title: "样本(周)",
            dataIndex: "sampleCount",
            align: "right",
            width: 90,
            render: (value: number, row) => (
              <span>
                {value}
                {value > 0 && row.weeksWithData !== undefined && (
                  <span className="trend-eval-sample-weeks">({row.weeksWithData}周)</span>
                )}
                {row.smallSample && (
                  <Tooltip title={`样本少于 ${SMALL_WINDOW_SAMPLES} 或不足 ${SMALL_WINDOW_WEEKS} 周`}>
                    <span className="trend-eval-small-flag">!</span>
                  </Tooltip>
                )}
              </span>
            )
          },
          {
            title: "累计收益",
            dataIndex: "ret",
            align: "right",
            render: (value: number | null) => <strong className={pnlClassName(value)}>{formatSignedPct(value)}</strong>
          },
          {
            title: "累计超额",
            dataIndex: "excess",
            align: "right",
            render: (value: number | null) => <span className={pnlClassName(value)}>{formatExcessPct(value)}</span>
          },
          {
            title: "周均超额",
            dataIndex: "avgWeeklyExcess",
            align: "right",
            render: (value?: number | null) => <span className={pnlClassName(value)}>{formatExcessPct(value)}</span>
          },
          {
            title: "跑赢300",
            dataIndex: "beatText",
            align: "right",
            width: 64
          }
        ];

  const drillColumns: ColumnsType<TrendEvaluationItem> = [
    {
      title: "标的",
      key: "stock",
      width: 104,
      render: (_, record) => (
        <Link
          to={`/stock-analysis/stocks/${record.stock_id}`}
          className="trend-eval-stock-link"
          onClick={(e) => e.stopPropagation()}
        >
          <span className="trend-eval-stock-name" title={record.stock_name}>
            {record.stock_name}
          </span>
          <span className="trend-eval-stock-code">{record.stock_code}</span>
        </Link>
      )
    },
    {
      title: "分组",
      key: "pool_status",
      dataIndex: "pool_status",
      width: 88,
      sortOrder: drillSort.columnKey === "pool_status" ? drillSort.order : null,
      sortDirections: ["ascend", "descend"],
      sorter: (a, b, order) =>
        compareNullableNumber(
          poolStatusRank(a.pool_status),
          poolStatusRank(b.pool_status),
          order,
          trendLevelRank(a.trend_level) - trendLevelRank(b.trend_level)
        ),
      render: (value: string | null | undefined, record) => {
        const suggested = record.suggested_group;
        const suggestedText = suggested ? suggestedGroupLabel(suggested) : null;
        const differs = Boolean(suggested && value && suggested !== value);
        const tip = suggestedText
          ? differs
            ? `快照建议分组：${suggestedText}（与当前分组不同）`
            : `快照建议分组：${suggestedText}`
          : undefined;
        const node = value ? (
          <span className={`trend-eval-group-cell${tip ? " has-tip" : ""}`}>
            <StatusTag status={value} />
            {differs && (
              <span className="trend-eval-group-diff" aria-label="与建议分组不同">
                *
              </span>
            )}
          </span>
        ) : (
          <span className="trend-eval-card-sub">—</span>
        );
        return tip ? <Tooltip title={tip}>{node}</Tooltip> : node;
      }
    },
    {
      title: "周初 T",
      key: "trend_level",
      dataIndex: "trend_level",
      align: "center",
      width: 78,
      sortOrder: drillSort.columnKey === "trend_level" ? drillSort.order : null,
      sortDirections: ["ascend", "descend"],
      sorter: (a, b) => trendLevelRank(a.trend_level) - trendLevelRank(b.trend_level),
      render: (value: string) => (
        <Tag color={levelTagColor(value)} className="trend-eval-cell-tag">
          {value}
        </Tag>
      )
    },
    {
      title: "阶段 / 赛道",
      key: "stage_track",
      render: (_, record) => {
        const shortDate = formatShortDate(record.research_date);
        const ageDays = snapshotAgeDays(record.research_date, activeWeek?.snapshot_cutoff);
        const stale = ageDays !== null && ageDays > STALE_SNAPSHOT_DAYS;
        return (
          <div className="trend-eval-stage-cell">
            <div className="trend-eval-stage-main" title={record.stock_stage || undefined}>
              {record.stock_stage || "—"}
            </div>
            <div className="trend-eval-stage-meta">
              {record.main_track && (
                <>
                  <span className="trend-eval-stage-track" title={record.main_track}>
                    {record.main_track}
                  </span>
                  <span aria-hidden="true">·</span>
                </>
              )}
              {stale ? (
                <Tooltip title={`沿用旧快照：${record.research_date}（距周初已 ${ageDays} 天）`}>
                  <span className="trend-eval-stage-date trend-eval-date-stale">{shortDate}</span>
                </Tooltip>
              ) : (
                <span className="trend-eval-stage-date" title={`快照日 ${record.research_date}`}>
                  {shortDate}
                </span>
              )}
            </div>
          </div>
        );
      }
    },
    {
      title: "周涨跌",
      key: "weekly_return",
      dataIndex: "weekly_return",
      align: "right",
      width: 86,
      sortOrder: drillSort.columnKey === "weekly_return" ? drillSort.order : null,
      sortDirections: ["descend", "ascend"],
      sorter: (a, b) => a.weekly_return - b.weekly_return,
      render: (value: number) => <strong className={pnlClassName(value)}>{formatSignedPct(value)}</strong>
    },
    {
      title: "超额300",
      key: "excess_return",
      dataIndex: "excess_return",
      align: "right",
      width: 92,
      sortOrder: drillSort.columnKey === "excess_return" ? drillSort.order : null,
      sortDirections: ["descend", "ascend"],
      sorter: (a, b, order) =>
        compareNullableNumber(a.excess_return, b.excess_return, order, a.weekly_return - b.weekly_return),
      render: (value?: number | null) => <span className={pnlClassName(value)}>{formatExcessPct(value)}</span>
    },
    {
      title: "周后 T",
      key: "next_trend_level",
      dataIndex: "next_trend_level",
      align: "center",
      width: 84,
      sortOrder: drillSort.columnKey === "next_trend_level" ? drillSort.order : null,
      sortDirections: ["ascend", "descend"],
      sorter: (a, b, order) =>
        compareNullableNumber(
          a.next_trend_level ? trendLevelRank(a.next_trend_level) : null,
          b.next_trend_level ? trendLevelRank(b.next_trend_level) : null,
          order,
          trendLevelRank(a.trend_level) - trendLevelRank(b.trend_level)
        ),
      render: (value: string | null | undefined, record) => {
        const shift = describeLevelShift(record.trend_level, value);
        if (shift.direction === "up") {
          return (
            <Tag color="blue" className="trend-eval-cell-tag">
              {shift.label}
            </Tag>
          );
        }
        if (shift.direction === "down") {
          return (
            <Tag color="orange" className="trend-eval-cell-tag">
              {shift.label}
            </Tag>
          );
        }
        return <span className="trend-eval-card-sub">{shift.label}</span>;
      }
    }
  ];

  async function refreshAll() {
    await Promise.all([evaluation.refresh(), researchers.refresh()]);
  }

  return (
    <>
      <DataPanel
        toolbar={
          <>
            <Select
              size="small"
              aria-label="趋势研究员"
              style={{ width: 220 }}
              value={selectedCode}
              options={researcherSelectOptions}
              onChange={(val) => {
                setSelectedCode(val);
                setSelectedLevel(null);
              }}
            />
            <Divider type="vertical" className="trend-eval-toolbar-divider" />
            <Segmented
              size="small"
              value={weeksWindow}
              options={WINDOW_OPTIONS}
              onChange={(val) => setWeeksWindow(Number(val))}
            />
            <Divider type="vertical" className="trend-eval-toolbar-divider" />
            <Segmented
              size="small"
              value={metric}
              options={[
                { label: "等权均值", value: "mean" },
                { label: "中位数", value: "median" }
              ]}
              onChange={(val) => setMetric(val as EvalMetric)}
            />
            <Tooltip
              title="按沪深300交易周划分，每只标的仅采用周初前 4 周（28 天）内已生效的趋势快照与前复权日线计算收益；强趋势组为 T0–T2、弱趋势组为 T4–T5，已排除归档（软删除）标的。"
              placement="bottomLeft"
              styles={{ root: { maxWidth: 380 } }}
            >
              <InfoCircleOutlined className="trend-eval-hint-icon" aria-label="评测口径" />
            </Tooltip>
            <div className="data-panel-toolbar-spacer" />
            {editableResearcher && (
              <Button size="small" icon={<EditOutlined />} onClick={() => setEditModalOpen(true)}>
                编辑 {editableResearcher.researcher_code} Profile
              </Button>
            )}
            <Button size="small" icon={<ReloadOutlined />} loading={evaluation.loading} onClick={() => void refreshAll()}>
              刷新
            </Button>
          </>
        }
      >
        {evaluation.error ? (
          <Alert
            type="error"
            showIcon
            title="趋势效果评测加载失败"
            description={apiErrorDetail(evaluation.error, "请稍后重试")}
            action={<Button size="small" onClick={() => void evaluation.refresh()}>重试</Button>}
          />
        ) : evaluation.loading && !data ? (
          <div className="trend-eval-loading">
            <Spin />
          </div>
        ) : !data || data.weeks.length === 0 ? (
          <div className="trend-eval-card">
            <Empty description="暂无趋势评测数据" />
          </div>
        ) : (
          <Spin spinning={evaluation.loading}>
            <div className="trend-eval">
              {/* 4 个核心评测 KPI */}
              {kpis && (
                <div className="trend-eval-kpis">
                  <div className="trend-eval-kpi">
                    <div className="trend-eval-kpi-label">强趋势累计超额（T0–T2 · 近 {data.summary.weeks_count} 周）</div>
                    <div className={`trend-eval-kpi-value ${pnlClassName(kpis.excessHigh)}`}>
                      {formatExcessPct(kpis.excessHigh)}
                    </div>
                    <div className="trend-eval-kpi-sub">
                      T0–T2 {formatSignedPct(kpis.highCumulative)} · 同期沪深300 {formatSignedPct(kpis.highMatchedBenchmark)}
                      {kpis.highWeeksCount < data.summary.weeks_count ? ` (${kpis.highWeeksCount}周)` : ""}
                    </div>
                  </div>
                  <div className="trend-eval-kpi">
                    <div className="trend-eval-kpi-label">高低分层价差（T0–2 − T4–5）</div>
                    <div className={`trend-eval-kpi-value ${pnlClassName(kpis.spread)}`}>
                      {formatExcessPct(kpis.spread)}
                    </div>
                    <div className="trend-eval-kpi-sub">
                      弱趋势 T4–T5 {formatSignedPct(kpis.lowCumulative)}
                      {kpis.validSpreadWeeks < data.summary.weeks_count ? ` · 共同 ${kpis.validSpreadWeeks} 周` : ""}
                    </div>
                  </div>
                  <div className="trend-eval-kpi">
                    <div className="trend-eval-kpi-label">正向分层周胜率</div>
                    <div className="trend-eval-kpi-value trend-eval-accent">
                      {kpis.validSpreadWeeks > 0 ? `${kpis.positiveSpreadWeeks} / ${kpis.validSpreadWeeks} 周` : "—"}
                    </div>
                    <div className="trend-eval-kpi-sub">
                      {kpis.validSpreadWeeks > 0
                        ? `占比 ${Math.round((kpis.positiveSpreadWeeks / kpis.validSpreadWeeks) * 100)}%`
                        : "—"}
                    </div>
                  </div>
                  <div className="trend-eval-kpi">
                    <div className="trend-eval-kpi-label">样本覆盖</div>
                    <div className="trend-eval-kpi-value">{data.summary.avg_weekly_stocks} 只 / 周</div>
                    <div className="trend-eval-kpi-sub">
                      共 {data.summary.total_samples} 样本 · {formatWeekLabel(weeks[0])} 至 {formatWeekLabel(weeks[weeks.length - 1])}
                    </div>
                  </div>
                </div>
              )}

              {/* 中区双栏：左图（单周柱状 / 多周矩阵 / 累计曲线） + 右分层汇总表 */}
              <div className="trend-eval-grid">
                <div className="trend-eval-card">
                  <div className="trend-eval-card-head">
                    <div>
                      <div className="trend-eval-card-title">
                        {chartMode === "bar" && activeWeek
                          ? `${activeWeek.week_start} 至 ${activeWeek.week_end} 各等级周收益`
                          : chartMode === "matrix"
                            ? `近 ${data.summary.weeks_count} 周 × T0–T5 收益矩阵`
                            : `近 ${data.summary.weeks_count} 周分层累计走势`}
                      </div>
                      {chartMode === "bar" && activeWeek && (
                        <div className="trend-eval-card-sub">
                          快照 ≤ {activeWeek.snapshot_cutoff} · 沪深300 {formatSignedPct(activeWeek.benchmark_return)}
                          {activeWeek.excluded_missing_bar_count > 0 ? ` · 缺日线 ${activeWeek.excluded_missing_bar_count} 只` : ""}
                        </div>
                      )}
                    </div>
                    <Segmented
                      size="small"
                      value={chartMode}
                      options={[
                        { label: "单周对比", value: "bar" },
                        { label: "多周矩阵", value: "matrix" },
                        { label: "累计曲线", value: "curve" }
                      ]}
                      onChange={(val) => setChartMode(val as EvalChartMode)}
                    />
                  </div>

                  {chartMode === "bar" && (
                    <>
                      <div className="trend-eval-weeks">
                        {weeks.map((week) => (
                          <button
                            key={week.week_key}
                            type="button"
                            title={revisionWeekKey === week.week_key ? `Profile 更新于 ${revisionDateLabel ?? ""}` : undefined}
                            className={`trend-eval-week-btn${activeWeek?.week_key === week.week_key ? " is-active" : ""}`}
                            onClick={() => setActiveWeekKey(week.week_key)}
                          >
                            {formatWeekLabel(week)}
                            {revisionWeekKey === week.week_key ? " ★" : ""}
                          </button>
                        ))}
                      </div>
                      {barOption && (
                        <ReactECharts option={barOption} style={{ height: 248 }} notMerge onEvents={barEvents} />
                      )}
                    </>
                  )}

                  {chartMode === "matrix" && (
                    <div className="trend-eval-matrix-wrap">
                      <table className="trend-eval-matrix">
                        <thead>
                          <tr>
                            <th>交易周</th>
                            {TREND_LEVELS.map((lv) => (
                              <th key={lv} className={emptyLevels.has(lv) ? "trend-eval-col-empty" : undefined}>
                                {lv}
                              </th>
                            ))}
                            <th>沪深300</th>
                            <th>高−低差</th>
                          </tr>
                        </thead>
                        <tbody>
                          {matrixWeeks.map((week) => {
                            const spread = weekSpread(week, metric);
                            const isSelected = activeWeek?.week_key === week.week_key;
                            return (
                              <tr
                                key={week.week_key}
                                tabIndex={0}
                                className={isSelected ? "is-selected" : undefined}
                                onClick={() => setActiveWeekKey(week.week_key)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" || e.key === " ") {
                                    e.preventDefault();
                                    setActiveWeekKey(week.week_key);
                                  }
                                }}
                              >
                                <td>
                                  {formatWeekLabel(week)}
                                  {revisionWeekKey === week.week_key && (
                                    <Tooltip title={`Profile 更新于 ${revisionDateLabel ?? ""}`}>
                                      <span className="trend-eval-revision-star">★</span>
                                    </Tooltip>
                                  )}
                                </td>
                                {week.groups.map((group) => {
                                  const val = groupReturn(group, metric);
                                  const heatBg = matrixCellHeatBg(val);
                                  const tipText =
                                    group.count > 0
                                      ? `${formatWeekLabel(week)} · ${group.level}（${group.count} 只 · 跑赢300 ${group.beat_benchmark_count}/${group.count}）`
                                      : undefined;
                                  return (
                                    <td
                                      key={group.level}
                                      className={`${pnlClassName(val)}${emptyLevels.has(group.level) ? " trend-eval-col-empty" : ""}`}
                                      style={heatBg ? { background: heatBg } : undefined}
                                    >
                                      {tipText ? (
                                        <Tooltip title={tipText}>
                                          <span>{formatSignedPct(val, 1)}</span>
                                        </Tooltip>
                                      ) : (
                                        formatSignedPct(val, 1)
                                      )}
                                    </td>
                                  );
                                })}
                                <td className="trend-eval-card-sub">{formatSignedPct(week.benchmark_return, 1)}</td>
                                <td className={pnlClassName(spread)}>
                                  <strong>{formatExcessPct(spread, 1)}</strong>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {chartMode === "curve" && curveOption && (
                    <ReactECharts option={curveOption} style={{ height: 276 }} notMerge />
                  )}
                </div>

                <div className="trend-eval-card">
                  <div className="trend-eval-card-head">
                    <div className="trend-eval-card-title">
                      {chartMode === "bar" && activeWeek
                        ? `单周分层统计（${formatWeekLabel(activeWeek)}）`
                        : `近 ${data.summary.weeks_count} 周分层汇总`}
                    </div>
                    {selectedLevel && (
                      <Button size="small" type="link" onClick={() => setSelectedLevel(null)}>
                        清除 {selectedLevel}
                      </Button>
                    )}
                  </div>
                  <Table
                    rowKey="level"
                    size="small"
                    pagination={false}
                    columns={summaryColumns}
                    dataSource={summaryRows}
                    scroll={{ x: 430 }}
                    rowClassName={(record) =>
                      `trend-eval-level-row${selectedLevel === record.level ? " is-selected" : ""}${record.empty ? " trend-eval-level-empty" : ""}`
                    }
                    onRow={(record) => ({
                      onClick: () => setSelectedLevel((prev) => (prev === record.level ? null : record.level))
                    })}
                  />
                </div>
              </div>

              {/* 下钻区：成分股明细与逻辑回放 */}
              {activeWeek && (
                <div className="trend-eval-card">
                  <div className="trend-eval-card-head">
                    <Space size={8} wrap>
                      <span className="trend-eval-card-title">
                        {selectedLevel ? `${selectedLevel} 组成分股` : "成分股明细"}
                      </span>
                      <Tag>{formatWeekLabel(activeWeek)}</Tag>
                      <span className="trend-eval-card-sub">
                        {filteredItems.length} / {activeWeek.total_stocks} 只
                      </span>
                    </Space>
                    <Space size={8} wrap>
                      <Input
                        allowClear
                        size="small"
                        prefix={<SearchOutlined />}
                        placeholder="标的 / 赛道 / 分组"
                        aria-label="搜索成分股"
                        className="trend-eval-drill-search"
                        value={drillQuery}
                        onChange={(e) => setDrillQuery(e.target.value)}
                      />
                      <Segmented
                        size="small"
                        value={drillFilter}
                        options={[
                          { label: <CountLabel label="全部" count={drillCounts.all} />, value: "all" },
                          { label: <CountLabel label="升级" count={drillCounts.upgraded} />, value: "upgraded" },
                          { label: <CountLabel label="降级" count={drillCounts.downgraded} />, value: "downgraded" }
                        ]}
                        onChange={(val) => handleDrillFilterChange(val as EvalDrillFilter)}
                      />
                      {selectedLevel && (
                        <Button size="small" onClick={() => setSelectedLevel(null)}>
                          全等级
                        </Button>
                      )}
                    </Space>
                  </div>

                  <div className="trend-eval-drill-grid">
                    <Table
                      rowKey="stock_id"
                      size="small"
                      columns={drillColumns}
                      dataSource={filteredItems}
                      pagination={{
                        current: drillPage,
                        pageSize: drillPageSize,
                        pageSizeOptions: [10, 20, 50],
                        showSizeChanger: true,
                        hideOnSinglePage: filteredItems.length <= 10,
                        size: "small"
                      }}
                      scroll={{ x: 680 }}
                      onChange={(pag, _filters, sorter, extra) => {
                        const nextSorter = Array.isArray(sorter) ? sorter[0] : sorter;
                        setDrillSort({
                          columnKey: nextSorter?.order ? String(nextSorter.columnKey ?? nextSorter.field ?? "") : null,
                          order: nextSorter?.order ?? null
                        });
                        setDrillPage(extra.action === "sort" ? 1 : (pag.current ?? 1));
                        if (pag.pageSize && pag.pageSize !== drillPageSize) {
                          setDrillPageSize(pag.pageSize);
                        }
                      }}
                      rowClassName={(record) =>
                        `trend-eval-level-row${inspectedItem?.stock_id === record.stock_id ? " is-selected" : ""}`
                      }
                      onRow={(record) => ({
                        onClick: () => setSelectedStockId(record.stock_id)
                      })}
                    />

                    <div className="trend-eval-inspector">
                      {inspectedItem ? (
                        <>
                          <div className="trend-eval-inspector-head">
                            <div>
                              <strong>{inspectedItem.stock_name}</strong>{" "}
                              <span className="trend-eval-card-sub">
                                {inspectedItem.stock_code}
                                {inspectedItem.main_track ? ` · ${inspectedItem.main_track}` : ""}
                              </span>
                            </div>
                            <Tag color={levelTagColor(inspectedItem.trend_level)}>
                              {inspectedItem.trend_level}
                              {inspectedItem.next_trend_level && inspectedItem.next_trend_level !== inspectedItem.trend_level
                                ? ` → ${inspectedItem.next_trend_level}`
                                : ""}
                            </Tag>
                          </div>
                          <div className="trend-eval-inspector-metrics">
                            <div className="trend-eval-inspector-box">
                              <div className="trend-eval-inspector-block-label">周初快照 / 阶段</div>
                              <div>
                                {inspectedItem.research_date}
                                {inspectedItem.stock_stage ? ` · ${inspectedItem.stock_stage}` : ""}
                                {inspectedItem.suggested_group ? ` · 建议${suggestedGroupLabel(inspectedItem.suggested_group)}` : ""}
                              </div>
                            </div>
                            <div className="trend-eval-inspector-box">
                              <div className="trend-eval-inspector-block-label">周涨跌 / 超额300</div>
                              <div>
                                <strong className={pnlClassName(inspectedItem.weekly_return)}>
                                  {formatSignedPct(inspectedItem.weekly_return)}
                                </strong>{" "}
                                <span className={pnlClassName(inspectedItem.excess_return)}>
                                  ({formatExcessPct(inspectedItem.excess_return)})
                                </span>
                              </div>
                            </div>
                          </div>
                          {inspectedItem.company_position && (
                            <div>
                              <div className="trend-eval-inspector-block-label">公司地位</div>
                              <div className="trend-eval-inspector-text">{inspectedItem.company_position}</div>
                            </div>
                          )}
                          <div>
                            <div className="trend-eval-inspector-block-label">当时核心逻辑</div>
                            <div className="trend-eval-inspector-text">{inspectedItem.core_logic || "—"}</div>
                          </div>
                          <div>
                            <div className="trend-eval-inspector-block-label">当时提示风险</div>
                            <div className="trend-eval-inspector-text">{inspectedItem.primary_risk || "—"}</div>
                          </div>
                        </>
                      ) : (
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="无匹配样本" />
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </Spin>
        )}
      </DataPanel>

      <ResearcherEditModal
        open={editModalOpen}
        researcher={editableResearcher}
        onClose={() => setEditModalOpen(false)}
        onSaved={refreshAll}
      />
    </>
  );
}
