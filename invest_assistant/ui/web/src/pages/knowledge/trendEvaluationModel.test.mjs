import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

function loadTsModule(relativeUrl) {
  const source = readFileSync(new URL(relativeUrl, import.meta.url), "utf8");
  return ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022
    }
  }).outputText;
}

const tempDir = mkdtempSync(join(tmpdir(), "liuli-trend-eval-"));
writeFileSync(join(tempDir, "themeColors.mjs"), loadTsModule("../../app/themeColors.ts"));
writeFileSync(join(tempDir, "stockChartPalette.mjs"), loadTsModule("../stock-analysis/stockChartPalette.ts"));
writeFileSync(
  join(tempDir, "trendPresentation.mjs"),
  loadTsModule("../stock-analysis/trendPresentation.ts").replace("./stockChartPalette.ts", "./stockChartPalette.mjs")
);
const modelSource = loadTsModule("./trendEvaluationModel.ts")
  .replace("../../app/themeColors.ts", "./themeColors.mjs")
  .replace("../stock-analysis/stockChartPalette.ts", "./stockChartPalette.mjs")
  .replace("../stock-analysis/trendPresentation.ts", "./trendPresentation.mjs");
const modelPath = join(tempDir, "trendEvaluationModel.mjs");
writeFileSync(modelPath, modelSource);

const mod = await import(pathToFileURL(modelPath));

assert.equal(mod.formatWeekLabel({ week_start: "2026-12-21", week_end: "2026-12-25" }), "12-21–25");
assert.equal(mod.formatWeekLabel({ week_start: "2026-11-30", week_end: "2026-12-04" }), "11-30–12-04");
assert.equal(mod.formatSignedPct(0.0185), "+1.85%");
assert.equal(mod.formatSignedPct(-0.022), "−2.20%");
assert.equal(mod.formatExcessPct(0.0405), "+4.05pct");
assert.equal(mod.formatSignedPct(null), "—");

const items = [
  { stock_id: 1, stock_code: "688008", stock_name: "澜起科技", pool_status: "focused", suggested_group: "focused", main_track: "半导体存储", stock_stage: "收复短期平台", trend_level: "T0", next_trend_level: "T2", research_date: "2026-12-18", weekly_return: -0.0931, excess_return: -0.0711 },
  { stock_id: 2, stock_code: "300866", stock_name: "安克创新", pool_status: "focused", suggested_group: "candidate", main_track: "消费电子出海", stock_stage: "放量修复", trend_level: "T2", next_trend_level: "T1", research_date: "2026-12-18", weekly_return: -0.03, excess_return: -0.008 },
  { stock_id: 3, stock_code: "600055", stock_name: "万东医疗", pool_status: "watching", suggested_group: "watching", main_track: "医疗影像", stock_stage: "底部盘整", trend_level: "T5", next_trend_level: "T3", research_date: "2026-12-10", weekly_return: 0.0189, excess_return: 0.0409 },
  { stock_id: 4, stock_code: "002364", stock_name: "中恒电气", pool_status: "candidate", suggested_group: "watching", main_track: "算力电源", stock_stage: "破位下行", trend_level: "T3", next_trend_level: "T4", research_date: "2026-12-18", weekly_return: -0.1544, excess_return: -0.1324 },
  { stock_id: 5, stock_code: "301080", stock_name: "百普赛斯", pool_status: "focused", suggested_group: "focused", main_track: "生命科学试剂", stock_stage: "突破新高", trend_level: "T2", next_trend_level: "T2", research_date: "2026-12-19", weekly_return: 0.2279, excess_return: 0.2499 }
];

assert.deepEqual(
  mod.filterDrillItems(items, null, "upgraded").map((x) => x.stock_code),
  ["300866", "600055"]
);
assert.deepEqual(
  mod.filterDrillItems(items, null, "downgraded").map((x) => x.stock_code),
  ["688008", "002364"]
);
assert.deepEqual(
  mod.filterDrillItems(items, "T0", "all").map((x) => x.stock_code),
  ["688008"]
);
assert.deepEqual(
  mod.filterDrillItems(items, null, "all", "试剂").map((x) => x.stock_code),
  ["301080"]
);
assert.deepEqual(
  mod.filterDrillItems(items, null, "all", "重点").map((x) => x.stock_code),
  ["688008", "300866", "301080"]
);
assert.deepEqual(
  mod.filterDrillItems(items, null, "all", "688008").map((x) => x.stock_code),
  ["688008"]
);
assert.deepEqual(mod.countDrillBuckets(items, null), { all: 5, upgraded: 2, downgraded: 2 });
assert.deepEqual(mod.countDrillBuckets(items, "T2"), { all: 2, upgraded: 1, downgraded: 0 });
assert.deepEqual(mod.countDrillBuckets(items, null, "观察"), { all: 1, upgraded: 1, downgraded: 0 });

assert.deepEqual(
  mod.sortDrillItemsDefault(items, "all").map((x) => x.stock_code),
  ["688008", "301080", "300866", "002364", "600055"],
  "default 'all' sort orders by trend level asc then weekly_return desc"
);
assert.deepEqual(
  mod.sortDrillItemsDefault(mod.filterDrillItems(items, null, "upgraded"), "upgraded").map((x) => x.stock_code),
  ["600055", "300866"],
  "upgraded sort puts larger upgrade delta (+2) before (+1)"
);
assert.deepEqual(
  mod.sortDrillItemsDefault(mod.filterDrillItems(items, null, "downgraded"), "downgraded").map((x) => x.stock_code),
  ["688008", "002364"],
  "downgraded sort puts larger drop delta (-2) before (-1)"
);

assert.equal(mod.poolStatusRank("focused"), 0);
assert.equal(mod.poolStatusRank("candidate"), 1);
assert.equal(mod.poolStatusRank("watching"), 2);
assert.equal(mod.poolStatusRank(null), null);

assert.deepEqual(mod.describeLevelShift("T2", "T3"), { direction: "down", delta: -1, label: "T3 ↓" });
assert.deepEqual(mod.describeLevelShift("T2", "T4"), { direction: "down", delta: -2, label: "T4 ↓2" });
assert.deepEqual(mod.describeLevelShift("T3", "T2"), { direction: "up", delta: 1, label: "T2 ↑" });
assert.deepEqual(mod.describeLevelShift("T4", "T2"), { direction: "up", delta: 2, label: "T2 ↑2" });
assert.deepEqual(mod.describeLevelShift("T2", "T2"), { direction: "same", delta: 0, label: "T2" });
assert.deepEqual(mod.describeLevelShift("T2", null), { direction: "none", delta: 0, label: "—" });

// AntD multiplies sorter return by -1 when sortOrder === "descend"; null should stay last in both directions.
assert.ok(mod.compareNullableNumber(null, 0.05, "ascend") > 0, "ascend keeps null last");
assert.ok(-mod.compareNullableNumber(null, 0.05, "descend") > 0, "descend keeps null last after AntD negation");
assert.ok(mod.compareNullableNumber(-0.02, 0.05, "ascend") < 0);

assert.equal(mod.formatShortDate("2026-12-19"), "12-19");
assert.equal(mod.snapshotAgeDays("2026-12-10", "2026-12-20"), 10);
assert.equal(mod.snapshotAgeDays("2026-12-19", "2026-12-20"), 1);
assert.equal(mod.snapshotAgeDays("2026-12-13", "2026-12-20"), 7);
assert.ok(mod.snapshotAgeDays("2026-12-10", "2026-12-20") > mod.STALE_SNAPSHOT_DAYS);
assert.ok(mod.snapshotAgeDays("2026-12-13", "2026-12-20") <= mod.STALE_SNAPSHOT_DAYS);

assert.equal(mod.matrixCellHeatBg(0.002), undefined);
assert.match(mod.matrixCellHeatBg(0.08), /--ll-up/);
assert.match(mod.matrixCellHeatBg(-0.08), /--ll-down/);

const sampleWeek = {
  week_key: "2026-12-21..2026-12-25",
  week_start: "2026-12-21",
  week_end: "2026-12-25",
  base_date: "2026-12-18",
  snapshot_cutoff: "2026-12-20",
  trading_days: 5,
  benchmark_return: -0.022,
  total_stocks: 4,
  excluded_missing_bar_count: 0,
  groups: [
    { level: "T0", count: 2, mean_return: -0.0128, median_return: -0.0128, excess_mean: 0.0092, excess_median: 0.0092, up_count: 1, beat_benchmark_count: 1 },
    { level: "T1", count: 0, mean_return: null, median_return: null, excess_mean: null, excess_median: null, up_count: 0, beat_benchmark_count: 0 },
    { level: "T2", count: 0, mean_return: null, median_return: null, excess_mean: null, excess_median: null, up_count: 0, beat_benchmark_count: 0 },
    { level: "T3", count: 0, mean_return: null, median_return: null, excess_mean: null, excess_median: null, up_count: 0, beat_benchmark_count: 0 },
    { level: "T4", count: 1, mean_return: -0.1544, median_return: -0.1544, excess_mean: -0.1324, excess_median: -0.1324, up_count: 0, beat_benchmark_count: 0 },
    { level: "T5", count: 1, mean_return: 0.0189, median_return: 0.0189, excess_mean: 0.0409, excess_median: 0.0409, up_count: 1, beat_benchmark_count: 1 }
  ],
  items
};

const barOption = mod.buildWeeklyBarOption(sampleWeek, "mean", "T0", "light");
assert.equal(barOption.xAxis.data[0], "T0 (2)");
assert.equal(barOption.series[0].markLine.data[0].yAxis, -2.2);
assert.equal(barOption.series[0].data[0].label.position, "bottom", "negative bar label must sit below bar");
assert.equal(barOption.series[0].data[5].label.position, "top", "positive bar label must sit above bar");

assert.equal(mod.findRevisionWeekKey([sampleWeek], "2026-12-22T10:00:00+08:00"), "2026-12-21..2026-12-25");
assert.equal(mod.findRevisionWeekKey([sampleWeek], "2026-10-01T10:00:00+08:00"), null);

const navSource = readFileSync(new URL("../../app/navigation.tsx", import.meta.url), "utf8");
assert.match(navSource, /key:\s*"evaluation",\s*label:\s*"效果评测"/, "knowledge module tabs must expose 效果评测");

const pageSource = readFileSync(new URL("./KnowledgePage.tsx", import.meta.url), "utf8");
assert.match(pageSource, /if\s*\(activeTab\s*===\s*"evaluation"\)\s*return\s*<TrendEvaluationSection\s*\/>/, "KnowledgePage must render TrendEvaluationSection on evaluation tab");
