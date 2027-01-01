import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import ts from "typescript";

const require = createRequire(import.meta.url);
function load(sourcePath) {
  const source = readFileSync(new URL(sourcePath, import.meta.url), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  }).outputText;
  const module = { exports: {} };
  new Function("require", "module", "exports", output)(require, module, module.exports);
  return module.exports;
}

const {
  buildAllocationModel,
  buildTrackExposureModel,
  buildValueCurveModel,
  escapeHtml,
  filterSnapshotsByRange,
  formatCompactWan,
  formatSnapshotAxisDate,
  formatWanAxisLabel,
  overviewRatios,
  snapshotRequestDays
} = load("./portfolioOverviewChartModel.ts");

test("看板仓位和现金按总资产计算，净投入收益率按年初资产加年内净入金计算", () => {
  const ratios = overviewRatios({ total_value: 105000, position_market_value: 84000, cash_amount: 21000, year_pnl: 5000 });
  assert.deepEqual(ratios, { positionPct: 80, cashPct: 20, netReturnPct: 5 });
  assert.equal(overviewRatios({ total_value: 90000, year_pnl: -10000 }).netReturnPct, -10);
});

test("仓位按每个快照的总资产计算，空仓为零，无有效资产时断线，超过满仓时保留原值", () => {
  const rows = [
    { total_value: 10000, position_market_value: 8000 },
    { total_value: 16000, position_market_value: 8000 },
    { total_value: 10000, position_market_value: 0 },
    { total_value: 0, position_market_value: 0 },
    { total_value: -1, position_market_value: 100 },
    { total_value: 10000, position_market_value: 12500 }
  ];
  const curve = buildValueCurveModel(rows);
  assert.deepEqual(curve.positionPcts, [80, 50, 0, null, null, 125]);
  assert.equal(curve.maxPositionPct, 125);
  assert.deepEqual(curve.positionPoints, [[5, 125]]);
});

test("仓位断线时保留孤立的有效值，区分空仓和没有有效数据", () => {
  const missing = { total_value: 0, position_market_value: 0 };
  const invested = { total_value: 100, position_market_value: 72 };
  const cash = { total_value: 100, position_market_value: 0 };
  const curve = buildValueCurveModel([missing, invested, missing, cash, missing]);
  assert.deepEqual(curve.positionPoints, [[1, 72], [3, 0]]);
  assert.equal(buildValueCurveModel([missing]).maxPositionPct, null);
  assert.equal(buildValueCurveModel([cash]).maxPositionPct, 0);
  assert.deepEqual(buildValueCurveModel([cash, invested]).positionPoints, [[1, 72]]);
});

test("空组合和非正投入基数不显示无意义的百分比", () => {
  const empty = { positionPct: null, cashPct: null, netReturnPct: null };
  assert.deepEqual(overviewRatios(), empty);
  assert.deepEqual(overviewRatios({ total_value: 0, year_pnl: 0 }), empty);
  assert.equal(overviewRatios({ total_value: 100, year_pnl: 100 }).netReturnPct, null);
  assert.equal(overviewRatios({ total_value: 100.1, year_pnl: 100.0999999999999 }).netReturnPct, null);
  assert.equal(overviewRatios({ total_value: 100, year_pnl: 150 }).netReturnPct, null);
});

test("9 只持仓不触发无意义的'其他 (1只)'折叠，按市值降序计算占比与前五大集中度", () => {
  const rows = [
    { type: "stock", stock_id: 2, label: "顺丰控股", market_value: 140000, weight: 0, day_pct: -0.5 },
    { type: "stock", stock_id: 1, label: "招商银行", market_value: 200000, weight: 0, day_pct: 1.2 },
    { type: "stock", stock_id: 3, label: "春秋航空", market_value: 120000, weight: 0 },
    { type: "stock", stock_id: 4, label: "爱柯迪", market_value: 110000, weight: 0 },
    { type: "stock", stock_id: 5, label: "安克创新", market_value: 90000, weight: 0 },
    { type: "stock", stock_id: 6, label: "航天南湖", market_value: 80000, weight: 0 },
    { type: "stock", stock_id: 7, label: "百普赛斯", market_value: 70000, weight: 0 },
    { type: "stock", stock_id: 8, label: "万东医疗", market_value: 60000, weight: 0 },
    { type: "stock", stock_id: 9, label: "佳驰科技", market_value: 30000, weight: 0 }
  ];
  const model = buildAllocationModel(rows);
  assert.equal(model.count, 9);
  assert.equal(model.items.length, 9);
  assert.equal(model.items[0].label, "招商银行");
  assert.equal(model.total, 900000);
  assert.ok(Math.abs(model.top5Pct - (660000 / 900000) * 100) < 1e-6);
  assert.equal(model.items.some((item) => item.isOther), false);
});

test("超过 9 只持仓时保留前 8 只并把尾部合并为'其他'且按市值加权当日涨跌", () => {
  const rows = Array.from({ length: 11 }, (_, i) => ({
    type: "stock",
    stock_id: i + 1,
    label: `标的${i + 1}`,
    market_value: (11 - i) * 10000,
    weight: 0,
    day_pct: i >= 8 ? (i === 8 ? 3 : i === 9 ? 0 : -3) : 1
  }));
  const model = buildAllocationModel(rows);
  assert.equal(model.count, 11);
  assert.equal(model.items.length, 9);
  const other = model.items[8];
  assert.equal(other.isOther, true);
  assert.equal(other.label, "其他 (3只)");
  assert.equal(other.marketValue, 60000);
  assert.equal(other.children.length, 3);
  // (30000 * 3 + 20000 * 0 + 10000 * -3) / 60000 = 1.0%
  assert.ok(Math.abs(other.dayPct - 1.0) < 1e-6);
});

test("赛道敞口按全额归入多赛道（总和可超100%），记录跨赛道关联并把未归类沉底", () => {
  const rows = [
    { type: "stock", stock_id: 1, label: "顺丰控股", market_value: 200000, weight: 0, tracks: [{ id: 10, name: "高股息" }] },
    {
      type: "stock", stock_id: 2, label: "爱柯迪", market_value: 150000, weight: 0,
      tracks: [{ id: 20, name: "人形机器人" }, { id: 30, name: "智能汽车" }, { id: 20, name: "人形机器人" }]
    },
    { type: "stock", stock_id: 3, label: "雷赛智能", market_value: 100000, weight: 0, tracks: [{ id: 20, name: "人形机器人" }] },
    { type: "stock", stock_id: 4, label: "春秋航空", market_value: 50000, weight: 0, tracks: [] },
    { type: "stock", stock_id: 5, label: "零仓位", market_value: 0, weight: 0, tracks: [{ id: 40, name: "忽略" }] }
  ];
  const model = buildTrackExposureModel(rows);
  assert.equal(model.total, 500000);
  assert.equal(model.namedTrackCount, 3);
  assert.equal(model.multiTrackStockCount, 1);
  assert.deepEqual(model.multiTrackStocks, ["爱柯迪"]);
  assert.equal(model.unboundStockCount, 1);
  assert.deepEqual(model.items.map((item) => item.name), ["人形机器人", "高股息", "智能汽车", "未归类"]);
  // 人形机器人 = 15万 + 10万 = 25万 (50%)，跨赛道全额计入，各赛道之和 = 130%
  assert.equal(model.items[0].marketValue, 250000);
  assert.equal(model.items[0].weight, 50);
  assert.equal(model.maxExposurePct, 50);
  assert.deepEqual(model.items[0].stocks.map((s) => s.label), ["爱柯迪", "雷赛智能"]);
  assert.deepEqual(model.items[0].stocks[0].otherTracks, [{ key: "30", name: "智能汽车" }]);
  assert.deepEqual(model.items[0].stocks[1].otherTracks, []);
  // 未归类沉底
  assert.equal(model.items[3].isUnbound, true);
  assert.equal(model.items[3].marketValue, 50000);
  assert.equal(model.items[3].weight, 10);
});

test("空持仓或全部未归类时赛道敞口模型优雅降级", () => {
  assert.deepEqual(buildTrackExposureModel([]), {
    items: [],
    total: 0,
    scaleBase: 40,
    namedTrackCount: 0,
    maxExposurePct: 0,
    multiTrackStockCount: 0,
    multiTrackStocks: [],
    unboundStockCount: 0
  });
  const unboundOnly = buildTrackExposureModel([
    { type: "stock", stock_id: 1, label: "春秋航空", market_value: 100000, weight: 100 }
  ]);
  assert.equal(unboundOnly.namedTrackCount, 0);
  assert.equal(unboundOnly.unboundStockCount, 1);
  assert.equal(unboundOnly.maxExposurePct, 0);
  assert.equal(unboundOnly.items[0].name, "未归类");
  assert.equal(unboundOnly.scaleBase, 100);
  assert.equal(unboundOnly.items[0].dayPct, null);
});

test("赛道当日涨跌幅按昨收市值还原合并百分比，缺行情标的自动略过", () => {
  const rows = [
    // 昨收均 10万，一涨10%一跌10%，合并当日涨跌应严格为 0%
    { type: "stock", stock_id: 1, label: "甲", market_value: 110000, weight: 0, day_pct: 10, tracks: [{ id: 1, name: "机器人" }] },
    { type: "stock", stock_id: 2, label: "乙", market_value: 90000, weight: 0, day_pct: -10, tracks: [{ id: 1, name: "机器人" }] },
    { type: "stock", stock_id: 3, label: "丙", market_value: 50000, weight: 0, day_pct: null, tracks: [{ id: 1, name: "机器人" }] },
    // 单只持仓等于标的自身涨跌
    { type: "stock", stock_id: 4, label: "丁", market_value: 80000, weight: 0, day_pct: 2.35, tracks: [{ id: 2, name: "半导体" }] }
  ];
  const model = buildTrackExposureModel(rows);
  const robot = model.items.find((item) => item.name === "机器人");
  const semi = model.items.find((item) => item.name === "半导体");
  assert.ok(Math.abs(robot.dayPct - 0) < 1e-6);
  assert.ok(Math.abs(semi.dayPct - 2.35) < 1e-6);
});

test("市值曲线区间切换：近1/3/6月共用180天请求并按自然日切片，全部请求全量", () => {
  assert.equal(snapshotRequestDays("1m"), 180);
  assert.equal(snapshotRequestDays("3m"), 180);
  assert.equal(snapshotRequestDays("6m"), 180);
  assert.equal(snapshotRequestDays("all"), 3650);

  const rows = [
    { snapshot_date: "2026-06-25", total_value: 800000, position_market_value: 780000, cash_amount: 20000, position_count: 8 },
    { snapshot_date: "2026-09-20", total_value: 880000, position_market_value: 860000, cash_amount: 20000, position_count: 8 },
    { snapshot_date: "2026-11-15", total_value: 920000, position_market_value: 800000, cash_amount: 120000, position_count: 8 },
    { snapshot_date: "2026-12-10", total_value: 940000, position_market_value: 938000, cash_amount: 2000, position_count: 9 }
  ];
  assert.deepEqual(
    filterSnapshotsByRange(rows, "1m").map((item) => item.snapshot_date),
    ["2026-11-15", "2026-12-10"]
  );
  assert.deepEqual(
    filterSnapshotsByRange(rows, "3m").map((item) => item.snapshot_date),
    ["2026-09-20", "2026-11-15", "2026-12-10"]
  );
  assert.equal(filterSnapshotsByRange(rows, "6m").length, 4);
  assert.equal(filterSnapshotsByRange(rows, "all").length, 4);
});

test("今年按上海自然年筛选，年初不拿去年快照补足两条，闰年覆盖 366 天", () => {
  assert.equal(snapshotRequestDays("year"), 366);
  const previous = { snapshot_date: "2023-12-31" };
  const first = { snapshot_date: "2024-01-01" };
  const last = { snapshot_date: "2024-12-31" };
  const newYear = new Date("2023-12-31T16:00:00Z");
  assert.deepEqual(filterSnapshotsByRange([previous], "year", newYear), []);
  assert.deepEqual(filterSnapshotsByRange([previous, first], "year", newYear), [first]);
  assert.deepEqual(filterSnapshotsByRange([previous, first, last], "year", new Date("2024-12-31T10:00:00Z")), [first, last]);
});

test("横轴日期同年显示 MM-DD，跨年显示 YY-MM-DD", () => {
  const sameYear = [
    { snapshot_date: "2026-06-25" },
    { snapshot_date: "2026-12-10" }
  ];
  assert.equal(formatSnapshotAxisDate("2026-06-25", sameYear), "06-25");

  const crossYear = [
    { snapshot_date: "2025-11-01" },
    { snapshot_date: "2026-03-15" }
  ];
  assert.equal(formatSnapshotAxisDate("2025-11-01", crossYear), "25-11-01");
  assert.equal(formatSnapshotAxisDate("2026-03-15", crossYear), "26-03-15");
});

test("金额、坐标刻度格式化与 Tooltip HTML 转义", () => {
  assert.equal(formatCompactWan(186868), "18.69万");
  assert.equal(formatCompactWan(520), "¥520");
  assert.equal(formatWanAxisLabel(900000), "90万");
  assert.equal(formatWanAxisLabel(905000), "90.5万");
  assert.equal(escapeHtml("<script>a&b</script>"), "&lt;script&gt;a&amp;b&lt;/script&gt;");
});
