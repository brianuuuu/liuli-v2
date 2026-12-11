import { existsSync, readFileSync } from "node:fs";
import { Buffer } from "node:buffer";
import ts from "../../../../node_modules/typescript/lib/typescript.js";

const overviewPath = "invest_assistant/ui/web/src/pages/market-radar/sections/OverviewSection.tsx";
const helperPath = "invest_assistant/ui/web/src/pages/market-radar/sections/overviewRisingRankings.ts";
const apiPath = "invest_assistant/ui/web/src/api/marketRadar.ts";
const cssPath = "invest_assistant/ui/web/src/styles/global.css";

if (!existsSync(helperPath)) {
  throw new Error("Overview rising ranking helper must exist");
}

const overview = readFileSync(overviewPath, "utf8");
const api = readFileSync(apiPath, "utf8");
const css = readFileSync(cssPath, "utf8");
const helperSource = readFileSync(helperPath, "utf8");

const compiled = ts.transpileModule(helperSource, {
  compilerOptions: {
    module: ts.ModuleKind.ES2020,
    target: ts.ScriptTarget.ES2020
  }
}).outputText;
const helper = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`);

// 1. 看板窗口仅保留 7d / 30d，不再展示低价值 24h 异动
if (helper.risingWindows.map((item) => item.value).join(",") !== "7d,30d") {
  throw new Error(`Expected risingWindows to only include 7d and 30d, got ${helper.risingWindows.map((item) => item.value).join(",")}`);
}

// 2. 高位名次跃迁（#15->#5，+10）权重必须高于尾部名次差（#100->#60，+40）
const velocityCompareRows = [
  { id: 1, rank_no: 5, previous_rank_no: 15, heat_score: 40, trigger_count: 35, rank_change: 10, rank_movement: "up", tag_id: 1, window_type: "7d", stat_time: "2026-06-01T09:30:00" },
  { id: 2, rank_no: 60, previous_rank_no: 100, heat_score: 8, trigger_count: 8, rank_change: 40, rank_movement: "up", tag_id: 2, window_type: "7d", stat_time: "2026-06-01T09:30:00" },
  { id: 3, rank_no: 10, previous_rank_no: null, heat_score: 28, trigger_count: 24, rank_change: null, rank_movement: "new", tag_id: 3, window_type: "7d", stat_time: "2026-06-01T09:30:00" },
  { id: 4, rank_no: 30, previous_rank_no: 31, heat_score: 12, trigger_count: 10, rank_change: 1, rank_movement: "up", tag_id: 4, window_type: "7d", stat_time: "2026-06-01T09:30:00" }
];
const velocitySorted = helper.risingTopRows(velocityCompareRows);
if (velocitySorted.map((item) => item.id).indexOf(1) > velocitySorted.map((item) => item.id).indexOf(2)) {
  throw new Error(`Expected top-tier climb (#15->#5) to rank above tail climb (#100->#60), got ${velocitySorted.map((item) => item.id).join(",")}`);
}
if (velocitySorted.map((item) => item.id).indexOf(3) > velocitySorted.map((item) => item.id).indexOf(4)) {
  throw new Error(`Expected high-rank burst new entry (#10) to rank above tiny +1 rise, got ${velocitySorted.map((item) => item.id).join(",")}`);
}

// 3. 大词池中过滤 200 名开外的尾部低频抖动（升温与降温）
const denseRows = Array.from({ length: 120 }, (_, idx) => ({
  id: idx + 1,
  rank_no: idx + 1,
  previous_rank_no: idx + 1,
  heat_score: Math.max(1, 120 - idx),
  trigger_count: Math.max(1, 120 - idx),
  rank_change: 0,
  rank_movement: "flat",
  tag_id: idx + 1,
  window_type: "7d",
  stat_time: "2026-06-01T09:30:00"
}));
// 尾部噪声升温（#118->#95）和尾部噪声降温（#95->#119）应被过滤
denseRows[94] = { ...denseRows[94], rank_no: 95, previous_rank_no: 118, rank_change: 23, rank_movement: "up", trigger_count: 2, heat_score: 2 };
denseRows[118] = { ...denseRows[118], rank_no: 119, previous_rank_no: 95, rank_change: -24, rank_movement: "down", trigger_count: 1, heat_score: 1 };
// 有效区真实主线升温（#30->#10）和降温（#8->#22）应保留
denseRows[9] = { ...denseRows[9], rank_no: 10, previous_rank_no: 30, rank_change: 20, rank_movement: "up", trigger_count: 25, heat_score: 22 };
denseRows[21] = { ...denseRows[21], rank_no: 22, previous_rank_no: 8, rank_change: -14, rank_movement: "down", trigger_count: 14, heat_score: 12 };

const denseRising = helper.risingTopRows(denseRows);
const denseCooling = helper.coolingTopRows(denseRows);
if (denseRising.map((item) => item.id).join(",") !== "10") {
  throw new Error(`Expected dense rising list to keep only active-zone rise #10, got ${denseRising.map((item) => item.id).join(",")}`);
}
if (denseCooling.map((item) => item.id).join(",") !== "22") {
  throw new Error(`Expected dense cooling list to filter tail churn and keep #22, got ${denseCooling.map((item) => item.id).join(",")}`);
}

// 4. 默认截断 Top 10
const twelveRisingRows = Array.from({ length: 12 }, (_, idx) => ({
  id: idx + 1,
  rank_no: idx + 1,
  previous_rank_no: idx + 5,
  heat_score: 20 - idx,
  trigger_count: 20 - idx,
  rank_change: 4,
  rank_movement: "up",
  tag_id: idx + 1,
  window_type: "7d",
  stat_time: "2026-06-01T09:30:00"
}));
if (helper.risingTopRows(twelveRisingRows).length !== 10) {
  throw new Error("Expected risingTopRows to limit to 10 rows by default");
}

const twelveCoolingRows = Array.from({ length: 12 }, (_, idx) => ({
  id: idx + 1,
  rank_no: idx + 5,
  previous_rank_no: idx + 1,
  heat_score: 20 - idx,
  trigger_count: 20 - idx,
  rank_change: -4,
  rank_movement: "down",
  tag_id: idx + 1,
  window_type: "7d",
  stat_time: "2026-06-01T09:30:00"
}));
if (helper.coolingTopRows(twelveCoolingRows).length !== 10) {
  throw new Error("Expected coolingTopRows to limit to 10 rows by default");
}

// 5. 文本格式化断言
if (helper.formatRankMovement({ rank_change: 4, rank_movement: "up" }) !== "↑ 4") {
  throw new Error("Expected positive rank movement to display as rank rise text");
}
if (helper.formatRankMovement({ rank_change: -2, rank_movement: "down" }) !== "↓ 2") {
  throw new Error("Expected negative rank movement to display as rank fall text");
}
if (helper.formatRankMovement({ rank_change: null, rank_movement: "new" }) !== "新进") {
  throw new Error("Expected new rank movement to display as new entry");
}
if (helper.formatCurrentRank({ rank_no: 12 }) !== "第 12 名") {
  throw new Error("Expected current rank to display as 第 12 名");
}
if (helper.formatRankJourney({ rank_no: 6, previous_rank_no: 20 }) !== "#20→#6") {
  throw new Error("Expected rank journey to display as #20→#6");
}
if (helper.formatRankJourney({ rank_no: 12, previous_rank_no: null }) !== "第 12 名") {
  throw new Error("Expected new entry journey to fall back to 第 12 名");
}

// 6. 单卡合并与结构约束
if (overview.includes("24h 热度排行")) {
  throw new Error("Overview should no longer render the 24h heat ranking chart");
}
if (overview.includes("Segmented")) {
  throw new Error("Overview heat board should use the shared toolbar button segmented style instead of raw Segmented");
}
if (!overview.includes("heat-board-segmented") || !overview.includes("toolbar-status-buttons") || !overview.includes("toolbar-filter-button")) {
  throw new Error("Overview heat board should use the shared segmented button classes");
}
if (!overview.includes("热度异动榜") || !overview.includes("heat-direction-switch")) {
  throw new Error("Overview should merge rising and cooling into a single 热度异动榜 card with direction switch");
}
if (!overview.includes("market-rising-name-rank") || !overview.includes("formatRankJourney(item)")) {
  throw new Error("Overview heat board should render the rank journey after each item name");
}

const risingListRule = css.match(/\.market-rising-list \{[\s\S]*?\}/)?.[0] || "";
if (!risingListRule.includes("align-content: start") || !risingListRule.includes("min-width: 0")) {
  throw new Error("Heat ranking columns should stay top-aligned and shrinkable");
}
const risingCardBodyRule = css.match(/\.market-rising-card-body \{[\s\S]*?\}/)?.[0] || "";
if (!risingCardBodyRule.includes("auto-fit") || !risingCardBodyRule.includes("minmax(min(")) {
  throw new Error("Overview heat board columns should automatically wrap as the card narrows");
}
const risingListRowsItemRule = css.match(/\.market-rising-list-rows \.compact-list-row \{[\s\S]*?\}/)?.[0] || "";
if (!risingListRowsItemRule.includes("min-width: 0")) {
  throw new Error("Overview heat board item tiles should not force horizontal overflow");
}
const risingRowLabelRule = css.match(/\.market-rising-row-label \{[\s\S]*?\}/)?.[0] || "";
if (!risingRowLabelRule.includes("flex: 1 1 auto") || !risingRowLabelRule.includes("overflow: hidden")) {
  throw new Error("Overview heat board label area should shrink and clip before overlapping the movement value");
}
const risingNameRule = css.match(/\.market-rising-name \{[\s\S]*?\}/)?.[0] || "";
if (!risingNameRule.includes("flex: 1 1 auto") || !risingNameRule.includes("text-overflow: ellipsis")) {
  throw new Error("Overview heat board names should keep single-line ellipsis in narrow cards");
}
const risingMovementRule = css.match(/\.market-rising-list-rows \.track-change \{[\s\S]*?\}/)?.[0] || "";
if (!risingMovementRule.includes("flex: 0 0 auto")) {
  throw new Error("Overview heat board movement value should stay fixed at the right edge");
}
const heatSegmentedContainerRule = css.match(/\.workbench-card \.ant-card-extra \.heat-board-segmented \{[\s\S]*?\}/)?.[0] || "";
if (heatSegmentedContainerRule.includes("border:")) {
  throw new Error("Heat board segmented container should not render an outer border");
}
if (!api.includes('export type RankingWindow = "24h" | "7d" | "30d"')) {
  throw new Error("RankingWindow should still expose 24h, 7d, and 30d for full rankings and trend drawer");
}
