import { existsSync, readFileSync } from "node:fs";
import { Buffer } from "node:buffer";
import ts from "../../../../node_modules/typescript/lib/typescript.js";

const overviewPath = "invest_assistant/ui/web/src/pages/market-radar/sections/OverviewSection.tsx";
const helperPath = "invest_assistant/ui/web/src/pages/market-radar/sections/overviewRisingRankings.ts";
const navigationPath = "invest_assistant/ui/web/src/app/navigation.tsx";
const apiPath = "invest_assistant/ui/web/src/api/marketRadar.ts";
const cssPath = "invest_assistant/ui/web/src/styles/global.css";

if (!existsSync(helperPath)) {
  throw new Error("Overview rising ranking helper must exist");
}

const overview = readFileSync(overviewPath, "utf8");
const navigation = readFileSync(navigationPath, "utf8");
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

// 2. 高位名次跃迁与高热度主线跃迁权重应高于低热度尾部爬升和弱新进项
const velocityCompareRows = [
  { id: 1, rank_no: 5, previous_rank_no: 15, heat_score: 40, trigger_count: 35, rank_change: 10, rank_movement: "up", tag_id: 1, window_type: "7d", stat_time: "2026-06-01T09:30:00" },
  { id: 2, rank_no: 60, previous_rank_no: 100, heat_score: 8, trigger_count: 8, rank_change: 40, rank_movement: "up", tag_id: 2, window_type: "7d", stat_time: "2026-06-01T09:30:00" },
  { id: 3, rank_no: 10, previous_rank_no: null, heat_score: 28, trigger_count: 24, rank_change: null, rank_movement: "new", tag_id: 3, window_type: "7d", stat_time: "2026-06-01T09:30:00" },
  { id: 4, rank_no: 30, previous_rank_no: 31, heat_score: 12, trigger_count: 10, rank_change: 1, rank_movement: "up", tag_id: 4, window_type: "7d", stat_time: "2026-06-01T09:30:00" },
  { id: 5, rank_no: 7, previous_rank_no: 10, heat_score: 37.5, trigger_count: 54, rank_change: 3, rank_movement: "up", tag_id: 5, window_type: "7d", stat_time: "2026-06-01T09:30:00" },
  { id: 6, rank_no: 60, previous_rank_no: 93, heat_score: 5.4, trigger_count: 9, rank_change: 33, rank_movement: "up", tag_id: 6, window_type: "7d", stat_time: "2026-06-01T09:30:00" }
];
const velocitySorted = helper.risingTopRows(velocityCompareRows);
if (velocitySorted.map((item) => item.id).indexOf(1) > velocitySorted.map((item) => item.id).indexOf(2)) {
  throw new Error(`Expected top-tier climb (#15->#5) to rank above tail climb (#100->#60), got ${velocitySorted.map((item) => item.id).join(",")}`);
}
if (velocitySorted.map((item) => item.id).indexOf(3) > velocitySorted.map((item) => item.id).indexOf(4)) {
  throw new Error(`Expected high-rank burst new entry (#10) to rank above tiny +1 rise, got ${velocitySorted.map((item) => item.id).join(",")}`);
}
if (velocitySorted.map((item) => item.id).indexOf(5) > velocitySorted.map((item) => item.id).indexOf(6)) {
  throw new Error(`Expected high-heat top move (#10->#7, 37.5) to outrank low-heat tail move (#93->#60, 5.4), got ${velocitySorted.map((item) => item.id).join(",")}`);
}

// 3. 稀疏池过滤低热度噪声，并避免弱新进压过强升温项
const sparseRows = [
  { id: 11, rank_no: 4, previous_rank_no: 8, heat_score: 7.4, trigger_count: 12, rank_change: 4, rank_movement: "up", tag_id: 11, window_type: "7d", stat_time: "2026-06-01T09:30:00" },
  { id: 12, rank_no: 22, previous_rank_no: null, heat_score: 1.9, trigger_count: 3, rank_change: null, rank_movement: "new", tag_id: 12, window_type: "7d", stat_time: "2026-06-01T09:30:00" },
  { id: 13, rank_no: 17, previous_rank_no: null, heat_score: 0.7, trigger_count: 1, rank_change: null, rank_movement: "new", tag_id: 13, window_type: "7d", stat_time: "2026-06-01T09:30:00" },
  { id: 14, rank_no: 30, previous_rank_no: 36, heat_score: 0.8, trigger_count: 1, rank_change: 6, rank_movement: "up", tag_id: 14, window_type: "7d", stat_time: "2026-06-01T09:30:00" }
];
const sparseRising = helper.risingTopRows(sparseRows);
if (sparseRising.map((item) => item.id).join(",") !== "11,12") {
  throw new Error(`Expected sparse rising list to filter heat < 1.5 noise and rank strong climb above weak new entry, got ${sparseRising.map((item) => item.id).join(",")}`);
}

// 4. 大词池中过滤尾部低频抖动（升温与降温）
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

// 5. 默认截断 Top 10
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

// 6. 文本格式化与样式类名断言
if (helper.formatRankMovement({ rank_change: 4, rank_movement: "up" }) !== "↑ 4") {
  throw new Error("Expected positive rank movement to display as rank rise text");
}
if (helper.formatRankMovement({ rank_change: -2, rank_movement: "down" }) !== "↓ 2") {
  throw new Error("Expected negative rank movement to display as rank fall text");
}
if (helper.formatRankMovement({ rank_change: null, rank_movement: "new" }) !== "新进") {
  throw new Error("Expected new rank movement to display as new entry");
}
if (helper.rankMovementClass({ rank_change: null, rank_movement: "new" }) !== "new") {
  throw new Error("Expected new rank movement to use dedicated muted new style class");
}
if (helper.formatCurrentRank({ rank_no: 12 }) !== "第 12 名") {
  throw new Error("Expected current rank to display as 第 12 名");
}
if (helper.formatRankJourney({ rank_no: 6, previous_rank_no: 20 }) !== "#20→#6") {
  throw new Error("Expected rank journey to display as #20→#6");
}
if (helper.formatRankJourney({ rank_no: 12, previous_rank_no: null }) !== "#12") {
  throw new Error("Expected new entry journey to use unified #12 format");
}

// 7. 单卡结构、列对齐、去半截条与热度榜整合约束
if (overview.includes("24h 热度排行")) {
  throw new Error("Overview should no longer render the 24h heat ranking chart");
}
if (overview.includes("Segmented")) {
  throw new Error("Overview heat board should use the shared toolbar button segmented style instead of raw Segmented");
}
if (!overview.includes("heat-board-segmented") || !overview.includes("toolbar-status-buttons") || !overview.includes("toolbar-filter-button")) {
  throw new Error("Overview heat board should use the shared segmented button classes");
}
if (!overview.includes("热度异动榜") || !overview.includes("heat-direction-switch") || !overview.includes("heat-board-controls")) {
  throw new Error("Overview should render 热度异动榜 with direction switch and grouped window controls");
}
if (!overview.includes("market-rising-col-head") || !overview.includes("market-rising-grid-row") || !overview.includes("market-rising-pill")) {
  throw new Error("Overview heat board should use aligned grid columns and unified movement pills");
}
if (overview.includes("market-rising-move-bar")) {
  throw new Error("Overview heat board should not clip movement arrows with partial inline bars");
}
if (!overview.includes("<RankingsSection") || !overview.includes("完整榜单")) {
  throw new Error("Overview should embed RankingsSection below the heat anomaly board with view-all links");
}
if (/key:\s*"rankings"/.test(navigation)) {
  throw new Error("Market radar navigation should no longer expose a separate rankings tab");
}

const risingGridRule = css.match(/\.market-rising-grid-row \{[\s\S]*?\}/)?.[0] || "";
if (!risingGridRule.includes("display: grid") || !risingGridRule.includes("grid-template-columns:")) {
  throw new Error("Heat anomaly rows should share a fixed-column CSS grid");
}
const risingNameRule = css.match(/\.market-rising-name \{[\s\S]*?\}/)?.[0] || "";
if (!risingNameRule.includes("text-overflow: ellipsis")) {
  throw new Error("Overview heat board names should keep single-line ellipsis");
}
if (!api.includes('export type RankingWindow = "24h" | "7d" | "30d"')) {
  throw new Error("RankingWindow should still expose 24h, 7d, and 30d for full rankings and trend drawer");
}
