import { ReloadOutlined } from "@ant-design/icons";
import { Button, Divider, Space, Tooltip } from "antd";
import type { EChartsOption } from "echarts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getPortfolioReviewPerformance } from "../../api/portfolio";
import { useLiuliTheme } from "../../app/theme";
import { themeColors } from "../../app/themeColors";
import { ChartCard } from "../../components/charts/ChartCard";
import { chartGridColor } from "../../components/charts/chartTheme";
import { EmptyAction } from "../../components/common/EmptyAction";
import { WorkbenchCard } from "../../components/common/WorkbenchCard";
import { useAsyncData } from "../../hooks/useAsyncData";
import type { PortfolioReviewPerformance } from "../../types/api";
import { PnlCalendar } from "./PnlCalendar";
import { PortfolioScopeBar } from "./PortfolioScopeBar";
import {
  calendarTitleForGranularity,
  findHighlightDateSpan,
  findMaxDrawdownWindow,
  formatCurveAxisDate,
  formatSignedPct
} from "./performanceReviewModel";
import { pnlColor, pnlColorForMode, upColorForMode } from "./portfolioFormat";
import { escapeHtml, formatMoney } from "./portfolioOverviewChartModel";

export type ReviewPeriod = "month" | "year" | "all";

const PERIOD_OPTIONS: { value: ReviewPeriod; label: string }[] = [
  { value: "month", label: "当月" },
  { value: "year", label: "当年" },
  { value: "all", label: "有效记录以来" }
];

const initialReviewPerformance: PortfolioReviewPerformance = {
  scope: "all",
  portfolio_id: null,
  period: "year",
  start_date: "",
  end_date: "",
  portfolio_options: [],
  benchmark: { code: "000300.SH", name: "沪深300" },
  summary: {
    portfolio_return_pct: null,
    benchmark_return_pct: null,
    excess_return_pct: null,
    max_drawdown_pct: null,
    effective_days: 0
  },
  curve_points: [],
  calendar: { granularity: "month", items: [] }
};

type PerformanceReviewProps = {
  portfolioId: number | null;
  portfolioOptions: { value: number; label: string }[];
  onPortfolioChange: (portfolioId: number | null) => void;
  period: ReviewPeriod;
  onPeriodChange: (period: ReviewPeriod) => void;
};

/** 收益分析：组合整体收益与沪深300 对比，联动月历/日历与回撤区间高亮。只在切到本子页时挂载，基准行情随之按需拉取。 */
export function PerformanceReview({ portfolioId, portfolioOptions, onPortfolioChange, period, onPeriodChange }: PerformanceReviewProps) {
  const { resolvedMode } = useLiuliTheme();
  const chartRef = useRef<any>(null);
  const [hoveredCalendarKey, setHoveredCalendarKey] = useState<string | null>(null);
  const [highlightDrawdown, setHighlightDrawdown] = useState(false);

  const performance = useAsyncData<PortfolioReviewPerformance>(
    useCallback(() => getPortfolioReviewPerformance(portfolioId, period), [portfolioId, period]),
    initialReviewPerformance
  );

  useEffect(() => {
    setHoveredCalendarKey(null);
    setHighlightDrawdown(false);
  }, [portfolioId, period]);

  const data = performance.data;
  const summary = data.summary;
  const rows = data.curve_points;
  const benchmarkName = data.benchmark.name || "沪深300";
  const calendarTitle = calendarTitleForGranularity(data.calendar.granularity);
  const drawdownWindow = useMemo(() => findMaxDrawdownWindow(rows), [rows]);
  const calendarSpan = useMemo(
    () => findHighlightDateSpan(rows, hoveredCalendarKey),
    [rows, hoveredCalendarKey]
  );

  const calendarPeriodTag = useMemo(() => {
    const firstKey = data.calendar.items[0]?.key;
    if (!firstKey) return null;
    if (data.calendar.granularity === "day") return firstKey.slice(0, 7);
    if (data.calendar.granularity === "month") return firstKey.slice(0, 4);
    return null;
  }, [data.calendar]);

  const curveFocusBadge = useMemo(() => {
    if (highlightDrawdown && drawdownWindow) {
      return `最大回撤 ${formatCurveAxisDate(drawdownWindow.peakDate, rows)} → ${formatCurveAxisDate(drawdownWindow.troughDate, rows)} (${formatSignedPct(summary.max_drawdown_pct)})`;
    }
    if (hoveredCalendarKey) {
      const matched = data.calendar.items.find((item) => item.key === hoveredCalendarKey);
      if (matched && matched.return_pct !== null && matched.return_pct !== undefined) {
        return `${matched.label} ${formatSignedPct(matched.return_pct)}`;
      }
    }
    return null;
  }, [highlightDrawdown, drawdownWindow, rows, summary.max_drawdown_pct, hoveredCalendarKey, data.calendar.items]);

  const zeroLineColor = resolvedMode === "dark" ? "rgba(255,255,255,0.28)" : "rgba(15,23,42,0.26)";

  // 仅增量合并高亮区间/竖线，避免悬停月历或回撤卡时触发整图重绘与图例状态重置
  useEffect(() => {
    const instance = chartRef.current?.getEchartsInstance?.();
    if (!instance || !rows.length) return;
    const dark = resolvedMode === "dark";
    const colors = themeColors(resolvedMode);
    const markLineData: { name: string; yAxis?: number; xAxis?: string; lineStyle?: Record<string, unknown> }[] = [
      { name: "零轴", yAxis: 0, lineStyle: { color: zeroLineColor, type: "dashed", width: 1.2 } }
    ];
    let markAreaData: [{ xAxis: string; itemStyle?: { color: string } }, { xAxis: string }][] = [];
    if (highlightDrawdown && drawdownWindow) {
      markAreaData = [
        [
          {
            xAxis: drawdownWindow.peakDate,
            itemStyle: { color: dark ? "rgba(52, 211, 153, 0.13)" : "rgba(4, 120, 87, 0.09)" }
          },
          { xAxis: drawdownWindow.troughDate }
        ]
      ];
    } else if (calendarSpan) {
      if (calendarSpan[0] === calendarSpan[1]) {
        markLineData.push({
          name: "选中日期",
          xAxis: calendarSpan[0],
          lineStyle: { color: colors.accent, type: "solid", width: 1.5 }
        });
      } else {
        markAreaData = [
          [
            {
              xAxis: calendarSpan[0],
              itemStyle: { color: dark ? "rgba(68, 147, 248, 0.13)" : "rgba(37, 99, 235, 0.09)" }
            },
            { xAxis: calendarSpan[1] }
          ]
        ];
      }
    }
    instance.setOption({
      series: [
        {
          name: "组合收益率",
          markLine: { silent: true, symbol: "none", label: { show: false }, data: markLineData },
          markArea: { silent: true, data: markAreaData }
        }
      ]
    });
  }, [rows, resolvedMode, zeroLineColor, highlightDrawdown, drawdownWindow, calendarSpan]);

  const reviewLineOption = useMemo<EChartsOption>(() => {
    const dark = resolvedMode === "dark";
    const colors = themeColors(resolvedMode);
    const gridColor = chartGridColor(resolvedMode);
    const refLine = dark ? "rgba(255,255,255,0.22)" : "rgba(15,23,42,0.18)";
    const tooltipShadow = dark ? "rgba(0,0,0,0.45)" : "rgba(15,23,42,0.10)";
    const portColor = upColorForMode(resolvedMode);
    const benchColor = dark ? "#2f7ad0" : "#256abf";
    const excessColor = colors.muted;
    const lastIdx = rows.length - 1;
    const latest = rows[lastIdx];

    const endPoint = (val: number | null | undefined, name: string, color: string, size: number, borderWidth: number) =>
      latest && val !== null && val !== undefined
        ? {
            silent: true,
            symbol: "circle",
            symbolSize: size,
            label: { show: false },
            itemStyle: { color, borderColor: colors.panel, borderWidth },
            data: [{ name, coord: [lastIdx, val] }]
          }
        : undefined;

    return {
      color: [portColor, benchColor, excessColor],
      tooltip: {
        trigger: "axis",
        appendToBody: true,
        confine: true,
        backgroundColor: dark ? colors.panelSubtle : colors.panel,
        borderColor: colors.border,
        borderWidth: 1,
        padding: [10, 12],
        textStyle: { color: colors.text, fontSize: 12 },
        extraCssText: `border-radius:7px;box-shadow:0 6px 20px ${tooltipShadow};`,
        axisPointer: { type: "line", lineStyle: { color: refLine, type: "dashed", width: 1 } },
        formatter: (params: unknown) => {
          const list = (Array.isArray(params) ? params : [params]) as { dataIndex?: number }[];
          const idx = typeof list[0]?.dataIndex === "number" ? list[0].dataIndex : -1;
          const row = rows[idx];
          if (!row) return "";
          const swatch = (color: string, dashed = false) =>
            dashed
              ? `<span style="display:inline-block;width:10px;height:0;border-top:2px dashed ${color};margin-right:8px;vertical-align:middle"></span>`
              : `<span style="display:inline-block;width:10px;height:2px;border-radius:1px;background:${color};margin-right:8px;vertical-align:middle"></span>`;
          const dailyBadge =
            row.daily_return_pct !== null && row.daily_return_pct !== undefined
              ? `<span style="font-weight:600;font-variant-numeric:tabular-nums;color:${pnlColorForMode(resolvedMode, row.daily_return_pct)}">当日 ${formatSignedPct(row.daily_return_pct)}</span>`
              : "";
          const flowRow =
            row.external_flow && Math.abs(row.external_flow) >= 0.01
              ? `<div style="display:flex;align-items:center;line-height:21px"><span style="color:${colors.muted}">出入金</span><span style="margin-left:auto;padding-left:20px;font-weight:600;font-variant-numeric:tabular-nums;color:${colors.text}">${row.external_flow > 0 ? "+" : "−"}¥${formatMoney(Math.abs(row.external_flow))}</span></div>`
              : "";
          return (
            `<div style="min-width:214px">` +
            `<div style="display:flex;justify-content:space-between;align-items:center;gap:16px;margin-bottom:4px">` +
            `<span style="color:${colors.muted};font-variant-numeric:tabular-nums">${escapeHtml(row.date)}</span>${dailyBadge}</div>` +
            `<div style="display:flex;align-items:center;line-height:22px">${swatch(portColor)}<span style="color:${colors.muted}">组合收益率</span><span style="margin-left:auto;padding-left:20px;font-weight:600;font-variant-numeric:tabular-nums;color:${pnlColorForMode(resolvedMode, row.portfolio_return_pct)}">${formatSignedPct(row.portfolio_return_pct)}</span></div>` +
            `<div style="display:flex;align-items:center;line-height:22px">${swatch(benchColor)}<span style="color:${colors.muted}">${escapeHtml(benchmarkName)}</span><span style="margin-left:auto;padding-left:20px;font-weight:600;font-variant-numeric:tabular-nums;color:${pnlColorForMode(resolvedMode, row.benchmark_return_pct)}">${formatSignedPct(row.benchmark_return_pct)}</span></div>` +
            `<div style="display:flex;align-items:center;line-height:22px">${swatch(excessColor, true)}<span style="color:${colors.muted}">超额收益</span><span style="margin-left:auto;padding-left:20px;font-weight:600;font-variant-numeric:tabular-nums;color:${pnlColorForMode(resolvedMode, row.excess_return_pct)}">${formatSignedPct(row.excess_return_pct)}</span></div>` +
            `<div style="margin-top:5px;padding-top:5px;border-top:1px solid ${colors.border}">` +
            `<div style="display:flex;align-items:center;line-height:21px"><span style="color:${colors.muted}">组合总市值</span><span style="margin-left:auto;padding-left:20px;font-variant-numeric:tabular-nums;color:${colors.text2}">¥${formatMoney(row.total_value)}</span></div>` +
            flowRow +
            `</div></div>`
          );
        }
      },
      legend: {
        top: 0,
        left: 0,
        icon: "roundRect",
        itemWidth: 12,
        itemHeight: 3,
        itemGap: 16,
        textStyle: { color: colors.text2, fontSize: 12 }
      },
      grid: { top: 36, left: 8, right: 20, bottom: 6, containLabel: true },
      xAxis: {
        type: "category",
        boundaryGap: false,
        data: rows.map((item) => item.date),
        axisLabel: {
          color: colors.muted,
          fontSize: 11,
          margin: 10,
          hideOverlap: true,
          showMinLabel: true,
          showMaxLabel: true,
          formatter: (value: string) => formatCurveAxisDate(value, rows)
        },
        axisLine: { lineStyle: { color: gridColor } },
        axisTick: { show: false }
      },
      yAxis: {
        type: "value",
        splitNumber: 5,
        axisLabel: {
          color: colors.muted,
          fontSize: 11,
          formatter: (value: number) => `${value > 0 ? `+${value.toFixed(0)}` : value.toFixed(0)}%`
        },
        splitLine: { lineStyle: { color: gridColor } }
      },
      series: [
        {
          name: "组合收益率",
          type: "line",
          smooth: false,
          showSymbol: false,
          symbol: "circle",
          symbolSize: 7,
          lineStyle: { width: 2.2, cap: "round", join: "round" },
          itemStyle: { color: portColor, borderColor: colors.panel, borderWidth: 2 },
          markPoint: endPoint(latest?.portfolio_return_pct, "最新组合收益率", portColor, 7, 2),
          markLine: {
            silent: true,
            symbol: "none",
            label: { show: false },
            data: [{ name: "零轴", yAxis: 0, lineStyle: { color: zeroLineColor, type: "dashed", width: 1.2 } }]
          },
          markArea: { silent: true, data: [] },
          data: rows.map((item) => item.portfolio_return_pct ?? null)
        },
        {
          name: benchmarkName,
          type: "line",
          smooth: false,
          showSymbol: false,
          symbol: "circle",
          symbolSize: 6,
          lineStyle: { width: 1.6, opacity: 0.9, cap: "round", join: "round" },
          itemStyle: { color: benchColor, borderColor: colors.panel, borderWidth: 1.8 },
          markPoint: endPoint(latest?.benchmark_return_pct, "最新基准收益率", benchColor, 6, 1.8),
          data: rows.map((item) => item.benchmark_return_pct ?? null)
        },
        {
          name: "超额收益",
          type: "line",
          smooth: false,
          showSymbol: false,
          symbol: "circle",
          symbolSize: 5,
          lineStyle: { width: 1.4, type: "dashed", cap: "round", join: "round" },
          itemStyle: { color: excessColor, borderColor: colors.panel, borderWidth: 1.5 },
          markPoint: endPoint(latest?.excess_return_pct, "最新超额收益", excessColor, 5, 1.5),
          data: rows.map((item) => item.excess_return_pct ?? null)
        }
      ]
    };
  }, [rows, benchmarkName, resolvedMode, zeroLineColor]);

  const returnMetrics = [
    { label: "组合收益率", value: summary.portfolio_return_pct },
    { label: benchmarkName, value: summary.benchmark_return_pct },
    { label: "超额收益", value: summary.excess_return_pct }
  ];

  return (
    <div className="portfolio-dashboard">
      <PortfolioScopeBar
        value={portfolioId}
        options={portfolioOptions}
        onChange={onPortfolioChange}
        extra={(
          <Space size={8}>
            {data.start_date && data.end_date ? (
              <span className="performance-date-range tabular-num">{data.start_date} ~ {data.end_date}</span>
            ) : null}
            <Tooltip title="刷新收益">
              <Button size="small" type="text" aria-label="刷新收益" icon={<ReloadOutlined />} onClick={() => void performance.refresh()} loading={performance.loading} />
            </Tooltip>
          </Space>
        )}
      >
        <Divider vertical className="portfolio-scope-divider" />
        <Space size={4} className="toolbar-status-buttons" role="group" aria-label="收益统计周期">
          {PERIOD_OPTIONS.map((item) => (
            <Button
              key={item.value}
              size="small"
              className={period === item.value ? "toolbar-filter-button active" : "toolbar-filter-button"}
              onClick={() => onPeriodChange(item.value)}
            >
              {item.label}
            </Button>
          ))}
        </Space>
      </PortfolioScopeBar>
      {performance.error ? (
        <WorkbenchCard title="收益分析">
          <EmptyAction description="收益数据加载失败，基准行情可能暂时不可用" actionText="重试" onAction={() => void performance.refresh()} />
        </WorkbenchCard>
      ) : (
        <>
          <div className="portfolio-summary metric-grid portfolio-review-metrics">
            {returnMetrics.map((item) => (
              <div className="metric-panel" key={item.label}>
                <div className="metric-panel-label">{item.label}</div>
                <div className="metric-panel-value tabular-num" style={{ color: pnlColor(item.value) }}>
                  {formatSignedPct(item.value)}
                </div>
              </div>
            ))}
            <Tooltip title={drawdownWindow ? `最大回撤区间：${drawdownWindow.peakDate} → ${drawdownWindow.troughDate}` : undefined}>
              <div
                className={`metric-panel${drawdownWindow ? " is-interactive" : ""}${highlightDrawdown ? " is-highlighted" : ""}`}
                onMouseEnter={drawdownWindow ? () => setHighlightDrawdown(true) : undefined}
                onMouseLeave={drawdownWindow ? () => setHighlightDrawdown(false) : undefined}
              >
                <div className="metric-panel-label metric-panel-label-row">
                  <span>最大回撤</span>
                  {drawdownWindow ? (
                    <span className="metric-panel-hint tabular-num">
                      {formatCurveAxisDate(drawdownWindow.peakDate, rows)} → {formatCurveAxisDate(drawdownWindow.troughDate, rows)}
                    </span>
                  ) : null}
                </div>
                <div className="metric-panel-value tabular-num" style={{ color: pnlColor(summary.max_drawdown_pct) }}>
                  {formatSignedPct(summary.max_drawdown_pct)}
                </div>
              </div>
            </Tooltip>
            <div className="metric-panel">
              <div className="metric-panel-label">有效记录</div>
              <div className="metric-panel-value tabular-num">
                {summary.effective_days}
                <span className="metric-panel-unit">天</span>
              </div>
            </div>
          </div>
          {/* 曲线 2/3、盈亏日历 1/3 同一行；窄屏上下排 */}
          <div className="portfolio-performance-grid">
            {rows.length ? (
              <ChartCard
                title="收益率曲线对比"
                chartRef={chartRef}
                extra={curveFocusBadge ? <span className="portfolio-chart-summary">{curveFocusBadge}</span> : null}
                option={reviewLineOption}
                height={340}
              />
            ) : (
              <WorkbenchCard title="收益率曲线对比"><EmptyAction description="暂无有效市值快照；任务中心每日 17:00 生成后显示" /></WorkbenchCard>
            )}
            <WorkbenchCard
              title={calendarTitle}
              extra={calendarPeriodTag ? <span className="portfolio-chart-summary">{calendarPeriodTag}</span> : null}
              className="pnl-calendar-card"
            >
              {data.calendar.items.length ? (
                <PnlCalendar
                  granularity={data.calendar.granularity}
                  items={data.calendar.items}
                  activeKey={hoveredCalendarKey}
                  onHoverCell={setHoveredCalendarKey}
                />
              ) : (
                <EmptyAction description="暂无可用于复盘的盈亏记录" />
              )}
            </WorkbenchCard>
          </div>
        </>
      )}
    </div>
  );
}
