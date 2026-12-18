import ReactECharts from "echarts-for-react";
import type { ECharts, EChartsOption } from "echarts";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLiuliTheme } from "../../app/theme";
import { themeColors } from "../../app/themeColors";
import { ChartCard } from "../../components/charts/ChartCard";
import { chartBackgroundColor, chartGridColor } from "../../components/charts/chartTheme";
import { EmptyAction } from "../../components/common/EmptyAction";
import { WorkbenchCard } from "../../components/common/WorkbenchCard";
import type { PortfolioOverviewAllocationRow, PortfolioValueSnapshot } from "../../types/api";
import { formatSignedPct } from "./performanceReviewModel";
import { pnlColor, pnlColorForMode } from "./portfolioFormat";
import {
  SNAPSHOT_RANGE_OPTIONS,
  allocationColorsForMode,
  buildAllocationModel,
  escapeHtml,
  filterSnapshotsByRange,
  formatCompactWan,
  formatMoney,
  formatSignedMoney,
  formatSnapshotAxisDate,
  formatWanAxisLabel,
  type SnapshotRangeKey
} from "./portfolioOverviewChartModel";

type AllocationPieCardProps = {
  items: PortfolioOverviewAllocationRow[];
};

export function AllocationPieCard({ items }: AllocationPieCardProps) {
  const { resolvedMode } = useLiuliTheme();
  const chartRef = useRef<any>(null);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const model = useMemo(() => buildAllocationModel(items), [items]);
  const palette = allocationColorsForMode(resolvedMode);

  useEffect(() => {
    setActiveIndex(null);
  }, [items]);

  const pieOption = useMemo<EChartsOption>(() => {
    const dark = resolvedMode === "dark";
    const colors = themeColors(resolvedMode);
    const sliceColors = allocationColorsForMode(resolvedMode);
    const tooltipShadow = dark ? "rgba(0,0,0,0.45)" : "rgba(15,23,42,0.10)";
    return {
      backgroundColor: chartBackgroundColor(resolvedMode),
      color: sliceColors,
      tooltip: {
        trigger: "item",
        appendToBody: true,
        confine: true,
        backgroundColor: dark ? colors.panelSubtle : colors.panel,
        borderColor: colors.border,
        borderWidth: 1,
        padding: [10, 12],
        textStyle: { color: colors.text, fontSize: 12 },
        extraCssText: `border-radius:7px;box-shadow:0 6px 20px ${tooltipShadow};`,
        formatter: (params: unknown) => {
          const entry = params as { dataIndex?: number; color?: string };
          const idx = typeof entry?.dataIndex === "number" ? entry.dataIndex : -1;
          const item = model.items[idx];
          if (!item) return "";
          const swatchColor = entry.color || sliceColors[idx % sliceColors.length];
          const codeHtml = item.stockCode
            ? `<span style="color:${colors.muted};font-variant-numeric:tabular-nums">${escapeHtml(item.stockCode)}</span>`
            : "";
          const dayRow =
            item.dayPct !== null
              ? `<div style="display:flex;justify-content:space-between;gap:20px;line-height:22px">` +
                `<span style="color:${colors.muted}">当日涨跌</span>` +
                `<span style="font-weight:600;font-variant-numeric:tabular-nums;color:${pnlColorForMode(resolvedMode, item.dayPct)}">${formatSignedPct(item.dayPct)}</span></div>`
              : "";
          let childrenHtml = "";
          if (item.isOther && item.children?.length) {
            const visibleChildren = item.children.slice(0, 8);
            const hiddenCount = item.children.length - visibleChildren.length;
            childrenHtml =
              `<div style="margin-top:6px;padding-top:6px;border-top:1px solid ${colors.border};font-size:12px;color:${colors.muted}">` +
              visibleChildren
                .map(
                  (child) =>
                    `<div style="display:flex;justify-content:space-between;gap:16px;line-height:20px">` +
                    `<span>${escapeHtml(child.label)}</span>` +
                    `<span style="font-variant-numeric:tabular-nums">${formatCompactWan(child.marketValue)}</span></div>`
                )
                .join("") +
              (hiddenCount > 0 ? `<div style="line-height:20px">其余 ${hiddenCount} 只…</div>` : "") +
              `</div>`;
          }
          return (
            `<div style="min-width:176px">` +
            `<div style="display:flex;align-items:center;gap:6px;margin-bottom:4px">` +
            `<span style="width:8px;height:8px;border-radius:2px;background:${swatchColor};display:inline-block;flex:none"></span>` +
            `<span style="font-weight:600;color:${colors.text}">${escapeHtml(item.label)}</span>${codeHtml}</div>` +
            `<div style="display:flex;justify-content:space-between;gap:20px;line-height:22px">` +
            `<span style="color:${colors.muted}">市值</span>` +
            `<span style="font-weight:600;font-variant-numeric:tabular-nums;color:${colors.text}">¥${formatMoney(item.marketValue)}</span></div>` +
            `<div style="display:flex;justify-content:space-between;gap:20px;line-height:22px">` +
            `<span style="color:${colors.muted}">占持仓比</span>` +
            `<span style="font-weight:600;font-variant-numeric:tabular-nums;color:${colors.text}">${item.weight.toFixed(2)}%</span></div>` +
            dayRow +
            childrenHtml +
            `</div>`
          );
        }
      },
      series: [
        {
          name: "市值占比",
          type: "pie",
          radius: ["60%", "84%"],
          center: ["50%", "50%"],
          padAngle: 1.5,
          avoidLabelOverlap: true,
          label: { show: false },
          labelLine: { show: false },
          itemStyle: { borderRadius: 3 },
          emphasis: {
            scale: true,
            scaleSize: 5,
            focus: "self",
            itemStyle: {
              shadowBlur: 12,
              shadowColor: dark ? "rgba(0, 0, 0, 0.35)" : "rgba(15, 23, 42, 0.14)"
            }
          },
          blur: {
            itemStyle: { opacity: 0.34 }
          },
          data: model.items.map((item) => ({ name: item.label, value: item.marketValue }))
        }
      ]
    };
  }, [model, resolvedMode]);

  const onEvents = useMemo(
    () => ({
      mouseover: (params: { dataIndex?: number }) => {
        if (typeof params.dataIndex === "number") setActiveIndex(params.dataIndex);
      },
      mouseout: () => setActiveIndex(null),
      globalout: () => setActiveIndex(null)
    }),
    []
  );

  function focusSlice(idx: number) {
    setActiveIndex(idx);
    const instance = chartRef.current?.getEchartsInstance?.();
    if (!instance) return;
    instance.dispatchAction({ type: "downplay", seriesIndex: 0 });
    instance.dispatchAction({ type: "highlight", seriesIndex: 0, dataIndex: idx });
    if (model.items[idx]?.isOther) {
      instance.dispatchAction({ type: "showTip", seriesIndex: 0, dataIndex: idx });
    }
  }

  function clearFocus() {
    setActiveIndex(null);
    const instance = chartRef.current?.getEchartsInstance?.();
    if (!instance) return;
    instance.dispatchAction({ type: "downplay", seriesIndex: 0 });
    instance.dispatchAction({ type: "hideTip" });
  }

  if (!model.items.length) {
    return (
      <WorkbenchCard title="标的市值占比">
        <EmptyAction description="暂无持仓标的数据" />
      </WorkbenchCard>
    );
  }

  const focused = activeIndex !== null ? model.items[activeIndex] ?? null : null;

  return (
    <WorkbenchCard
      title="标的市值占比"
      extra={
        <span className="portfolio-chart-summary">
          <b>{model.count}</b> 只
          {model.count > 5 ? (
            <>
              {" · "}前五大占持仓 <b>{model.top5Pct.toFixed(1)}%</b>
            </>
          ) : null}
        </span>
      }
    >
      <div className="portfolio-allocation-body">
        <div className="portfolio-allocation-list" role="list" aria-label="持仓标的市值占比列表">
          {model.items.map((item, idx) => {
            const active = activeIndex === idx;
            const dimmed = activeIndex !== null && !active;
            return (
              <div
                key={item.key}
                role="listitem"
                tabIndex={0}
                className={`portfolio-allocation-row${active ? " is-active" : ""}${dimmed ? " is-dimmed" : ""}`}
                onMouseEnter={() => focusSlice(idx)}
                onMouseLeave={clearFocus}
                onFocus={() => focusSlice(idx)}
                onBlur={clearFocus}
              >
                <span
                  className="portfolio-allocation-swatch"
                  style={{ backgroundColor: palette[idx % palette.length] }}
                  aria-hidden="true"
                />
                <span className="portfolio-allocation-name" title={item.label}>
                  {item.label}
                </span>
                <span className="portfolio-allocation-weight">{item.weight.toFixed(2)}%</span>
                <span className="portfolio-allocation-value">{formatCompactWan(item.marketValue)}</span>
              </div>
            );
          })}
        </div>
        <div className="portfolio-allocation-donut">
          <ReactECharts
            ref={chartRef}
            option={pieOption}
            style={{ height: 248, width: "100%" }}
            onEvents={onEvents}
            notMerge
          />
          <div className="portfolio-allocation-center" aria-live="polite">
            {focused ? (
              <>
                <span className="portfolio-allocation-center-label" title={focused.label}>
                  {focused.label}
                </span>
                <span className="portfolio-allocation-center-value">{focused.weight.toFixed(2)}%</span>
                <span className="portfolio-allocation-center-sub">
                  {formatCompactWan(focused.marketValue)}
                  {focused.dayPct !== null ? (
                    <span className="portfolio-allocation-center-pct" style={{ color: pnlColor(focused.dayPct) }}>
                      {" "}
                      {formatSignedPct(focused.dayPct)}
                    </span>
                  ) : null}
                </span>
              </>
            ) : (
              <>
                <span className="portfolio-allocation-center-label">持仓市值</span>
                <span className="portfolio-allocation-center-value">{formatCompactWan(model.total)}</span>
              </>
            )}
          </div>
        </div>
      </div>
    </WorkbenchCard>
  );
}

type PortfolioValueCurveCardProps = {
  rows: PortfolioValueSnapshot[];
  range: SnapshotRangeKey;
  onRangeChange: (next: SnapshotRangeKey) => void;
};

export function PortfolioValueCurveCard({ rows, range, onRangeChange }: PortfolioValueCurveCardProps) {
  const { resolvedMode } = useLiuliTheme();
  const visibleRows = useMemo(() => filterSnapshotsByRange(rows, range), [rows, range]);
  // 切换区间时保留图例选择，关闭最后一条线时自动切到另一条。
  const selection = useRef<Record<string, boolean>>({ 持仓市值: false });
  const onEvents = useMemo(() => ({
    legendselectchanged({ name, selected }: { name: string; selected: Record<string, boolean> }, chart: ECharts) {
      selection.current = { ...selected };
      if (!selected.总资产 && !selected.持仓市值) {
        const other = name === "总资产" ? "持仓市值" : "总资产";
        selection.current[other] = true;
        chart.dispatchAction({ type: "legendSelect", name: other });
      }
    }
  }), []);

  const lineOption = useMemo<EChartsOption>(() => {
    const dark = resolvedMode === "dark";
    const colors = themeColors(resolvedMode);
    const gridColor = chartGridColor(resolvedMode);
    const seriesBlue = colors.accent;
    const seriesOrange = dark ? "#d95926" : "#eb6834";
    const refLine = dark ? "rgba(255,255,255,0.22)" : "rgba(15,23,42,0.18)";
    const tooltipShadow = dark ? "rgba(0,0,0,0.45)" : "rgba(15,23,42,0.10)";
    const lastIdx = visibleRows.length - 1;
    const latest = visibleRows[lastIdx];
    const labelIndices = new Set(Array.from({ length: 9 }, (_, i) => Math.round((i * lastIdx) / 8)));

    return {
      color: [seriesBlue, seriesOrange],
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
          const row = visibleRows[idx];
          if (!row) return "";
          const cashAmount = row.cash_amount ?? Math.max(0, row.total_value - row.position_market_value);
          const posRatio = row.total_value > 0 ? (row.position_market_value / row.total_value) * 100 : null;
          const bar = (color: string) =>
            `<span style="display:inline-block;width:10px;height:2px;border-radius:1px;background:${color};margin-right:8px;vertical-align:middle"></span>`;
          const pctBadge =
            row.day_pct !== null && row.day_pct !== undefined
              ? `<span style="font-weight:600;font-variant-numeric:tabular-nums;color:${pnlColorForMode(resolvedMode, row.day_pct)}">${formatSignedPct(row.day_pct)}</span>`
              : "";
          const posRatioRow =
            posRatio !== null
              ? `<div style="display:flex;align-items:center;line-height:21px"><span style="color:${colors.muted}">仓位比例</span><span style="margin-left:auto;padding-left:20px;font-weight:600;font-variant-numeric:tabular-nums;color:${colors.text}">${posRatio.toFixed(1)}%</span></div>`
              : "";
          const dayPnlRow =
            row.day_pnl !== null && row.day_pnl !== undefined
              ? `<div style="display:flex;align-items:center;line-height:21px"><span style="color:${colors.muted}">当日盈亏</span><span style="margin-left:auto;padding-left:20px;font-weight:600;font-variant-numeric:tabular-nums;color:${pnlColorForMode(resolvedMode, row.day_pnl)}">${formatSignedMoney(row.day_pnl)}</span></div>`
              : "";
          return (
            `<div style="min-width:210px">` +
            `<div style="display:flex;justify-content:space-between;align-items:center;gap:16px;margin-bottom:4px">` +
            `<span style="color:${colors.muted};font-variant-numeric:tabular-nums">${escapeHtml(row.snapshot_date)}</span>${pctBadge}</div>` +
            `<div style="display:flex;align-items:center;line-height:22px">${bar(seriesBlue)}<span style="color:${colors.muted}">总资产</span><span style="margin-left:auto;padding-left:20px;font-weight:600;font-variant-numeric:tabular-nums;color:${colors.text}">${formatMoney(row.total_value)}</span></div>` +
            `<div style="display:flex;align-items:center;line-height:22px">${bar(seriesOrange)}<span style="color:${colors.muted}">持仓市值</span><span style="margin-left:auto;padding-left:20px;font-weight:600;font-variant-numeric:tabular-nums;color:${colors.text}">${formatMoney(row.position_market_value)}</span></div>` +
            `<div style="margin-top:5px;padding-top:5px;border-top:1px solid ${colors.border}">` +
            `<div style="display:flex;align-items:center;line-height:21px"><span style="color:${colors.muted}">现金余额</span><span style="margin-left:auto;padding-left:20px;font-variant-numeric:tabular-nums;color:${colors.text2}">${formatMoney(cashAmount)}</span></div>` +
            posRatioRow +
            dayPnlRow +
            `</div></div>`
          );
        }
      },
      legend: {
        selected: selection.current,
        inactiveColor: colors.tableHeaderColor,
        inactiveBorderWidth: 0,
        itemStyle: { borderWidth: 0 },
        top: 0,
        left: 0,
        icon: "roundRect",
        itemWidth: 14,
        itemHeight: 3,
        itemGap: 16,
        textStyle: { color: colors.text2, fontSize: 12 }
      },
      grid: { top: 36, left: 8, right: 24, bottom: 6, containLabel: true },
      xAxis: {
        type: "category",
        boundaryGap: false,
        data: visibleRows.map((item) => item.snapshot_date),
        axisLabel: {
          color: colors.tableHeaderColor,
          interval: (index: number) => labelIndices.has(index),
          fontSize: 11,
          margin: 10,
          hideOverlap: true,
          showMinLabel: true,
          showMaxLabel: true,
          formatter: (value: string) => formatSnapshotAxisDate(value, visibleRows)
        },
        axisLine: { lineStyle: { color: gridColor } },
        axisTick: { show: false }
      },
      yAxis: {
        type: "value",
        scale: true,
        splitNumber: 4,
        axisLabel: { color: colors.tableHeaderColor, fontSize: 11, formatter: (value: number) => formatWanAxisLabel(value) },
        splitLine: { lineStyle: { color: gridColor } }
      },
      series: [
        {
          name: "总资产",
          type: "line",
          smooth: false,
          showSymbol: false,
          symbol: "circle",
          symbolSize: 7,
          lineStyle: { width: 2.2, cap: "round", join: "round" },
          itemStyle: { color: seriesBlue, borderColor: colors.panel, borderWidth: 2 },
          markPoint: latest
            ? {
                silent: true,
                symbol: "circle",
                symbolSize: 7,
                label: { show: false },
                itemStyle: { color: seriesBlue, borderColor: colors.panel, borderWidth: 2 },
                data: [{ name: "最新总资产", coord: [lastIdx, latest.total_value] }]
              }
            : undefined,
          data: visibleRows.map((item) => item.total_value)
        },
        {
          name: "持仓市值",
          type: "line",
          smooth: false,
          showSymbol: false,
          symbol: "circle",
          symbolSize: 6,
          lineStyle: { width: 1.6, opacity: 0.9, cap: "round", join: "round" },
          itemStyle: { color: seriesOrange, borderColor: colors.panel, borderWidth: 1.8 },
          markPoint: latest
            ? {
                silent: true,
                symbol: "circle",
                symbolSize: 6,
                label: { show: false },
                itemStyle: { color: seriesOrange, borderColor: colors.panel, borderWidth: 1.8 },
                data: [{ name: "最新持仓市值", coord: [lastIdx, latest.position_market_value] }]
              }
            : undefined,
          data: visibleRows.map((item) => item.position_market_value)
        }
      ]
    };
  }, [visibleRows, resolvedMode]);

  const ranges = (
    <div className="portfolio-range-group" role="group" aria-label="资产曲线时间范围">
      {SNAPSHOT_RANGE_OPTIONS.map((item) => (
        <button
          key={item.key}
          type="button"
          className={range === item.key ? "portfolio-range-btn active" : "portfolio-range-btn"}
          aria-pressed={range === item.key}
          onClick={() => onRangeChange(item.key)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );

  if (!visibleRows.length) {
    return (
      <WorkbenchCard title="组合资产曲线" extra={rows.length ? ranges : null}>
        <EmptyAction description={rows.length ? "今年暂无资产快照" : "暂无资产快照，任务中心每日 17:00 生成后显示"} />
      </WorkbenchCard>
    );
  }

  return <ChartCard title="组合资产曲线" extra={ranges} option={lineOption} onEvents={onEvents} height={310} />;
}
