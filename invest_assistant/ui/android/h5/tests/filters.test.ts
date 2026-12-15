import { describe, expect, it } from "vitest";
import { newsQueryForTab } from "../src/api/filters";
import {
  DEFAULT_NEWS_MATERIAL_OWNER,
  NEWS_MATERIAL_VIEWS,
  lastNewsMaterialOwner,
  rememberNewsMaterialOwner,
  resetNewsViewState
} from "../src/pages/newsViewState";

describe("mobile filters", () => {
  it("maps announcement, important, sentiment, and all tabs to existing query parameters", () => {
    expect(newsQueryForTab("announcement")).toEqual({ source_type: "announcement" });
    expect(newsQueryForTab("important")).toEqual({ important_only: true });
    expect(newsQueryForTab("sentiment")).toEqual({ source_type: "sentiment" });
    expect(newsQueryForTab("all")).toEqual({});
  });

  it("defaults news materials to stock and remembers switching to track", () => {
    resetNewsViewState();
    expect(DEFAULT_NEWS_MATERIAL_OWNER).toBe("stock");
    expect(NEWS_MATERIAL_VIEWS.map((item) => item.label)).toEqual(["标的", "赛道"]);
    expect(lastNewsMaterialOwner()).toBe("stock");

    rememberNewsMaterialOwner("track");
    expect(lastNewsMaterialOwner()).toBe("track");
    resetNewsViewState();
    expect(lastNewsMaterialOwner()).toBe("stock");
  });
});
