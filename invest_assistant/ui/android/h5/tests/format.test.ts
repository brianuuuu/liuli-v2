import { describe, expect, it } from "vitest";
import { formatNumber, plainMarkdownText } from "../src/utils/format";

describe("formatNumber", () => {
  it("pads trailing zeroes only when fixed precision is requested", () => {
    expect(formatNumber(0.1, 2)).toBe("0.1");
    expect(formatNumber(0.1, 2, true)).toBe("0.10");
    expect(formatNumber(6522.5, 2, true)).toBe("6,522.50");
  });
});

describe("plainMarkdownText", () => {
  it("strips markdown markers from a report summary but keeps the words", () => {
    expect(plainMarkdownText("**趋势等级T4→T2，属于修复机会。** 基准价格33.05—35.01元"))
      .toBe("趋势等级T4→T2，属于修复机会。 基准价格33.05—35.01元");
    expect(plainMarkdownText("## 结论\n> 维持 *A* 级，见[估值报告](/reports/465) 与 `priority_rank`"))
      .toBe("结论 维持 A 级，见估值报告 与 priority_rank");
  });

  it("leaves multiplication signs and plain text alone", () => {
    expect(plainMarkdownText("145亿元归母净利润×15倍PE，3 * 4 = 12")).toBe("145亿元归母净利润×15倍PE，3 * 4 = 12");
    expect(plainMarkdownText(null)).toBe("");
  });
});
