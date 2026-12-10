import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const output = ts.transpileModule(readFileSync(new URL("./positionTableModel.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 }
}).outputText;
const {
  findLatestQuoteTime,
  formatCompactQuoteTime,
  isQuoteStale,
  summarizePositions
} = await import(`data:text/javascript;base64,${Buffer.from(output).toString("base64")}`);

test("收盘后 15:00 报价不被 15:36 盘后刷新误判为滞后，盘中超 30 分钟和跨日仍判滞后", () => {
  assert.equal(isQuoteStale("2026-12-10T15:00:00", "2026-12-10T15:36:00"), false);
  assert.equal(isQuoteStale("2026-12-10T15:34:00", "2026-12-10T15:36:00"), false);
  assert.equal(isQuoteStale("2026-12-10T14:20:00", "2026-12-10T14:55:00"), true);
  assert.equal(isQuoteStale("2026-12-10T14:50:00", "2026-12-10T15:36:00"), true);
  assert.equal(isQuoteStale("2026-12-10T14:40:00", "2026-12-10T14:55:00"), false);
  assert.equal(isQuoteStale("2026-12-09T15:00:00", "2026-12-10T15:00:00"), true);
});

test("同日行情时间精简为 HH:mm，跨日保留 MM-DD HH:mm", () => {
  const latest = findLatestQuoteTime([
    { quote_time: "2026-12-10T15:00:00" },
    { quote_time: "2026-12-10T15:36:00" },
    { quote_time: "2026-12-09T15:00:00" }
  ]);
  assert.equal(latest, "2026-12-10 15:36");
  assert.equal(formatCompactQuoteTime("2026-12-10T15:00:00", latest, "2026-12-10"), "15:00");
  assert.equal(formatCompactQuoteTime("2026-12-09T15:00:00", latest, "2026-12-10"), "12-09 15:00");
  assert.equal(formatCompactQuoteTime("2026-12-10T15:00:00", latest, "2026-12-11"), "12-10 15:00");
  assert.equal(formatCompactQuoteTime(null, latest), "-");
});

test("持仓汇总正确统计红绿平家数、最大市值、仓位与当日盈亏", () => {
  const summary = summarizePositions(
    [
      { market_value: 200000, day_pnl: -400, day_pct: -0.2 },
      { market_value: 150000, day_pnl: 3000, day_pct: 2.0 },
      { market_value: 50000, day_pnl: 0, day_pct: 0 }
    ],
    500000
  );
  assert.equal(summary.upCount, 1);
  assert.equal(summary.downCount, 1);
  assert.equal(summary.flatCount, 1);
  assert.equal(summary.totalMarketValue, 400000);
  assert.equal(summary.maxMarketValue, 200000);
  assert.equal(summary.positionRatioPct, 80);
  assert.equal(summary.totalDayPnl, 2600);
});
