import { ArrowUpOutlined, CheckSquareOutlined, CloseOutlined, FileTextOutlined, LeftOutlined, LineChartOutlined, RightOutlined, ThunderboltOutlined } from "@ant-design/icons";
import { Button, Spin, Typography } from "antd";
import type { EChartsOption } from "echarts";
import ReactECharts from "echarts-for-react";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { useLiuliTheme } from "../../app/theme";
import { themeColors } from "../../app/themeColors";
import { useAsyncData } from "../../hooks/useAsyncData";
import type { AdjustAdviceReport, PositionChangeReviewDetail } from "../../types/api";
import { inclusionLabels, ReportReader } from "./AdviceStatsReview";
import { regimeLabels } from "./AdjustAdviceReview";
import { formatSignedPct } from "./performanceReviewModel";
import { pnlColorForMode } from "./portfolioFormat";
import { formatMoney } from "./portfolioOverviewChartModel";
import { adviceActionLabels, adviceTriggerLabel, marketDirectionLabels, reasonTypeLabels, riskLevelLabels } from "./positionChangeLabels";
import { positionChangeToDateAmount } from "./positionChangeReviewAmounts";
import { reviewAmount, reviewExcessPoints, reviewPercent, ReviewStatus } from "./ReviewValues";
import { changeEffectPoints, type createLinkedReportLoader, type ReviewEntry, type ReviewView } from "./tradeReviewModel";

function ChangeChart({ change }: { change: PositionChangeReviewDetail }) {
  const { resolvedMode } = useLiuliTheme();
  const points = useMemo(() => changeEffectPoints(change), [change]);
  const option = useMemo<EChartsOption>(() => {
    const colors = themeColors(resolvedMode);
    const color = pnlColorForMode(resolvedMode, change.effect_20d ?? change.effect_to_date);
    return {
      animation: false,
      grid: { left: 24, right: 37, top: 26, bottom: 32 },
      xAxis: {
        type: "category", data: points.map((p) => p.label), boundaryGap: false,
        axisLine: { show: false }, axisTick: { show: false }, axisLabel: { interval: 0, color: colors.muted, margin: 12 }
      },
      yAxis: {
        type: "value", splitNumber: 3, axisLabel: { show: false },
        splitLine: { lineStyle: { color: colors.borderSoft, type: "dashed" } }
      },
      series: [{
        type: "line", symbol: "circle", symbolSize: 7,
        data: points.map((p) => ({
          value: p.value, label: { formatter: formatSignedPct(p.value * 100), color: p.label === "20 日" ? color : colors.text2 },
          itemStyle: { color: p.label === "20 日" ? color : colors.panel, borderColor: color, borderWidth: 2 }
        })),
        label: { show: true, position: "top", fontSize: 12, fontWeight: 500 },
        lineStyle: { color, width: 2 },
        areaStyle: { origin: 0, color: { type: "linear", x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: color + "40" }, { offset: 1, color: color + "05" }] } }
      }]
    };
  }, [points, change, resolvedMode]);
  if (points.length < 2) return null;
  return <div role="img" aria-label={points.map((p) => `${p.label} ${formatSignedPct(p.value * 100)}`).join("，")}>
    <ReactECharts option={option} notMerge style={{ height: 126 }} />
  </div>;
}

function Step({ icon, title, extra, children }: { icon: ReactNode; title: string; extra?: ReactNode; children: ReactNode }) {
  return <section className="review-step">
    <span className="review-step-icon">{icon}</span>
    <div><header><strong>{title}</strong>{extra}</header>{children}</div>
  </section>;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div><small>{label}</small><b>{children}</b></div>;
}

function Reason({ children }: { children?: string | null }) {
  return children ? <Typography.Paragraph ellipsis={{ rows: 2, expandable: "collapsible", symbol: (open) => open ? "收起" : "展开" }}>
    {children}
  </Typography.Paragraph> : null;
}

export function ReviewDetail({ entry, view, index, total, loadReports, onSelect, onClose, onReport }: {
  entry: ReviewEntry;
  view: ReviewView;
  index: number;
  total: number;
  loadReports: ReturnType<typeof createLinkedReportLoader>;
  onSelect: (index: number) => void;
  onClose: () => void;
  onReport: (report: AdjustAdviceReport) => void;
}) {
  const { change, market, status } = entry;
  const [reading, setReading] = useState(false);
  // 调仓日期和建议适用日可能跨范围，仅补取关联日的报告，不改变全页统计。
  const missingDate = change?.advice_item_id != null && !entry.item ? change.advice_target_trade_date : null;
  const linked = useAsyncData(useCallback(async () => {
    if (!missingDate) return null;
    const reports = await loadReports(missingDate, change?.researcher_code ?? undefined);
    return reports.find((r) => r.items.some((item) => item.id === change?.advice_item_id)) ?? null;
  }, [loadReports, missingDate, change?.researcher_code, change?.advice_item_id]), null);
  const report = entry.report ?? (missingDate && !linked.loading && !linked.error ? linked.data : null);
  const item = entry.item ?? report?.items.find((i) => i.id === change?.advice_item_id);
  const portfolio = change?.portfolio_name || report?.portfolio_name || (report?.portfolio_id === null ? "所有组合" : "");
  const stock = change || item;
  const pending = status === "pending";
  const risk = view === "risks";
  const title = { changes: "单笔复盘", signals: "建议复盘", risks: "警示详情", market: "大盘判断" }[view];
  const researcher = report?.researcher_name || report?.researcher_code || change?.researcher_name || change?.researcher_code;
  const reportLink = report ? (
    <button type="button" className="review-link" onClick={() => onReport(report)} title={report.target_trade_date}>
      <FileTextOutlined />{report.target_trade_date.slice(5)} 微操报告<ArrowUpOutlined rotate={45} />
    </button>
  ) : null;
  return (
    <aside className="review-detail" aria-label={title}>
      <div className="review-panel-head">
        <h3>{title}</h3>
        <Button size="small" type="text" aria-label="上一笔" icon={<LeftOutlined />} disabled={!index} onClick={() => onSelect(index - 1)} />
        <span>{index + 1} / {total}</span>
        <Button size="small" type="text" aria-label="下一笔" icon={<RightOutlined />} disabled={index + 1 >= total} onClick={() => onSelect(index + 1)} />
        <Button size="small" type="text" aria-label="收起详情" icon={<CloseOutlined />} onClick={onClose} />
      </div>
      <div className="review-company">
        <strong>{market ? "沪深300" : stock?.stock_name || stock?.stock_code}</strong>
        <span>{market ? "000300" : stock?.stock_code}</span>
        {portfolio && <small title={portfolio}>{portfolio}</small>}
      </div>
      <div className="review-timeline">
        <Step icon={<ThunderboltOutlined />} title={market ? "判断" : risk ? "警示" : change && !change.advice_item_id ? "调仓依据" : "建议"} extra={reportLink}>
          {market ? <div>{researcher} · {market.market_regime ? regimeLabels[market.market_regime]?.label : "未标注"}</div> :
            item ? <>
              <div>
                {researcher || "未标注研究员"}
                {risk && item.risk_level ? ` · ${riskLevelLabels[item.risk_level] || item.risk_level}` : null}
                {" · "}{adviceActionLabels[item.action] || item.action}
                {item.quantity != null && ` ${item.quantity.toLocaleString("zh-CN")} 股`}
              </div>
              {item.price_low != null && item.price_high != null && <div><span className="review-price-label">建议区间</span> {formatMoney(item.price_low)} – {formatMoney(item.price_high)} 元</div>}
              <Reason>{risk ? item.risk_summary : item.core_logic}</Reason>
            </> : change && (
              missingDate && linked.loading ? <Spin size="small" /> : linked.error ?
                <Button type="link" size="small" onClick={() => void linked.refresh()}>建议加载失败，重试</Button> :
                <div>{researcher || reasonTypeLabels[change.reason_type]}{change.advice_item_id ? ` · ${missingDate || ""} 关联建议不可用` : null}</div>
            )}
          {change && !item && <Reason>{change.note}</Reason>}
          {report?.report_id && <button type="button" className="review-link" onClick={() => setReading(true)}>查看原报告</button>}
        </Step>
        <Step icon={<CheckSquareOutlined />} title={market ? "计划仓位" : "执行"} extra={<>
          <time>{entry.date}</time>{item?.execution_status && <ReviewStatus value={item.execution_status} />}
        </>}>
          {change ? <>
            <div className="review-facts">
              <Fact label={`${adviceActionLabels[change.action]} (股)`}>{Math.abs(change.quantity_delta).toLocaleString("zh-CN")}</Fact>
              <Fact label={change.price_source === "estimated" ? "估算价 (元)" : "成交价 (元)"}>{formatMoney(change.price)}</Fact>
              <Fact label="调仓金额 (元)">{reviewAmount(change.amount)}</Fact>
            </div>
            {item && <Reason>{change.note}</Reason>}
          </> : market ? <div>{marketDirectionLabels[market.position_direction ?? ""] || "未标注"}
            {market.stock_ratio_before != null && market.stock_ratio_after != null && ` · ${Math.round(market.stock_ratio_before * 100)}% → ${Math.round(market.stock_ratio_after * 100)}%`}</div> :
            <div>{item && (item.action === "add" || item.action === "reduce" ? adviceTriggerLabel(item, "建议价") : "无需调仓")}
              {item?.executed_quantity ? ` · 已执行 ${item.executed_quantity.toLocaleString("zh-CN")} 股` : ""}</div>}
        </Step>
        <Step icon={<LineChartOutlined />} title="结果" extra={<ReviewStatus value={status} />}>
          {change ? <>
            {pending && <div className="review-quiet">{change.to_date_days === 0 ? "成交当日，满 20 日评估" : change.to_date_days != null && change.to_date_days < 20 ? `已过 ${change.to_date_days} 个交易日，满 20 日评估` : "20 日评估数据待补齐"}</div>}
            <div className="review-facts is-result">
              <Fact label={pending ? "至今方向收益" : "20 日方向收益"}>{reviewPercent(pending ? change.effect_to_date : change.effect_20d)}</Fact>
              <Fact label={pending ? "至今影响 (元)" : "20 日影响 (元)"}>{reviewAmount(pending ? positionChangeToDateAmount(change) : change.impact_20d, true)}</Fact>
            </div>
            <ChangeChart change={change} />
          </> : <>
            <div className="review-facts is-result">
              <Fact label={risk ? "标的 20 日" : market ? "沪深300 · 5 日" : "5 日方向收益"}>{reviewPercent(risk ? entry.twenty : entry.five)}</Fact>
              <Fact label={risk || market ? "沪深300 · 20 日" : "20 日方向收益"}>{reviewPercent(risk ? item?.benchmark_return_20d : entry.twenty)}</Fact>
            </div>
            {risk && entry.impact != null && <div className="review-quiet">相对沪深300 {reviewExcessPoints(entry.impact)}</div>}
            {entry.inclusion && entry.inclusion !== "pending" && <div className="review-quiet">{inclusionLabels[entry.inclusion]}</div>}
            {market?.verdict && !market.counted && <div className="review-quiet">连续同向判断，未重复计入</div>}
          </>}
        </Step>
      </div>
      {reading && report?.report_id && <ReportReader report={report} onClose={() => setReading(false)} />}
    </aside>
  );
}
