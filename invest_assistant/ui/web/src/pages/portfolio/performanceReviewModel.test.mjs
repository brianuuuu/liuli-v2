import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const output = ts.transpileModule(readFileSync(new URL("./performanceReviewModel.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 }
}).outputText;
const {
  calendarTitleForGranularity,
  findHighlightDateSpan,
  findMaxDrawdownWindow,
  formatCurveAxisDate,
  formatSignedPct,
  summarizeCalendar
} = await import(`data:text/javascript;base64,${Buffer.from(output).toString("base64")}`);

test("最大回撤区间定位峰值日到谷底日，单调上涨时返回 null", () => {
  const points = [
    { date: "2026-06-25", total_value: 900000, portfolio_return_pct: 0 },
    { date: "2026-11-04", total_value: 949320, portfolio_return_pct: 5.48 },
    { date: "2026-11-26", total_value: 866610, portfolio_return_pct: -3.71 },
    { date: "2026-12-10", total_value: 947340, portfolio_return_pct: 5.26 }
  ];
  const dd = findMaxDrawdownWindow(points);
  assert.equal(dd.peakDate, "2026-11-04");
  assert.equal(dd.troughDate, "2026-11-26");
  assert.ok(Math.abs(dd.drawdownPct - -9.19) < 1e-6);

  assert.equal(
    findMaxDrawdownWindow([
      { date: "2026-06-25", total_value: 900000, portfolio_return_pct: 0 },
      { date: "2026-06-26", total_value: 910000, portfolio_return_pct: 1.1 }
    ]),
    null
  );
});

test("日历格子悬停映射到曲线的准确日期区间（月 / 年 / 日）", () => {
  const points = [
    { date: "2026-06-25", total_value: 900000 },
    { date: "2026-07-03", total_value: 910000 },
    { date: "2026-07-31", total_value: 930000 },
    { date: "2026-08-10", total_value: 920000 }
  ];
  assert.deepEqual(findHighlightDateSpan(points, "2026-07"), ["2026-07-03", "2026-07-31"]);
  assert.deepEqual(findHighlightDateSpan(points, "2026-08-10"), ["2026-08-10", "2026-08-10"]);
  assert.deepEqual(findHighlightDateSpan(points, "2026"), ["2026-06-25", "2026-08-10"]);
  assert.equal(findHighlightDateSpan(points, "2026-05"), null);
});

test("收益百分比与横轴日期格式化避免负零并区分跨年", () => {
  assert.equal(formatSignedPct(5.26), "+5.26%");
  assert.equal(formatSignedPct(-9.19), "−9.19%");
  assert.equal(formatSignedPct(-0.001), "0.00%");
  assert.equal(formatSignedPct(null), "-");

  assert.equal(formatCurveAxisDate("2026-06-25", [{ date: "2026-06-25" }, { date: "2026-12-10" }]), "06-25");
  assert.equal(formatCurveAxisDate("2025-12-20", [{ date: "2025-12-20" }, { date: "2026-06-10" }]), "25-12-20");

  assert.equal(calendarTitleForGranularity("day"), "每日盈亏");
  assert.equal(calendarTitleForGranularity("month"), "每月盈亏");
  assert.equal(calendarTitleForGranularity("year"), "年度盈亏");
});

test("盈亏日历汇总正确统计盈利、亏损、持平与胜率", () => {
  const result = summarizeCalendar([
    { key: "2026-06", label: "2026-06", return_pct: -2.35 },
    { key: "2026-07", label: "2026-07", return_pct: 5.73 },
    { key: "2026-08", label: "2026-08", return_pct: -3.37 },
    { key: "2026-09", label: "2026-09", return_pct: 0.0 },
    { key: "2026-10", label: "2026-10", return_pct: 0.68 }
  ]);
  assert.equal(result.up, 2);
  assert.equal(result.down, 2);
  assert.equal(result.flat, 1);
  assert.equal(result.winRatePct, 50);
  assert.equal(result.best, 5.73);
  assert.equal(result.worst, -3.37);
});
