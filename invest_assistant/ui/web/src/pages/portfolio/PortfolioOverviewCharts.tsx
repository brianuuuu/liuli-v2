import { LinkOutlined } from "@ant-design/icons";
import ReactECharts from "echarts-for-react";
import type { EChartsOption } from "echarts";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLiuliTheme } from "../../app/theme";
import { themeColors } from "../../app/themeColors";
import { ChartCard } from "../../components/charts/ChartCard";
import { chartBackgroundColor, chartGridColor } from "../../components/charts/chartTheme";
import { EmptyAction } from "../../components/common/EmptyAction";
import { WorkbenchCard } from "../../components/common/WorkbenchCard";
import type { PortfolioOverviewAllocationRow, PortfolioValueSnapshot } from "../../types/api";
import { formatSignedPct } from "./performanceReviewModel";
import { formatPercent, pnlColor, pnlColorForMode } from "./portfolioFormat";
import {
  SNAPSHOT_RANGE_OPTIONS,
  allocationColorsForMode,
  buildAllocationModel,
  buildTrackExposureModel,
  buildValueCurveModel,
  escapeHtml,
  filterSnapshotsByRange,
  formatCompactWan,
  formatMoney,
  formatSignedMoney,
  formatSnapshotAxisDate,
  formatWanAxisLabel,
  type SnapshotRangeKey
} from "./portfolioOverviewChartModel";

type AllocationMode = "stock" | "track";

type AllocationPieCardProps = {
  items: PortfolioOverviewAllocationRow[];
};

export function AllocationPieCard({ items }: AllocationPieCardProps) {
  const { resolvedMode } = useLiuliTheme();
  const chartRef = useRef<any>(null);
  const [mode, setMode] = useState<AllocationMode>("stock");
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [hoveredTrackKey, setHoveredTrackKey] = useState<string | null>(null);
  const [lockedTrackKey, setLockedTrackKey] = useState<string | null>(null);
  const model = useMemo(() => buildAllocationModel(items), [items]);
  const trackModel = useMemo(() => buildTrackExposureModel(items), [items]);
  const palette = allocationColorsForMode(resolvedMode);
  const trackColorByKey = useMemo(() => {
    const map = new Map<string, string>();
    trackModel.items.forEach((item, idx) => {
      if (!item.isUnbound) map.set(item.key, palette[idx % palette.length]);
    });
    return map;
  }, [trackModel.items, palette]);

  useEffect(() => {
    setActiveIndex(null);
    setHoveredTrackKey(null);
    setLockedTrackKey(null);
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
  const activeTrackKey = hoveredTrackKey ?? lockedTrackKey;
  const activeTrack = activeTrackKey
    ? trackModel.items.find((item) => item.key === activeTrackKey) ?? null
    : null;
  const namedTracks = trackModel.items.filter((item) => !item.isUnbound);
  const topExposureTrack = namedTracks[0] ?? null;
  const tracksByDayPct = [...namedTracks]
    .filter((item): item is typeof item & { dayPct: number } => item.dayPct !== null)
    .sort((a, b) => b.dayPct - a.dayPct || b.marketValue - a.marketValue);
  const topGainerTrack = tracksByDayPct[0] ?? null;
  const topLoserTrack = tracksByDayPct.length >= 2 ? tracksByDayPct[tracksByDayPct.length - 1] : null;

  const trackSummary = trackModel.namedTrackCount > 0 ? (
    <>
      <b>{trackModel.namedTrackCount}</b> 个赛道
      {trackModel.multiTrackStockCount > 0 ? (
        <>
          {" · "}
          <b>{trackModel.multiTrackStockCount}</b> 只跨赛道
        </>
      ) : (
        <>
          {" · "}最高敞口 <b>{trackModel.maxExposurePct.toFixed(1)}%</b>
        </>
      )}
    </>
  ) : (
    <>
      未归类 <b>{trackModel.unboundStockCount}</b> 只
    </>
  );

  function switchMode(next: AllocationMode) {
    setMode(next);
    setActiveIndex(null);
    setHoveredTrackKey(null);
    setLockedTrackKey(null);
  }

  return (
    <WorkbenchCard
      title={
        <div className="portfolio-allocation-title">
          <span>{mode === "stock" ? "标的市值占比" : "赛道市值占比"}</span>
          <div className="portfolio-range-group" role="group" aria-label="切换市值占比维度">
            <button
              type="button"
              className={`portfolio-range-btn${mode === "stock" ? " active" : ""}`}
              aria-pressed={mode === "stock"}
              onClick={() => switchMode("stock")}
            >
              标的
            </button>
            <button
              type="button"
              className={`portfolio-range-btn${mode === "track" ? " active" : ""}`}
              aria-pressed={mode === "track"}
              onClick={() => switchMode("track")}
            >
              赛道
            </button>
          </div>
        </div>
      }
      extra={
        <span className="portfolio-chart-summary">
          {mode === "stock" ? (
            <>
              <b>{model.count}</b> 只
              {model.count > 5 ? (
                <>
                  {" · "}前五大占持仓 <b>{model.top5Pct.toFixed(1)}%</b>
                </>
              ) : null}
            </>
          ) : (
            trackSummary
          )}
        </span>
      }
    >
      {mode === "stock" ? (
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
                  <span
                    className="portfolio-allocation-pct"
                    style={item.dayPct !== null ? { color: pnlColor(item.dayPct) } : undefined}
                  >
                    {item.dayPct !== null ? formatSignedPct(item.dayPct) : "-"}
                  </span>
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
      ) : (
        <div
          className="portfolio-allocation-body portfolio-track-body"
          onMouseLeave={() => setHoveredTrackKey(null)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              setHoveredTrackKey(null);
            }
          }}
        >
          <div className="portfolio-track-list" role="list" aria-label="持仓赛道市值敞口列表">
            {trackModel.items.map((item) => {
              const active = activeTrack?.key === item.key;
              const dimmed = activeTrack !== null && !active;
              const barPct = Math.min(100, (item.weight / trackModel.scaleBase) * 100);
              const trackColor = trackColorByKey.get(item.key);
              const toggleLock = () => {
                setLockedTrackKey((current) => (current === item.key ? null : item.key));
                setHoveredTrackKey(null);
              };
              return (
                <div
                  key={item.key}
                  role="listitem"
                  tabIndex={0}
                  className={`portfolio-track-row${active ? " is-active" : ""}${dimmed ? " is-dimmed" : ""}${item.isUnbound ? " is-unbound" : ""}`}
                  onMouseEnter={() => setHoveredTrackKey(item.key)}
                  onFocus={() => setHoveredTrackKey(item.key)}
                  onClick={toggleLock}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      toggleLock();
                    }
                  }}
                >
                  <span
                    className="portfolio-allocation-swatch"
                    style={trackColor ? { backgroundColor: trackColor } : undefined}
                    aria-hidden="true"
                  />
                  <span className="portfolio-track-name" title={item.name}>
                    {item.name}
                  </span>
                  <span className="portfolio-track-bar" aria-hidden="true">
                    <span
                      className="portfolio-track-bar-fill"
                      style={{ width: `${barPct.toFixed(1)}%`, ...(trackColor ? { backgroundColor: trackColor } : {}) }}
                    />
                  </span>
                  <span className="portfolio-allocation-weight">{item.weight.toFixed(1)}%</span>
                  <span className="portfolio-allocation-value">{formatCompactWan(item.marketValue)}</span>
                  <span
                    className="portfolio-allocation-pct"
                    style={item.dayPct !== null ? { color: pnlColor(item.dayPct) } : undefined}
                  >
                    {item.dayPct !== null ? formatSignedPct(item.dayPct) : "-"}
                  </span>
                </div>
              );
            })}
          </div>
          <div className="portfolio-track-panel" aria-live="polite">
            {activeTrack ? (
              <>
                <div className="portfolio-track-panel-head">
                  <div>
                    <div
                      className={`portfolio-track-panel-title${activeTrack.isUnbound ? " is-unbound" : ""}`}
                      title={activeTrack.name}
                    >
                      <span
                        className="portfolio-allocation-swatch"
                        style={trackColorByKey.get(activeTrack.key) ? { backgroundColor: trackColorByKey.get(activeTrack.key) } : undefined}
                        aria-hidden="true"
                      />
                      <span>{activeTrack.name}</span>
                    </div>
                    <div className="portfolio-track-panel-sub">
                      敞口 <b>{activeTrack.weight.toFixed(2)}%</b> · {formatCompactWan(activeTrack.marketValue)}
                      {activeTrack.dayPct !== null ? (
                        <span className="portfolio-allocation-center-pct" style={{ color: pnlColor(activeTrack.dayPct) }}>
                          {" "}
                          {formatSignedPct(activeTrack.dayPct)}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  {lockedTrackKey === activeTrack.key ? (
                    <button
                      type="button"
                      className="portfolio-track-reset"
                      onClick={() => {
                        setLockedTrackKey(null);
                        setHoveredTrackKey(null);
                      }}
                    >
                      总览
                    </button>
                  ) : null}
                </div>
                <div className="portfolio-track-holdings">
                  {activeTrack.stocks.map((stock) => (
                    <div key={stock.key} className="portfolio-track-holding">
                      <div className="portfolio-track-holding-main">
                        <span className="portfolio-track-holding-name" title={stock.label}>
                          {stock.label}
                        </span>
                        <span className="portfolio-track-holding-nums">
                          <b>{stock.weight.toFixed(1)}%</b>
                          <span>{formatCompactWan(stock.marketValue)}</span>
                        </span>
                      </div>
                      {stock.otherTracks.length ? (
                        <div className="portfolio-track-cross-list">
                          {stock.otherTracks.map((other) => {
                            const otherColor = trackColorByKey.get(other.key);
                            return (
                              <button
                                key={other.key}
                                type="button"
                                className="portfolio-track-cross-chip"
                                title={`同时关联：${other.name}`}
                                aria-label={`切换到关联赛道 ${other.name}`}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setLockedTrackKey(other.key);
                                  setHoveredTrackKey(null);
                                }}
                              >
                                <LinkOutlined style={otherColor ? { color: otherColor } : undefined} aria-hidden="true" />
                                <span>{other.name}</span>
                              </button>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <>
                <div className="portfolio-track-panel-head">
                  <div>
                    <div className="portfolio-track-panel-title">赛道总览</div>
                    <div className="portfolio-track-panel-sub">
                      持仓市值 <b>{formatCompactWan(trackModel.total)}</b>
                    </div>
                  </div>
                </div>
                <div className="portfolio-track-overview">
                  {[
                    topExposureTrack
                      ? { label: "最大敞口", track: topExposureTrack, text: `${topExposureTrack.weight.toFixed(1)}%` }
                      : null,
                    topGainerTrack
                      ? {
                          label: topLoserTrack ? "今日领涨" : "今日涨跌",
                          track: topGainerTrack,
                          text: formatSignedPct(topGainerTrack.dayPct),
                          color: pnlColor(topGainerTrack.dayPct)
                        }
                      : null,
                    topLoserTrack
                      ? {
                          label: "今日最弱",
                          track: topLoserTrack,
                          text: formatSignedPct(topLoserTrack.dayPct),
                          color: pnlColor(topLoserTrack.dayPct)
                        }
                      : null
                  ]
                    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
                    .map((entry) => (
                      <div key={entry.label} className="portfolio-track-overview-item">
                        <span className="portfolio-track-overview-label">{entry.label}</span>
                        <div className="portfolio-track-overview-row">
                          <span className="portfolio-track-overview-name" title={entry.track.name}>
                            <span
                              className="portfolio-allocation-swatch"
                              style={{ backgroundColor: trackColorByKey.get(entry.track.key) }}
                              aria-hidden="true"
                            />
                            <span>{entry.track.name}</span>
                          </span>
                          <b style={entry.color ? { color: entry.color } : undefined}>{entry.text}</b>
                        </div>
                      </div>
                    ))}
                  {trackModel.multiTrackStocks.length > 0 ? (
                    <div className="portfolio-track-overview-item">
                      <span className="portfolio-track-overview-label">跨赛道标的</span>
                      <div
                        className="portfolio-track-overview-tags"
                        title={trackModel.multiTrackStocks.join("、")}
                      >
                        {trackModel.multiTrackStocks.slice(0, 4).join("、")}
                        {trackModel.multiTrackStocks.length > 4
                          ? ` 等 ${trackModel.multiTrackStocks.length} 只`
                          : ""}
                      </div>
                    </div>
                  ) : null}
                  {trackModel.unboundStockCount > 0 ? (
                    <div className="portfolio-track-overview-item">
                      <span className="portfolio-track-overview-label">未归类</span>
                      <div className="portfolio-track-overview-row">
                        <span className="portfolio-track-overview-name">未绑定赛道</span>
                        <b>{trackModel.unboundStockCount} 只</b>
                      </div>
                    </div>
                  ) : null}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </WorkbenchCard>
  );
}

type PortfolioValueCurveCardProps = {
  rows: PortfolioValueSnapshot[];
  range: SnapshotRangeKey;
  onRangeChange: (next: SnapshotRangeKey) => void;
};

export function PortfolioValueCurveCard({ rows, range, onRangeChange }: PortfolioValueCurveCardProps) {
  const title = "组合资产与仓位走势";
  const { resolvedMode } = useLiuliTheme();
  const curve = useMemo(() => buildValueCurveModel(filterSnapshotsByRange(rows, range)), [rows, range]);
  const [selection, setSelection] = useState({ 总资产: true, 仓位: true });
  const onEvents = useMemo(() => ({
    legendselectchanged({ name, selected }: { name: string; selected: typeof selection }) {
      // 关闭最后一条曲线时切到另一条，避免留下空图。
      setSelection(selected.总资产 || selected.仓位 ? selected : { 总资产: name === "仓位", 仓位: name === "总资产" });
    }
  }), []);

  const lineOption = useMemo<EChartsOption | null>(() => {
    if (!curve.rows.length) return null;
    const dark = resolvedMode === "dark";
    const colors = themeColors(resolvedMode);
    const gridColor = chartGridColor(resolvedMode);
    const seriesBlue = colors.accent;
    const seriesOrange = dark ? "#f2a65a" : "#bc570f";
    const refLine = dark ? "rgba(255,255,255,0.22)" : "rgba(15,23,42,0.18)";
    const tooltipShadow = dark ? "rgba(0,0,0,0.45)" : "rgba(15,23,42,0.10)";
    const lastIdx = curve.rows.length - 1;
    const hasPositionData = curve.maxPositionPct !== null;
    const exceedsFullPosition = (curve.maxPositionPct ?? 0) > 100;
    const selected = hasPositionData ? selection : { 总资产: true, 仓位: false };
    const labelIndices = new Set(Array.from({ length: 9 }, (_, i) => Math.round((i * lastIdx) / 8)));
    const markers = (name: string, points: [number, number][], color: string, size: number) =>
      points.length ? {
        silent: true,
        symbol: "circle",
        symbolSize: size,
        label: { show: false },
        itemStyle: { color, borderColor: colors.panel, borderWidth: 2 },
        data: points.map((coord) => ({ name, coord }))
      } : undefined;

    return {
      color: [seriesBlue, seriesOrange],
      animationDuration: 200,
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
          const row = curve.rows[idx];
          if (!row) return "";
          const seriesRow = (label: string, value: string, color: string, style = "solid") =>
            `<div style="display:flex;align-items:center;line-height:22px">` +
            `<span style="width:14px;border-top:2px ${style} ${color};margin-right:8px"></span>` +
            `<span style="color:${colors.muted}">${label}</span>` +
            `<span style="margin-left:auto;padding-left:20px;font-weight:600;font-variant-numeric:tabular-nums;color:${colors.text}">${value}</span></div>`;
          const detailRow = (label: string, value: string, color?: string) =>
            `<div style="display:flex;align-items:center;line-height:21px"><span style="color:${colors.muted}">${label}</span>` +
            `<span style="margin-left:auto;padding-left:20px;font-weight:${color ? 600 : 400};font-variant-numeric:tabular-nums;color:${color ?? colors.text2}">${value}</span></div>`;
          const pctBadge =
            row.day_pct !== null && row.day_pct !== undefined
              ? `<span style="font-weight:600;font-variant-numeric:tabular-nums;color:${pnlColorForMode(resolvedMode, row.day_pct)}">${formatSignedPct(row.day_pct)}</span>`
              : "";
          return (
            `<div style="min-width:210px">` +
            `<div style="display:flex;justify-content:space-between;align-items:center;gap:16px;margin-bottom:4px">` +
            `<span style="color:${colors.muted};font-variant-numeric:tabular-nums">${escapeHtml(row.snapshot_date)}</span>${pctBadge}</div>` +
            seriesRow("总资产", formatMoney(row.total_value), seriesBlue) +
            seriesRow("仓位", formatPercent(curve.positionPcts[idx]), seriesOrange, "dashed") +
            `<div style="margin-top:5px;padding-top:5px;border-top:1px solid ${colors.border}">` +
            detailRow("持仓市值", formatMoney(row.position_market_value)) +
            detailRow("现金余额", formatMoney(row.cash_amount)) +
            (row.day_pnl == null ? "" : detailRow("当日盈亏", formatSignedMoney(row.day_pnl), pnlColorForMode(resolvedMode, row.day_pnl))) +
            `</div></div>`
          );
        }
      },
      legend: {
        selected,
        selectedMode: hasPositionData,
        inactiveColor: colors.tableHeaderColor,
        inactiveBorderWidth: 0,
        lineStyle: { inactiveColor: colors.tableHeaderColor },
        itemStyle: { borderWidth: 0 },
        top: 0,
        left: 0,
        itemWidth: 22,
        itemHeight: 3,
        itemGap: 16,
        textStyle: { color: colors.text2, fontSize: 12 }
      },
      grid: { top: 36, left: selected.总资产 ? 8 : 24, right: selected.仓位 ? 8 : 24, bottom: 6, containLabel: true },
      xAxis: {
        type: "category",
        boundaryGap: false,
        data: curve.dates,
        axisLabel: {
          color: colors.tableHeaderColor,
          interval: (index: number) => labelIndices.has(index),
          fontSize: 11,
          margin: 10,
          hideOverlap: true,
          showMinLabel: true,
          showMaxLabel: true,
          formatter: (value: string) => formatSnapshotAxisDate(value, curve.rows)
        },
        axisLine: { lineStyle: { color: gridColor } },
        axisTick: { show: false }
      },
      yAxis: [
        {
          type: "value",
          position: "left",
          show: selected.总资产,
          alignTicks: selected.总资产 && selected.仓位,
          scale: true,
          splitNumber: 4,
          axisLabel: { color: colors.tableHeaderColor, fontSize: 11, formatter: formatWanAxisLabel },
          splitLine: { lineStyle: { color: gridColor } }
        },
        {
          type: "value",
          position: "right",
          show: selected.仓位,
          min: 0,
          max: exceedsFullPosition ? undefined : 100,
          interval: exceedsFullPosition ? undefined : 25,
          axisLabel: { show: selected.仓位, color: seriesOrange, fontSize: 11, formatter: "{value}%" },
          splitLine: { show: !selected.总资产, lineStyle: { color: gridColor } }
        }
      ],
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
          markPoint: markers("总资产", [[lastIdx, curve.assets[lastIdx]]], seriesBlue, 7),
          data: curve.assets
        },
        {
          name: "仓位",
          type: "line",
          yAxisIndex: 1,
          smooth: false,
          showSymbol: false,
          symbol: "circle",
          symbolSize: 6,
          lineStyle: { type: "dashed", width: 1.6, opacity: 0.9, cap: "round", join: "round" },
          itemStyle: { color: seriesOrange, borderColor: colors.panel, borderWidth: 1.8 },
          markPoint: markers("仓位", curve.positionPoints, seriesOrange, 6),
          data: curve.positionPcts
        }
      ]
    };
  }, [curve, resolvedMode, selection]);

  const ranges = (
    <div className="portfolio-range-group" role="group" aria-label={`${title}时间范围`}>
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

  if (!lineOption) {
    return (
      <WorkbenchCard title={title} extra={rows.length ? ranges : null}>
        <EmptyAction description={rows.length ? "今年暂无资产快照" : "暂无资产快照，任务中心每日 17:00 生成后显示"} />
      </WorkbenchCard>
    );
  }

  return <ChartCard title={title} extra={ranges} option={lineOption} onEvents={onEvents} height={310} />;
}
