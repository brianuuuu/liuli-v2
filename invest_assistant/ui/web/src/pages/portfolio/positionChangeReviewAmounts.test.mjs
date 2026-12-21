import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("./positionChangeReviewAmounts.ts", import.meta.url), "utf8");
const output = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 }
}).outputText;
const amounts = await import(`data:text/javascript;base64,${Buffer.from(output).toString("base64")}`);
const { positionChangeToDateAmount, summarizePositionChangeAmounts } = amounts;

test("至今金额采用已经按增减方向折算的效果，不重复取反", () => {
  assert.equal(positionChangeToDateAmount({ amount: 1000, effect_to_date: 0.2, action: "add" }), 200);
  assert.equal(positionChangeToDateAmount({ amount: 1000, effect_to_date: 0.2, action: "reduce" }), 200);
  assert.equal(positionChangeToDateAmount({ amount: 1000, effect_to_date: -0.2, action: "reduce" }), -200);
  assert.equal(positionChangeToDateAmount({ amount: 1000, effect_to_date: 0 }), 0);
});

test("缺少金额或效果均留空，零金额和零效果可正常计算", () => {
  for (const row of [{ amount: 1000 }, { effect_to_date: 0.2 }, { amount: null, effect_to_date: 0.2 },
    { amount: 1000, effect_to_date: NaN }, { amount: Infinity, effect_to_date: 0.2 }]) {
    assert.equal(positionChangeToDateAmount(row), null);
  }
  assert.equal(positionChangeToDateAmount({ amount: 0, effect_to_date: 0.2 }), 0);
});

test("正负半分对称四舍五入，小于半分的损失显示零而不是负零", () => {
  assert.equal(positionChangeToDateAmount({ amount: 1000, effect_to_date: 0.000005 }), 0.01);
  assert.equal(positionChangeToDateAmount({ amount: 1000, effect_to_date: -0.000005 }), -0.01);
  assert.equal(positionChangeToDateAmount({ amount: 1000, effect_to_date: -0.000001 }), 0);
});

test("跨分页汇总全部记录并保留正负金额", () => {
  const rows = Array.from({ length: 21 }, (_, index) => ({
    amount: 1000, effect_to_date: index < 20 ? 0.1 : -0.3, impact_20d: index < 20 ? -10 : 100
  }));
  assert.deepEqual(summarizePositionChangeAmounts(rows), {
    amount: { value: 21000, missing: 0 },
    toDateAmount: { value: 1700, missing: 0 },
    impact20d: { value: -100, missing: 0 }
  });
});

test("缺失不当零：部分汇总带缺失数量，全缺失或空列表显示空值", () => {
  assert.deepEqual(summarizePositionChangeAmounts([
    { amount: 1000, effect_to_date: 0, impact_20d: 0 },
    { amount: 2000, effect_to_date: null },
    { amount: null, effect_to_date: 0.1, impact_20d: null }
  ]), {
    amount: { value: 3000, missing: 1 },
    toDateAmount: { value: 0, missing: 2 },
    impact20d: { value: 0, missing: 2 }
  });
  for (const field of Object.values(summarizePositionChangeAmounts([{}, {}]))) {
    assert.deepEqual(field, { value: null, missing: 2 });
  }
  for (const field of Object.values(summarizePositionChangeAmounts([]))) {
    assert.deepEqual(field, { value: null, missing: 0 });
  }
});

test("逐笔金额保留到分，汇总累加逐笔金额且不修改输入", () => {
  const rows = Object.freeze([
    Object.freeze({ amount: 100.01, effect_to_date: 0.1, impact_20d: 0.1 }),
    Object.freeze({ amount: 100.01, effect_to_date: 0.1, impact_20d: 0.2 })
  ]);
  assert.equal(positionChangeToDateAmount(rows[0]), 10);
  assert.equal(summarizePositionChangeAmounts(rows).toDateAmount.value, 20);
  assert.equal(summarizePositionChangeAmounts(rows).impact20d.value, 0.3);
});

// 测试真实表格组件的列渲染与单行一体化底栏汇总，不请求 API、不启动数据库。
const require = createRequire(import.meta.url);
const React = require("react");
function load(name) {
  if (name === "antd") return Object.fromEntries(["Empty", "Pagination", "Tooltip"].map((n) => [n, require(`antd/lib/${n.toLowerCase()}`).default]));
  if (name === "./positionChangeReviewAmounts") return amounts;
  if (name === "./AdjustAdviceReview") return { regimeLabels: {} };
  if (!name.startsWith(".")) return require(name);
  const ext = ["./PositionChangeReview", "./ReviewValues"].includes(name) ? ".tsx" : ".ts";
  const code = ts.transpileModule(readFileSync(new URL(name + ext, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const module = { exports: {} };
  new Function("require", "module", "exports", code)(load, module, module.exports);
  return module.exports;
}
const { PositionChangeTable, defaultColumns } = load("./PositionChangeReview");
const { matchesSourceFilter, buildReviewView, createLinkedReportLoader, createSnapshotCache, selectReviewEntries, defaultSort, nextSort, changeEffectPoints } = load("./tradeReviewModel");
const { renderToStaticMarkup } = require("react-dom/server");

function renderTrades(changes, options = {}) {
  const { entries } = buildReviewView("changes", changes, { reports: [] });
  const rows = selectReviewEntries(entries, { view: "changes" }, defaultSort);
  return renderToStaticMarkup(React.createElement(PositionChangeTable, {
    rows, view: "changes", sort: defaultSort, visible: defaultColumns, selected: 0, detailsOpen: true, ...options
  }));
}

test("至今单元格显示对齐金额和 0 日，成交价固定两位小数，有理由时带悬浮触发器", () => {
  const html = renderTrades([{
    id: 1, change_date: "2026-12-07", reason_type: "personal", action: "add",
    portfolio_id: 1, stock_id: 1, stock_code: "301080", stock_name: "百普赛斯",
    quantity_delta: 1000, price: 73, price_source: "manual", amount: 73000,
    effect_to_date: 0.2, to_date_days: 0, note: "底部加仓"
  }], { visible: [...defaultColumns, "price"] });
  assert.match(html, /73\.00/);
  assert.match(html, /\+14,600/);
  assert.match(html, /0 日/);
  assert.match(html, /review-note-trigger/);
  assert.match(html, /待评估/);
  assert.match(html, /aria-selected="true"/);
  assert.match(html, /aria-sort="descending"/);
});

test("复盘明细默认每页 10 条，末页只显示余下记录，底栏始终汇总全部筛选结果", () => {
  const rows = Array.from({ length: 12 }, (_, index) => ({
    id: index + 1, change_date: "2026-11-04", reason_type: "personal", action: "add",
    portfolio_id: 1, stock_id: 1, stock_name: "测试", quantity_delta: 100, price: 10,
    amount: 1000, effect_to_date: 0.1, to_date_days: 20, effect_20d: -0.02, impact_20d: -20, verdict: "wrong"
  }));
  const html = renderTrades(rows);
  assert.match(html, /position-change-footer/);
  assert.match(html, /合计.*12.*笔/);
  assert.match(html, /\+1,200/);
  assert.match(html, /−240/);
  assert.match(html, /已评估 <b>12<\/b> \/ 12 笔/);
  assert.equal((html.match(/aria-selected=/g) || []).length, 10);
  assert.match(html, /错误/);
  assert.match(html, /ant-pagination-item-2/);
  assert.doesNotMatch(html, /ant-pagination-item-3/);
  assert.match(html, /ant-pagination-options-size-changer/);

  const lastPage = renderTrades(rows, { selected: 10 });
  assert.equal((lastPage.match(/aria-selected=/g) || []).length, 2);
  assert.match(lastPage, /aria-selected="true"/);
  assert.match(lastPage, /合计.*12.*笔/);
  assert.match(lastPage, /\+1,200/);
  assert.doesNotMatch(renderTrades(rows.slice(0, 10)), /ant-pagination/);
  assert.doesNotMatch(renderTrades([]), /position-change-footer/);
});

test("部分未满 20 日时底栏清晰标出已评笔数，且来源过滤按 AI/个人/其他分类准确", () => {
  const rows = [
    { id: 1, change_date: "2026-11-04", reason_type: "ai_advice", researcher_code: "r1", action: "add", portfolio_id: 1, stock_id: 1, quantity_delta: 100, amount: 1000, effect_to_date: 0.1, impact_20d: 100 },
    { id: 2, change_date: "2026-12-08", reason_type: "personal", action: "add", portfolio_id: 1, stock_id: 1, quantity_delta: 100, amount: 1000, effect_to_date: null, impact_20d: null },
    { id: 3, change_date: "2026-12-08", reason_type: "other", action: "reduce", portfolio_id: 1, stock_id: 1, quantity_delta: -100, amount: 1000, effect_to_date: null, impact_20d: null }
  ];
  assert.equal(rows.filter((r) => matchesSourceFilter(r, "ai_advice")).length, 1);
  assert.equal(rows.filter((r) => matchesSourceFilter(r, "personal")).length, 1);
  assert.equal(rows.filter((r) => matchesSourceFilter(r, "other")).length, 1);

  const html = renderTrades(rows);
  assert.match(html, /\+100/);
  assert.match(html, /已评估 <b>1<\/b> \/ 3 笔/);
  assert.doesNotMatch(html, /ant-pagination-item-2/);
});

test("调仓来源、方向和状态可组合过滤，状态能双向排序，缺失金额始终在末尾", () => {
  const trades = ["neutral", "correct", null, "wrong"].map((verdict, i) => ({
    id: i + 1, change_date: "2026-12-18", action: i === 1 ? "reduce" : "add", amount: i === 2 ? null : i,
    reason_type: "personal", researcher_code: i === 3 ? "r1" : undefined, verdict
  }));
  const { entries } = buildReviewView("changes", trades, { reports: [] });
  const ids = (sort, filter = {}) => selectReviewEntries(entries, { view: "changes", ...filter }, sort).map((r) => r.id);
  const ascending = nextSort(defaultSort, "status");
  const descending = nextSort(ascending, "status");
  assert.deepEqual(ids(ascending), [3, 4, 1, 2]);
  assert.deepEqual(ids(descending), [2, 1, 4, 3]);
  assert.deepEqual(nextSort(descending, "status"), defaultSort);
  assert.deepEqual(ids(defaultSort, { source: "personal", direction: "add", status: "pending" }), [3]);
  assert.deepEqual(ids(defaultSort, { source: "ai_advice", direction: "add", status: "wrong" }), [4]);
  assert.deepEqual(ids({ field: "amount", ascending: true }), [1, 2, 4, 3]);
  assert.deepEqual(ids({ field: "amount", ascending: false }), [4, 2, 1, 3]);
});

test("建议按精确条目关联，增减持、部分采纳、警示与仓位指标各自匹配样本", () => {
  const report = { id: 9, target_trade_date: "2026-12-01", researcher_code: "r1", items: [
    { id: 1, stock_id: 1, action: "add", trigger_status: "not_touched", verdict: "wrong" },
    { id: 2, stock_id: 2, action: "reduce", trigger_status: "touched", return_20d: -0.15, verdict: "correct", execution_status: "partial" },
    { id: 3, stock_id: 3, action: "add", verdict: null, execution_status: "not_executed" },
    { id: 4, stock_id: 4, action: "hold", risk_level: "warning", risk_verdict: "hit" }
  ] };
  const data = { reports: [report], summary: { report_count: 1 }, signal_stats: { by_signal: [] }, risk_stats: [],
    market_review: { rows: [{ advice_id: 9, position_direction: "reduce", counted: true, verdict: "correct" },
      { advice_id: 10, position_direction: "reduce", counted: false, verdict: "correct" }] } };
  const { entries: trades } = buildReviewView("changes", [{ id: 8, advice_item_id: 2 }, { id: 9, advice_item_id: 5 }], data);
  assert.equal(trades[0].item.id, 2);
  assert.equal(trades[0].report.id, 9);
  assert.equal(trades[1].report, undefined);
  const selected = (view, filter) => selectReviewEntries(buildReviewView(view, [], data).entries, { view, ...filter }, defaultSort);
  const { entries, groups } = buildReviewView("signals", [], data);
  assert.equal(groups.flatMap((group) => group.records).length, entries.length);
  assert.equal(selected("signals", { direction: "reduce", subset: "counted" })[0].twenty, 0.15);
  assert.equal(selected("signals", { direction: "add", subset: "counted" }).length, 0);
  assert.deepEqual(selected("signals", { subset: "adopted" }).map((x) => x.id), [2]);
  assert.deepEqual(selected("signals", { status: "pending" }).map((x) => x.id), [3]);
  assert.deepEqual(selected("risks", { subset: "counted" }).map((x) => x.id), [4]);
  assert.deepEqual(selected("market", { subset: "counted" }).map((x) => x.id), [9]);
});

test("复盘快照缓存按范围命中与过期，满容量淘汰最久未用项，支持单键删除与清空", () => {
  const cache = createSnapshotCache(60_000, 2);
  cache.set("a", { id: 1 }, 1_000);
  cache.set("b", { id: 2 }, 2_000);
  assert.deepEqual(cache.get("a", 3_000), { id: 1 });
  cache.set("c", { id: 3 }, 4_000);
  assert.equal(cache.get("b", 5_000), undefined);
  assert.deepEqual(cache.get("a", 60_999), { id: 1 });
  assert.equal(cache.get("a", 61_000), undefined);
  cache.delete("c");
  assert.equal(cache.get("c", 5_000), undefined);
  cache.set("d", { id: 4 }, 5_000);
  cache.clear();
  assert.equal(cache.get("d", 5_000), undefined);
});

test("跨范围补查复用同日同研究员请求，刷新后重新查询，失败可重试", async () => {
  let calls = 0;
  const fetch = async (date, code) => {
    if (++calls === 1) throw new Error("离线");
    return { reports: [{ date, code }] };
  };
  const loadReports = createLinkedReportLoader(fetch);
  const date = "2026-12-01";
  await assert.rejects(loadReports(date, "A"), /离线/);
  const first = loadReports(date, "A");
  assert.equal(first, loadReports(date, "A"));
  assert.deepEqual(await first, [{ date, code: "A" }]);
  assert.equal(first, loadReports(date, "A"));
  await loadReports(date, "B");
  await loadReports("2026-12-02", "A");
  await createLinkedReportLoader(fetch)(date, "A");
  assert.equal(calls, 5);
});

test("明细独立组合列只影响实际调仓，建议和警示始终显示所属组合", () => {
  const change = { id: 1, stock_name: "测试", stock_code: "000001", portfolio_name: "稳健组合" };
  const report = { portfolio_name: change.portfolio_name };
  const render = (view) => renderToStaticMarkup(React.createElement(PositionChangeTable, {
    view, sort: defaultSort, selected: 0, showPortfolio: true, visible: [...defaultColumns, "portfolio"],
    rows: [{ id: 1, date: "2026-12-01", status: "pending", change: view === "changes" ? change : undefined, item: change, report }]
  }));
  for (const view of ["signals", "risks"]) {
    assert.match(render(view), /<small>000001 · 稳健组合<\/small>/);
    assert.doesNotMatch(render(view), /col-portfolio/);
  }
  assert.match(render("changes"), /col-portfolio[^>]*>稳健组合/);
  assert.doesNotMatch(render("changes"), /<small>000001 · 稳健组合<\/small>/);
});

test("非交易建议与尚未核验的触价状态分别显示", () => {
  const { adviceTriggerLabel } = load("./positionChangeLabels");
  assert.equal(adviceTriggerLabel({ action: "hold", trigger_status: "n_a" }), "不适用");
  assert.equal(adviceTriggerLabel({ action: "wait" }), "不适用");
  assert.equal(adviceTriggerLabel({ action: "add", trigger_status: null }), "待核验");
  assert.equal(adviceTriggerLabel({ action: "reduce", trigger_status: "not_touched" }, "建议价"), "未触及建议价");
});

test("结果图只画接口已有的方向收益，同日快照不重复，满 60 日封顶", () => {
  const row = { effect_5d: 0, effect_20d: -0.02, effect_to_date: -0.02, to_date_days: 20 };
  assert.deepEqual(changeEffectPoints(row).map((p) => p.value), [0, 0, -0.02]);
  assert.deepEqual(changeEffectPoints({ to_date_days: 0, effect_to_date: 0 }).map((p) => p.label), ["成交日"]);
  assert.equal(changeEffectPoints({ ...row, to_date_days: 60 }).at(-1).label, "60 日");
});

test("全待评估调仓底栏不显示空值元字，风险表级别与相对表现格式统一", () => {
  const pendingHtml = renderTrades([{
    id: 1, change_date: "2026-12-18", reason_type: "personal", action: "add",
    portfolio_id: 1, stock_id: 1, stock_name: "测试", quantity_delta: 100, price: 10,
    amount: 1000, effect_to_date: null, impact_20d: null
  }]);
  assert.match(pendingHtml, /调仓金额 <b><span>1,000<\/span><\/b> 元/);
  assert.doesNotMatch(pendingHtml, /—<\/span><\/b> 元/);

  const riskHtml = renderToStaticMarkup(React.createElement(PositionChangeTable, {
    view: "risks", sort: defaultSort, selected: 0, showPortfolio: false, visible: defaultColumns, detailsOpen: true,
    rows: [
      { id: 1, date: "2026-12-01", status: "hit", twenty: -0.05, impact: -0.042, item: { stock_name: "甲", stock_code: "000001", risk_level: "watch", benchmark_return_20d: -0.008 } },
      { id: 2, date: "2026-12-02", status: "pending", twenty: null, impact: null, item: { stock_name: "乙", stock_code: "000002", risk_level: "severe" } }
    ]
  }));
  assert.match(riskHtml, />观察</);
  assert.match(riskHtml, />严重</);
  assert.match(riskHtml, /−4\.20 个百分点/);
  assert.match(riskHtml, /review-missing">—/);
});
