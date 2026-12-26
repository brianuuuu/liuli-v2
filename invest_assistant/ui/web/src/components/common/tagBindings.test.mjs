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
  const { TagIdentityDots } = load("./TagIdentities.tsx", {
    "./tagBindings": helpers,
    "../../api/client": { apiErrorDetail: () => "" },
    antd: { Space: "div", Tag: "span", message: {} }
  });
  assert.equal(renderToStaticMarkup(React.createElement(TagIdentityDots, { types: [] })), "");
  const html = renderToStaticMarkup(React.createElement(TagIdentityDots, { types: ["stock", "track", "hotword"] }));
  assert.match(html, /is-stock.*is-track.*is-hotword/);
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
