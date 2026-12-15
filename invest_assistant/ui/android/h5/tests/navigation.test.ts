import { describe, expect, it } from "vitest";
import { dashboardTabs, parentPathForDetail, rootSections, sectionForPath } from "../src/app/navigation";

describe("mobile navigation", () => {
  it("keeps the five native sections in the approved order", () => {
    expect(rootSections.map((item) => item.label)).toEqual(["看板", "资讯", "笔记", "待办", "我的"]);
    expect(rootSections.map((item) => item.path)).toEqual([
      "/dashboard",
      "/news",
      "/notes",
      "/tasks",
      "/me"
    ]);
  });

  it("keeps the dashboard tabs in the approved order", () => {
    expect(dashboardTabs.map((item) => item.label)).toEqual(["今日", "组合", "标的", "赛道", "市场"]);
  });

  it("maps ordinary detail routes to their parent native section", () => {
    expect(sectionForPath("/news/42")).toBe("news");
    expect(sectionForPath("/tasks/alerts/8")).toBe("tasks");
    expect(sectionForPath("/notes/5")).toBe("notes");
    expect(sectionForPath("/reports/9")).toBe("dashboard");
    expect(sectionForPath("/reports", "me")).toBe("me");
    expect(sectionForPath("/reports/9", "me")).toBe("me");
    // 标的和赛道详情都是从看板进去的，原生底栏要停在看板那一档
    expect(sectionForPath("/stocks/7")).toBe("dashboard");
    expect(sectionForPath("/tracks/7")).toBe("dashboard");
    expect(sectionForPath("/materials/stock/12")).toBe("dashboard");
    expect(sectionForPath("/materials/stock/12", "news")).toBe("news");
    expect(sectionForPath("/materials/track/12", "news")).toBe("news");
  });

  it("provides deterministic parents for directly opened detail routes", () => {
    expect(parentPathForDetail("/news/42")).toBe("/news");
    expect(parentPathForDetail("/notes/5")).toBe("/notes");
    expect(parentPathForDetail("/tasks/alerts/8")).toBe("/tasks");
    expect(parentPathForDetail("/tasks/suggestions/11")).toBe("/tasks");
    expect(parentPathForDetail("/reports/9")).toBe("/reports");
    expect(parentPathForDetail("/reports")).toBe("/dashboard");
    expect(parentPathForDetail("/reports", "me")).toBe("/me");
    // 没有这两条，原生返回键拿不到兜底路径会直接不响应，用户退不出详情页
    expect(parentPathForDetail("/stocks/7")).toBe("/dashboard");
    expect(parentPathForDetail("/tracks/7")).toBe("/dashboard");
    expect(parentPathForDetail("/materials/stock/12")).toBe("/dashboard");
    expect(parentPathForDetail("/materials/stock/12", "news")).toBe("/news");
    expect(parentPathForDetail("/materials/track/12", "news")).toBe("/news");
    // 记调仓从看板组合页进来，直接打开时也要能退回看板
    expect(parentPathForDetail("/portfolio/trade/new")).toBe("/dashboard");
    expect(sectionForPath("/portfolio/trade/new")).toBe("dashboard");
    expect(parentPathForDetail("/dashboard")).toBeNull();
  });
});
