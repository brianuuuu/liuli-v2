import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const output = ts.transpileModule(readFileSync(new URL("./weeklyReviewModel.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 }
}).outputText;
const { groupWeeklyReports } = await import(`data:text/javascript;base64,${Buffer.from(output).toString("base64")}`);

const title = "琉璃实盘组合-2026-12-07至2026-12-13-周复盘";
const report = { id: 1, title, status: "published", file_format: "md", publish_time: "2026-12-13T11:00:00" };

test("跨周修订按复盘区间归档，同名版本按发布时间、编号倒序，阶段复盘排在正式版本之后", () => {
  const revision = { ...report, title: title + "（修订版）", publish_time: "2026-12-14T22:02:00" };
  const weeks = groupWeeklyReports([
    { ...revision, id: 2 },
    { ...revision, id: 3 },
    { ...revision, id: 4, publish_time: "2026-12-14T21:56:00" },
    { ...report, id: 5, title: title + "（阶段复盘）", publish_time: "2026-12-15T11:00:00" },
    { ...report, id: 6, title: "琉璃实盘组合-2026-12-14至2026-12-20-周复盘（阶段复盘）" },
    report
  ], null, []);
  assert.deepEqual(weeks.map((week) => week.period), ["2026-12-14 至 2026-12-20", "2026-12-07 至 2026-12-13"]);
  assert.deepEqual(weeks[1].versions.map((item) => item.id), [3, 2, 4, 1, 5]);
});

test("汇总和单账户分开，优先匹配绑定 ID，历史标题按完整账户名匹配", () => {
  const single = { ...report, title: title.replace("组合-", "组合（成长）-") };
  const reports = [
    report, { ...single, id: 2 },
    { ...single, id: 3, target_type: "portfolio", target_id: 7 },
    { ...report, id: 4, title: title.replace("组合-", "组合(成长二号)-") }
  ];
  const options = [{ value: 6, label: "成长" }, { value: 7, label: "更名" }, { value: 8, label: "成长二号" }];
  const ids = (id) => groupWeeklyReports(reports, id, options).flatMap((week) => week.versions.map((v) => v.id));
  assert.deepEqual(ids(null), [1]);
  assert.deepEqual(ids(6), [2]);
  assert.deepEqual(ids(7), [3]);
  assert.deepEqual(ids(8), [4]);
  options.push({ value: 9, label: "成长" });
  assert.deepEqual(ids(6), []);
  assert.deepEqual(ids(9), []);
});

test("排除草稿、非 Markdown、其他报告和无效区间", () => {
  assert.deepEqual(groupWeeklyReports([
    { ...report, status: "draft" },
    { ...report, file_format: "pdf" },
    { ...report, title: title + "-微操报告" },
    { ...report, title: "其他" + title },
    { ...report, title: title.replace("12-13", "12-06") },
    { ...report, title: title.replace("12-13", "12-32") }
  ], null, []), []);
});
