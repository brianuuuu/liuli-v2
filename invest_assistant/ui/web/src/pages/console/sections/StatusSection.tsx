import { Col, Row, Statistic } from "antd";
import type { EChartsOption } from "echarts";
import type { ReactNode } from "react";
import { useCallback, useMemo, useState } from "react";
import { getAiLogDailyUsage, getDataSources, getSystemStatus } from "../../../api/console";
import { useLiuliTheme } from "../../../app/theme";
import { ChartCard } from "../../../components/charts/ChartCard";
import { chartGridColor } from "../../../components/charts/chartTheme";
import { themeColors } from "../../../app/themeColors";
import { WorkbenchCard } from "../../../components/common/WorkbenchCard";
import { useAsyncData } from "../../../hooks/useAsyncData";

const USAGE_DAY_OPTIONS = [7, 14, 30] as const;
type UsageDays = (typeof USAGE_DAY_OPTIONS)[number];

const HEALTH_TEXT: Record<string, string> = {
  ok: "正常",
  error: "异常",
  unknown: "未知"
};

const MCP_TEXT: Record<string, string> = {
  ok: "正常",
  disabled: "已停用",
  not_configured: "未配置",
  unknown: "未知"
};

function healthColor(value: string) {
  if (value === "ok") return "var(--ll-success)";
  if (value === "unknown" || value === "not_configured") return "var(--ll-muted)";
  return "var(--ll-danger)";
}

function compactNumber(value: number) {
  const trim = (num: number) => String(Number(num.toFixed(1)));
  if (Math.abs(value) >= 1_000_000) return `${trim(value / 1_000_000)}M`;
  if (Math.abs(value) >= 1_000) return `${trim(value / 1_000)}k`;
  return String(value);
}

function CardNote({ children }: { children: ReactNode }) {
  return <div style={{ marginTop: 6, fontSize: 12, color: "var(--ll-muted)", lineHeight: 1.5 }}>{children}</div>;
}

type TooltipRow = { color: string; seriesName: string; value: number; axisValue: string };

export function StatusSection() {
  const { resolvedMode } = useLiuliTheme();
  const [usageDays, setUsageDays] = useState<UsageDays>(14);
  const status = useAsyncData(useCallback(getSystemStatus, []), {
    api: "unknown",
    database: "unknown",
    mcp: { status: "unknown", clients: 0, enabled_clients: 0, tools: 0, debug_log: "unknown" }
  });
  const dataSources = useAsyncData(useCallback(getDataSources, []), []);
  const usage = useAsyncData(useCallback(() => getAiLogDailyUsage(usageDays), [usageDays]), []);

  const mcp = status.data.mcp;
  const days = usage.data;
  const totalTokens = days.reduce((sum, item) => sum + item.total_tokens, 0);
  const totalRequests = days.reduce((sum, item) => sum + item.requests, 0);
  const totalSourceRecords = dataSources.data.reduce((sum, item) => sum + Number(item.record_count || 0), 0);

  const dark = resolvedMode === "dark";
  const gridLine = chartGridColor(resolvedMode);
  const colors = themeColors(resolvedMode);
  const axisText = colors.muted;
  const strongText = colors.text;
  // 卡片底色：堆叠段之间的间隙用底色挖出来，而不是给柱子描一圈对比色边
  const surface = colors.panel;
  // 验证过的分类色槽 1/2（validate_palette.js 明暗双模式六项全过）
  // 主体蓝比默认槽位再压一档，大面积铺色不刺眼；强调橙保持不变，保证小色块仍能跳出来
  const seriesBlue = dark ? "#2f7ad0" : "#256abf";
  const seriesBlueRgb = dark ? "47,122,208" : "37,106,191";
  const seriesOrange = dark ? "#d95926" : "#eb6834";
  const refLine = dark ? "rgba(255,255,255,0.22)" : "rgba(15,23,42,0.18)";
  const avgTokens = days.length ? Math.round(totalTokens / days.length) : 0;
  const avgRequests = days.length ? Math.round(totalRequests / days.length) : 0;

  // 提示框跟随主题，暗色下不再是白底
  const tooltipBase = useMemo(
    () => ({
      appendToBody: true,
      confine: true,
      backgroundColor: dark ? colors.panelSubtle : colors.panel,
      borderColor: colors.border,
      borderWidth: 1,
      padding: [10, 12],
      textStyle: { color: strongText, fontSize: 12 },
      extraCssText: `border-radius:7px;box-shadow:0 6px 20px ${dark ? "rgba(0,0,0,0.45)" : "rgba(15,23,42,0.10)"};`
    }),
    [dark, strongText, colors.panelSubtle, colors.panel, colors.border]
  );

  // 数值是主角、系列名是配角；系列用一小段线标识而不是实心色块
  const renderTooltip = useCallback(
    (params: unknown, withTotal: boolean) => {
      const list = (Array.isArray(params) ? params : [params]) as TooltipRow[];
      if (!list.length) return "";
      const divider = colors.border;
      const key = (color: string) =>
        `<span style="display:inline-block;width:10px;height:2px;border-radius:1px;background:${color};margin-right:8px;vertical-align:middle"></span>`;
      const row = (color: string, name: string, value: number) =>
        `<div style="display:flex;align-items:center;line-height:22px">${key(color)}` +
        `<span style="color:${axisText}">${name}</span>` +
        `<span style="margin-left:auto;padding-left:24px;font-weight:600;font-variant-numeric:tabular-nums;color:${strongText}">${value.toLocaleString("zh-CN")}</span></div>`;
      const total = list.reduce((sum, item) => sum + Number(item.value || 0), 0);
      return (
        `<div style="min-width:150px">` +
        `<div style="color:${axisText};margin-bottom:2px;font-variant-numeric:tabular-nums">${list[0].axisValue}</div>` +
        list.map((item) => row(item.color, item.seriesName, Number(item.value || 0))).join("") +
        (withTotal
          ? `<div style="display:flex;line-height:22px;margin-top:4px;padding-top:4px;border-top:1px solid ${divider}">` +
            `<span style="color:${axisText}">合计</span>` +
            `<span style="margin-left:auto;padding-left:24px;font-weight:600;font-variant-numeric:tabular-nums;color:${strongText}">${total.toLocaleString("zh-CN")}</span></div>`
          : "") +
        `</div>`
      );
    },
    [axisText, strongText, colors.border]
  );

  const xAxisBase = useMemo(
    () => ({
      type: "category" as const,
      data: days.map((item) => item.date.slice(5)),
      axisLine: { lineStyle: { color: gridLine } },
      axisTick: { show: false },
      axisLabel: { color: axisText, fontSize: 10, margin: 10, hideOverlap: true }
    }),
    [days, axisText, gridLine]
  );

  const yAxisBase = useMemo(
    () => ({
      type: "value" as const,
      minInterval: 1,
      splitNumber: 4,
      axisLine: { show: false },
      // 网格退到背景：实线细线 + 更少的刻度层（虚线会被读成阈值线，只留给日均参考线）
      splitLine: { lineStyle: { color: gridLine } }
    }),
    [gridLine]
  );

  const markLineLabelBase = useMemo(
    () => ({
      position: "insideEndTop" as const,
      color: axisText,
      fontSize: 10,
      backgroundColor: surface,
      borderColor: gridLine,
      borderWidth: 1,
      borderRadius: 3,
      padding: [2, 5],
      distance: 4
    }),
    [axisText, surface, gridLine]
  );

  const buildAvgMarkLine = useCallback(
    (value: number, formatter: string) =>
      value > 0
        ? {
            silent: true,
            symbol: "none",
            lineStyle: { color: refLine, type: "dashed" as const, width: 1 },
            label: { ...markLineLabelBase, formatter },
            data: [{ yAxis: value }]
          }
        : undefined,
    [refLine, markLineLabelBase]
  );

  // 按已返回的数据点数决定柱宽/点径，切换天数时不会先用旧数据闪缩一次
  const dense = days.length > 14;

  const tokenOption = useMemo<EChartsOption>(
    () => ({
      xAxis: xAxisBase,
      yAxis: {
        ...yAxisBase,
        axisLabel: { color: axisText, fontSize: 10, formatter: (value: number) => compactNumber(value) }
      },
      grid: { top: 38, left: 8, right: 12, bottom: 4, containLabel: true },
      legend: {
        top: 0,
        left: 0,
        itemWidth: 8,
        itemHeight: 8,
        itemGap: 14,
        icon: "roundRect",
        itemStyle: { borderWidth: 0 },
        textStyle: { color: axisText, fontSize: 11 },
        data: ["输入 token", "输出 token"]
      },
      tooltip: {
        ...tooltipBase,
        trigger: "axis",
        axisPointer: {
          type: "shadow",
          shadowStyle: { color: dark ? "rgba(255,255,255,0.04)" : "rgba(15,23,42,0.04)" }
        },
        formatter: (params: unknown) => renderTooltip(params, true)
      },
      series: [
        {
          name: "输入 token",
          type: "bar",
          stack: "token",
          barMaxWidth: dense ? 10 : 18,
          barCategoryGap: dense ? "36%" : "42%",
          // 下段方头，顶部圆角留给堆叠最上面那段；1px 底色描边与上段拼出 2px 缝
          itemStyle: { color: seriesBlue, borderColor: surface, borderWidth: 1 },
          emphasis: { itemStyle: { opacity: 0.85 } },
          data: days.map((item) => item.prompt_tokens || null),
          markLine: buildAvgMarkLine(avgTokens, `日均 ${compactNumber(avgTokens)}`)
        },
        {
          name: "输出 token",
          type: "bar",
          stack: "token",
          barMaxWidth: dense ? 10 : 18,
          // 输出量只占几个百分点，保底 4px 扣掉 1px 描边仍有清晰色块，且不显厚重
          barMinHeight: 4,
          itemStyle: { color: seriesOrange, borderColor: surface, borderWidth: 1, borderRadius: [3, 3, 0, 0] },
          emphasis: { itemStyle: { opacity: 0.85 } },
          data: days.map((item) => item.completion_tokens || null)
        }
      ]
    }),
    [
      xAxisBase,
      yAxisBase,
      axisText,
      seriesBlue,
      seriesOrange,
      surface,
      days,
      dense,
      tooltipBase,
      renderTooltip,
      dark,
      avgTokens,
      buildAvgMarkLine
    ]
  );

  const requestOption = useMemo<EChartsOption>(
    () => ({
      xAxis: xAxisBase,
      yAxis: { ...yAxisBase, axisLabel: { color: axisText, fontSize: 10 } },
      // 与左图共用同一顶部留白和图例行，保证两张并排图的顶格网格线完全对齐
      grid: { top: 38, left: 8, right: 12, bottom: 4, containLabel: true },
      legend: {
        top: 0,
        left: 0,
        selectedMode: false,
        itemWidth: 12,
        itemHeight: 3,
        icon: "roundRect",
        // 避免继承折线端点的 2px 底色描边，把 3px 高的图例条吃掉
        itemStyle: { borderWidth: 0 },
        textStyle: { color: axisText, fontSize: 11 },
        data: ["调用次数"]
      },
      tooltip: {
        ...tooltipBase,
        trigger: "axis",
        axisPointer: { type: "line", lineStyle: { color: gridLine, width: 1 } },
        formatter: (params: unknown) => renderTooltip(params, false)
      },
      series: [
        {
          name: "调用次数",
          type: "line",
          smooth: false,
          symbol: "circle",
          symbolSize: dense ? 5 : 7,
          lineStyle: { color: seriesBlue, width: 2, cap: "round", join: "round" },
          // 端点带 2px 底色描环，交叠处仍然清晰
          itemStyle: { color: seriesBlue, borderColor: surface, borderWidth: 2 },
          areaStyle: {
            color: {
              type: "linear",
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: `rgba(${seriesBlueRgb},${dark ? 0.22 : 0.16})` },
                { offset: 1, color: `rgba(${seriesBlueRgb},0)` }
              ]
            }
          },
          markLine: buildAvgMarkLine(avgRequests, `日均 ${avgRequests} 次`),
          data: days.map((item) => item.requests)
        }
      ]
    }),
    [
      xAxisBase,
      yAxisBase,
      axisText,
      gridLine,
      seriesBlue,
      seriesBlueRgb,
      surface,
      days,
      dense,
      tooltipBase,
      renderTooltip,
      dark,
      avgRequests,
      buildAvgMarkLine
    ]
  );

  return (
    <>
      <Row gutter={[12, 12]} className="status-kpi-row">
        <Col span={6}>
          <WorkbenchCard className="status-metric-card">
            <Statistic
              title="接口服务"
              value={HEALTH_TEXT[status.data.api] || status.data.api}
              valueStyle={{ color: healthColor(status.data.api) }}
              loading={status.loading}
            />
          </WorkbenchCard>
        </Col>
        <Col span={6}>
          <WorkbenchCard className="status-metric-card">
            <Statistic
              title="数据库"
              value={HEALTH_TEXT[status.data.database] || status.data.database}
              valueStyle={{ color: healthColor(status.data.database) }}
              loading={status.loading}
            />
          </WorkbenchCard>
        </Col>
        <Col span={6}>
          <WorkbenchCard className="status-metric-card">
            <Statistic
              title="MCP 服务"
              value={MCP_TEXT[mcp.status] || mcp.status}
              valueStyle={{ color: healthColor(mcp.status) }}
              loading={status.loading}
            />
            <CardNote>
              已启用客户端 {mcp.enabled_clients} / 共 {mcp.clients} · 可用工具 {mcp.tools} 个
            </CardNote>
          </WorkbenchCard>
        </Col>
        <Col span={6}>
          <WorkbenchCard className="status-metric-card">
            <Statistic
              title="数据源"
              value={dataSources.data.length}
              suffix={<span className="status-card-unit">个</span>}
              loading={dataSources.loading}
            />
            {totalSourceRecords > 0 ? (
              <CardNote>累计 {totalSourceRecords.toLocaleString("zh-CN")} 条记录</CardNote>
            ) : null}
          </WorkbenchCard>
        </Col>
      </Row>
      <div className="status-usage-bar">
        <span className="status-usage-heading">AI 用量趋势</span>
        <div className="portfolio-range-group" role="group" aria-label="AI 用量统计天数">
          {USAGE_DAY_OPTIONS.map((d) => (
            <button
              key={d}
              type="button"
              className={usageDays === d ? "portfolio-range-btn active" : "portfolio-range-btn"}
              aria-pressed={usageDays === d}
              onClick={() => setUsageDays(d)}
            >
              近 {d} 天
            </button>
          ))}
        </div>
      </div>
      <Row gutter={[12, 12]}>
        <Col span={12}>
          <ChartCard
            title={`近 ${usageDays} 天 Token 用量`}
            extra={
              <span className="portfolio-chart-summary">
                合计 <b>{totalTokens.toLocaleString("zh-CN")}</b>
              </span>
            }
            option={tokenOption}
            height={240}
          />
        </Col>
        <Col span={12}>
          <ChartCard
            title={`近 ${usageDays} 天 AI 调用次数`}
            extra={
              <span className="portfolio-chart-summary">
                合计 <b>{totalRequests.toLocaleString("zh-CN")}</b> 次
              </span>
            }
            option={requestOption}
            height={240}
          />
        </Col>
      </Row>
    </>
  );
}
