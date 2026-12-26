import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { init } from "echarts";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const require = createRequire(import.meta.url);
function load(file, mocks = {}) {
  const source = readFileSync(new URL(file, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }
  });
  const exports = {};
  new Function("exports", "require", outputText)(exports, (name) => mocks[name] ?? require(name));
  return exports;
}

const helpers = load("./tagBindings.ts");
const active = { id: 1, status: "active", tag: { id: 20, name: "ai", status: "active" } };
const disabled = { ...active, tag: { ...active.tag, status: "disabled" } };
const released = { ...active, status: "archived" };

test("图谱同一标签的两个角色可以独立选中，提示保留全部身份", () => {
  const { graphNodeIdentity } = load("../../pages/market-radar/sections/shared.tsx", {
    "../../../app/themeColors": {},
    "../../../components/common/tagBindings": helpers
  });
  const types = ["stock", "track"];
  const data = types.map((role) => graphNodeIdentity({ id: 42, name: "AI", role, types }));
  assert.deepEqual(data.map((node) => node.label.formatter()), ["AI", "AI"]);
  assert.match(data[0].tooltip.formatter(), /^AI · 标的.*赛道/s);
  assert.match(data[1].tooltip.formatter(), /^AI · 赛道.*标的/s);
  const chart = init(null, null, { renderer: "svg", ssr: true, width: 480, height: 240 });
  try {
    chart.setOption({ animation: false, series: [{ type: "graph", selectedMode: "single", data }] });
    const series = chart.getModel().getSeriesByIndex(0);
    for (const dataIndex of [0, 1]) {
      chart.dispatchAction({ type: "select", seriesIndex: 0, dataIndex });
      assert.deepEqual([0, 1].filter((index) => series.isSelected(index)), [dataIndex]);
    }
  } finally {
    chart.dispose();
  }
});

test("只允许选择有效归属，笔记和热词趋势优先使用忽略大小写的同名标签", () => {
  assert.deepEqual([released, disabled, active].filter(helpers.isActiveBinding), [active]);
  const tags = [{ id: 2, name: "A" }, active.tag];
  assert.equal(helpers.preferredTag(tags, " AI ").id, 20);
  assert.equal(helpers.preferredTag(tags, "其他").id, 2);
  assert.equal(helpers.preferredTag([], "AI"), undefined);
  assert.equal(helpers.tagIdentitySummary(["track", "hotword"]), "赛道 / 市场热词");
  assert.equal(helpers.tagIdentitySummary([]), "无归属");
});

test("标签身份叠环色点按身份顺序渲染，无归属不渲染色点", () => {
  const { TagIdentityDots, TagOwners } = load("./TagIdentities.tsx", {
    "./tagBindings": helpers,
    "../../api/client": { apiErrorDetail: () => "" },
    antd: {
      Space: "div",
      Tag: "span",
      Tooltip: ({ title, children }) => React.createElement("span", { "data-tooltip": title }, children),
      message: {}
    }
  });
  assert.equal(renderToStaticMarkup(React.createElement(TagIdentityDots, { types: [] })), "");
  const html = renderToStaticMarkup(React.createElement(TagIdentityDots, { types: ["stock", "track", "hotword"] }));
  assert.match(html, /is-stock.*is-track.*is-hotword/);

  assert.match(renderToStaticMarkup(React.createElement(TagOwners, { owners: [] })), /tag-owners-empty.*无归属/);
  const owners = [
    { kind: "stock", id: 101, name: "药明康德" },
    { kind: "hotword", id: 202, name: "药明康德" }
  ];
  const compact = renderToStaticMarkup(React.createElement(TagOwners, { owners }));
  assert.match(compact, /data-tooltip="标的 · 药明康德".*tag-owner-pill.*is-stock.*<span>药明康德<\/span>/);
  assert.match(compact, /data-tooltip="市场热词 · 药明康德".*tag-owner-pill.*is-hotword.*<span>药明康德<\/span>/);
  assert.doesNotMatch(compact, /<span>标的 · 药明康德<\/span>/);

  const verbose = renderToStaticMarkup(React.createElement(TagOwners, { owners, showKind: true }));
  assert.match(verbose, /<span>标的 · 药明康德<\/span>/);
  assert.match(verbose, /<span>市场热词 · 药明康德<\/span>/);
});

test("控制台标签索引来源文案与身份、状态、关键词筛选", () => {
  assert.equal(helpers.tagSourceLabel("system"), "系统");
  assert.equal(helpers.tagSourceLabel("manual"), "手动");
  assert.equal(helpers.tagSourceLabel("ai"), "AI 推荐");
  assert.equal(helpers.tagSourceLabel("custom"), "custom");
  assert.equal(helpers.tagSourceLabel(null), "-");

  const list = [
    { id: 11, name: "航天南湖", types: ["stock"], owners: [{ kind: "stock", id: 1, name: "航天南湖" }], status: "active" },
    {
      id: 22,
      name: "药明康德",
      types: ["stock", "hotword"],
      owners: [
        { kind: "stock", id: 2, name: "药明康德" },
        { kind: "hotword", id: 9, name: "CXO龙头" }
      ],
      status: "active"
    },
    { id: 33, name: "算力", types: ["track"], owners: [{ kind: "track", id: 3, name: "算力基建" }], status: "disabled" },
    { id: 44, name: "孤立词", types: [], owners: [], status: "disabled" }
  ];
  assert.deepEqual(helpers.filterConsoleTags(list, {}).map((item) => item.id), [11, 22, 33, 44]);
  assert.deepEqual(helpers.filterConsoleTags(list, { identity: "stock" }).map((item) => item.id), [11, 22]);
  assert.deepEqual(helpers.filterConsoleTags(list, { identity: "shared" }).map((item) => item.id), [22]);
  assert.deepEqual(helpers.filterConsoleTags(list, { identity: "unowned" }).map((item) => item.id), [44]);
  assert.deepEqual(helpers.filterConsoleTags(list, { status: "active" }).map((item) => item.id), [11, 22]);
  assert.deepEqual(helpers.filterConsoleTags(list, { status: "inactive" }).map((item) => item.id), [33, 44]);
  assert.deepEqual(helpers.filterConsoleTags(list, { query: " cxo " }).map((item) => item.id), [22]);
  assert.deepEqual(helpers.filterConsoleTags(list, { query: "33" }).map((item) => item.id), [33]);
  assert.deepEqual(helpers.filterConsoleTags(list, { identity: "track", status: "inactive", query: "基建" }).map((item) => item.id), [33]);
});

test("没有可用标签时历史笔记仍可见，仅禁用新增", () => {
  const { EntityNotesPanel } = load("./EntityNotesPanel.tsx", {
    "./tagBindings": helpers,
    "./WorkbenchCard": { WorkbenchCard: React.Fragment },
    "./EmptyAction": { EmptyAction: ({ description }) => description },
    "../../api/knowledge": {},
    antd: {
      Button: ({ disabled, children }) => React.createElement("button", { disabled }, children),
      Form: Object.assign(() => null, { useForm: () => [{}], Item: "div" }),
      Input: { TextArea: "textarea" }, Modal: () => null, Select: "select", Typography: { Text: "span" }
    }
  });
  const notes = [{ id: 3, content: "历史判断", tags: [active.tag] }];
  for (const tags of [[], [disabled], [released], [active]]) {
    const html = renderToStaticMarkup(React.createElement(EntityNotesPanel, { notes, tags }));
    assert.match(html, /历史判断/);
    assert.doesNotMatch(html, /还没有绑定标签/);
    assert.equal(html.includes("<button disabled"), tags[0] !== active);
  }
});
