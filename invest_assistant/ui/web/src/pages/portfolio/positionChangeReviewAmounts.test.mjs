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
const componentCode = ts.transpileModule(readFileSync(new URL("./PositionChangeReview.tsx", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 }
}).outputText;
const module = { exports: {} };
new Function("require", "module", "exports", componentCode)((name) => {
  if (name === "antd") return Object.fromEntries(["Pagination", "Table", "Tag", "Tooltip", "Typography"].map((n) => [n, require(`antd/lib/${n.toLowerCase()}`).default]));
  if (name === "./positionChangeReviewAmounts") return amounts;
  if (name === "./positionChangeLabels") return { reasonTypeLabels: { personal: "个人判断", other: "其他" } };
  return require(name);
}, module, module.exports);
const { PositionChangeTable, POSITION_CHANGE_PAGE_SIZE, matchesSourceFilter } = module.exports;
const { renderToStaticMarkup } = require("react-dom/server");

test("至今单元格显示对齐金额和 0 日，成交价固定两位小数，有理由时带悬浮触发器", () => {
  const html = renderToStaticMarkup(React.createElement(PositionChangeTable, {
    data: {
      rows: [{
        changes: [{
          id: 1, change_date: "2026-12-07", reason_type: "personal", action: "add",
          portfolio_id: 1, portfolio_name: "平安证券", stock_id: 1, stock_code: "301080", stock_name: "百普赛斯",
          quantity_delta: 1000, price: 73, price_source: "manual", amount: 73000,
          effect_to_date: 0.2, to_date_days: 0, note: "底部加仓", advice_target_trade_date: "2026-12-07"
        }]
      }]
    },
    loading: false,
    showPortfolio: false
  }));
  assert.match(html, /73\.00/);
  assert.match(html, /\+1\.46万/);
  assert.match(html, /0日/);
  assert.match(html, /review-note-trigger/);
  assert.match(html, /review-advice-badge/);
  assert.doesNotMatch(html, /平安证券/);
});

test("单行一体化底栏汇总筛选范围内全部记录，默认每页 20 条，空数据不显示底栏", () => {
  assert.equal(POSITION_CHANGE_PAGE_SIZE, 20);
  const rows = Array.from({ length: 21 }, (_, index) => ({
    id: index + 1, change_date: "2026-11-04", reason_type: "personal", action: "add",
    portfolio_id: 1, stock_id: 1, stock_name: "测试", quantity_delta: 100, price: 10,
    amount: 1000, effect_to_date: 0.1, to_date_days: 20, effect_20d: -0.02, impact_20d: -20, verdict: "wrong"
  }));
  const html = renderToStaticMarkup(React.createElement(PositionChangeTable, {
    data: { rows: [{ changes: rows }] },
    loading: false
  }));
  assert.match(html, /position-change-footer/);
  assert.match(html, /筛选汇总.*21.*笔/);
  assert.match(html, /\+2,100/);
  assert.match(html, /−420/);
  assert.match(html, /已评 21\/21 笔/);
  assert.match(html, /第 1–20 笔，共 21 笔/);
  assert.match(html, /× 错/);

  const emptyHtml = renderToStaticMarkup(React.createElement(PositionChangeTable, {
    data: { rows: [] },
    loading: false
  }));
  assert.doesNotMatch(emptyHtml, /position-change-footer/);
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

  const html = renderToStaticMarkup(React.createElement(PositionChangeTable, {
    data: { rows: [{ changes: rows }] },
    loading: false
  }));
  assert.match(html, /\+100/);
  assert.match(html, /已评 1\/3 笔/);
  assert.doesNotMatch(html, /第 1–20 笔/);
});
