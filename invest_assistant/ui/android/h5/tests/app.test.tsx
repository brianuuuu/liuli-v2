import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HashRouter } from "react-router-dom";
import { MobileApp } from "../src/app/MobileApp";
import { createMobileQueryClient } from "../src/queryClient";
import { tokenStorageKey } from "../src/api/client";
import { resetDashboardViewState } from "../src/pages/dashboardViewState";
import { resetNewsViewState } from "../src/pages/newsViewState";
import { resetNotesViewState } from "../src/pages/notesViewState";
import { resetTasksViewState } from "../src/pages/tasksViewState";

vi.mock("../src/components/PortfolioTreemap", () => ({
  PortfolioTreemap: ({ items }: { items: Array<{ name: string; weight?: number | null; dayPct?: number | null }> }) => (
    <div aria-label="持仓一览">{items.map((item) => `${item.name}:${item.weight ?? "--"}:${item.dayPct ?? "--"}`).join("、")}</div>
  )
}));

function renderApp(queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <HashRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <QueryClientProvider client={queryClient}>
        <MobileApp />
      </QueryClientProvider>
    </HashRouter>
  );
}

class DashboardObserverFake {
  static instances: DashboardObserverFake[] = [];
  readonly callback: IntersectionObserverCallback;
  disconnect = vi.fn();
  observe = vi.fn();

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    DashboardObserverFake.instances.push(this);
  }

  intersect() {
    this.callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
  }
}

describe("mobile H5 app", () => {
  beforeEach(() => {
    resetDashboardViewState();
    resetNewsViewState();
    resetNotesViewState();
    resetTasksViewState();
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.location.hash = "";
    DashboardObserverFake.instances = [];
    vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    delete window.LiuliNative;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("renders the H5 login and hides the native bottom bar before authentication", async () => {
    const setNavigationState = vi.fn();
    window.LiuliNative = { setNavigationState };

    renderApp();

    expect(await screen.findByRole("heading", { name: "琉璃" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "登录" })).toBeInTheDocument();
    expect(screen.queryByText("服务器由 App 外壳统一管理")).not.toBeInTheDocument();
    expect(setNavigationState).toHaveBeenCalledWith("dashboard", false, false);
  });

  it("renders the news root with the shared compact secondary navigation", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/news";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ items: [], total: 0, limit: 30, offset: 0, has_more: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        })
      )
    );

    renderApp();

    expect(await screen.findByRole("tab", { name: "材料" })).toBeInTheDocument();
    expect(screen.getByRole("tablist")).toHaveAttribute("data-height", "44");
  });

  it("keeps each news day header in the same container as all of that day's items", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/news";
    const news = (id: number, title: string, publishTime: string) => ({
      id, title, content: "", source_type: "news", source_name: "测试源", publish_time: publishTime, source_tags: []
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({
        items: [
          news(1, "当日第一条", "2026-10-05T06:00:00Z"),
          news(2, "当日第二条", "2026-10-05T04:00:00Z"),
          news(3, "前一日第一条", "2026-10-04T06:00:00Z")
        ],
        total: 3, limit: 30, offset: 0, has_more: false
      }), { status: 200, headers: { "Content-Type": "application/json" } }))
    );

    renderApp();

    // 日期标题吸顶的范围就是它的父容器，同一天的条目必须都在这个容器里
    const first = (await screen.findAllByText("当日第一条"))[0].closest(".timeline-day-group");
    const second = screen.getAllByText("当日第二条")[0].closest(".timeline-day-group");
    const previous = screen.getAllByText("前一日第一条")[0].closest(".timeline-day-group");
    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(previous).not.toBe(first);
    expect(first?.querySelectorAll(".timeline-day")).toHaveLength(1);
    expect(previous?.querySelectorAll(".timeline-day")).toHaveLength(1);
  });

  it("replaces the news toolbar with current-tab pull-to-refresh and resets pagination", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/news";
    const newsRequests: string[] = [];
    const importantRequests: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (!url.includes("/api/market-radar/source-items")) {
        return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
      }
      // 重要页签在进页面时就后台预取，单独计数，不混进当前页签的分页请求
      if (url.includes("important_only=true")) {
        importantRequests.push(url);
        return new Response(JSON.stringify({ items: [], total: 0, limit: 30, offset: 0, has_more: false }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      newsRequests.push(url);
      const offset = Number(new URL(url, "http://localhost").searchParams.get("offset") ?? 0);
      return new Response(JSON.stringify({
        items: [{
          id: offset + newsRequests.length,
          title: `资讯-${offset}-${newsRequests.length}`,
          content: "内容",
          created_at: "2026-07-31T10:00:00+08:00",
          source_tags: []
        }],
        total: 90,
        limit: 30,
        offset,
        has_more: true
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp();

    expect(await screen.findByText("资讯-0-1")).toBeInTheDocument();
    await waitFor(() => expect(importantRequests).toHaveLength(1));
    expect(screen.queryByText("90 条")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "刷新资讯" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "加载更多" }));
    await screen.findByText("资讯-30-2");

    const pullRegion = screen.getByLabelText("资讯下拉刷新");
    fireEvent.touchStart(pullRegion, {
      touches: [{ identifier: 1, clientX: 120, clientY: 100, target: pullRegion }]
    });
    fireEvent.touchMove(pullRegion, {
      touches: [{ identifier: 1, clientX: 122, clientY: 230, target: pullRegion }]
    });
    fireEvent.touchEnd(pullRegion, {
      changedTouches: [{ identifier: 1, clientX: 122, clientY: 230, target: pullRegion }]
    });

    await waitFor(() => expect(newsRequests).toHaveLength(3));
    expect(new URL(newsRequests[2], "http://localhost").searchParams.get("offset")).toBe("0");
    expect(newsRequests.every((url) => !url.includes("important=true"))).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "加载更多" }));
    await waitFor(() => expect(newsRequests).toHaveLength(4));
    expect(new URL(newsRequests[3], "http://localhost").searchParams.get("offset")).toBe("30");
  });

  it("shows sentiment as author-first cards and filters the sentiment tab by author", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/news";
    const requests: string[] = [];
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (!url.includes("/api/market-radar/source-items")) return json({});
      requests.push(url);
      const params = new URL(url, "http://localhost").searchParams;
      if (params.get("important_only") === "true") return json({ items: [], total: 0, limit: 30, offset: 0, has_more: false });
      const author = params.get("author");
      const items = [
        { id: 1, source_type: "sentiment", source_name: "雪球", author: "大V甲", title: "光伏观点标题", content: "光伏产能出清比预期慢", created_at: "2026-09-26T10:00:00+08:00", source_tags: [] },
        { id: 2, source_type: "sentiment", source_name: "微博", author: "大V乙", title: "算力观点标题", content: "算力需求转向推理", created_at: "2026-09-26T09:00:00+08:00", source_tags: [] },
        { id: 3, source_type: "news", source_name: "富途牛牛", title: "一条快讯", content: "快讯正文", created_at: "2026-09-26T08:00:00+08:00", source_tags: [] }
      ].filter((item) => !author || item.author === author);
      return json({ items, total: items.length, limit: 30, offset: 0, has_more: false });
    }));

    renderApp();

    const tabNames = (await screen.findAllByRole("tab")).map((tab) => tab.textContent);
    expect(tabNames).toEqual(["全部", "舆情", "重要", "材料", "公告"]);
    // “全部”照常包含舆情，舆情卡片先显示作者、直接显示正文、不显示标题
    expect(await screen.findByText("光伏产能出清比预期慢")).toBeInTheDocument();
    expect(screen.queryByText("光伏观点标题")).not.toBeInTheDocument();
    expect(screen.getByText("一条快讯")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "大V乙" }));

    await waitFor(() => expect(requests.some((url) => url.includes("source_type=sentiment") && url.includes(`author=${encodeURIComponent("大V乙")}`))).toBe(true));
    expect(await screen.findByText("作者：大V乙")).toBeInTheDocument();

    // 翻页动画结束后舆情页才对无障碍树可见
    fireEvent.click(await screen.findByRole("button", { name: "清除作者筛选" }));

    await waitFor(() => expect(screen.queryByText("作者：大V乙")).not.toBeInTheDocument());
    await waitFor(() => expect(requests.some((url) => url.includes("source_type=sentiment") && !url.includes("author="))).toBe(true));
  });

  it("hides the native bottom bar only while reading a report", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/reports/7";
    const setNavigationState = vi.fn();
    window.LiuliNative = { setNavigationState };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ id: 7, title: "测试报告", report_type: "research", source_module: "stock" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        })
      )
    );

    renderApp();

    await waitFor(() => expect(setNavigationState).toHaveBeenCalledWith("dashboard", false, true));
  });

  it("shows the authenticated username instead of a stale display name", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/me";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ id: 1, username: "admin", display_name: "brian" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        })
      )
    );

    renderApp();

    expect(await screen.findByText("admin", {}, { timeout: 3_000 })).toBeInTheDocument();
    expect(screen.queryByText("brian")).not.toBeInTheDocument();
  });

  it("opens server editing in the same bottom-sheet style as password editing", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/me";
    const setServer = vi.fn();
    window.LiuliNative = { setServer };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ id: 1, username: "admin", display_name: null }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        })
      )
    );

    renderApp();

    const serverRow = await screen.findByRole("button", { name: "编辑服务地址" });
    expect(serverRow).toHaveTextContent("服务地址");
    expect(serverRow).not.toHaveTextContent(window.location.origin);
    expect(serverRow.querySelector(".lucide-chevron-right")).toBeInTheDocument();
    expect(serverRow.querySelector("strong")).toBeNull();
    expect(screen.queryByText(window.location.origin)).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "服务地址" })).not.toBeInTheDocument();

    fireEvent.click(serverRow);
    const input = screen.getByRole("textbox", { name: "服务地址" });
    expect(input.closest("section")).toHaveClass("composer-sheet");
    expect(screen.getByRole("button", { name: "关闭" })).toBeInTheDocument();
    expect(input).toHaveValue(window.location.origin);
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();

    fireEvent.change(input, { target: { value: "  https://liuli.example.com/  " } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(setServer).toHaveBeenCalledWith("https://liuli.example.com/");
  });

  it("loads a dashboard index only after it becomes the pager target", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/dashboard";
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/console/workbench-today")) {
        return new Response(JSON.stringify({
          market_indices: {
            items: [
              { code: "000001.SH", name: "上证指数", price: 3200.12, change: 12.3, pct_chg: 0.39, status: "success" },
              { code: "399001.SZ", name: "深证成指", price: 10200.45, change: -20.1, pct_chg: -0.2, status: "success" }
            ]
          }
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/api/market-radar/overview")) {
        return new Response(JSON.stringify({ source_items: 0, active_tags: 0 }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/api/market-radar/rankings") || url.includes("/api/track-discovery/tracks")) {
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ items: [], total: 0, limit: 30, offset: 0, has_more: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp();

    expect(await screen.findByText("上证指数", {}, { timeout: 3_000 })).toBeInTheDocument();
    expect(screen.getByText("深证成指")).toBeInTheDocument();
    expect(screen.getByText("+12.30")).toBeInTheDocument();
    expect(screen.getByText("-0.20%")).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/rankings"))).toBe(false);
    fireEvent.click(screen.getByRole("tab", { name: "市场" }));
    await waitFor(() => {
      const rankingUrl = fetchMock.mock.calls.map(([input]) => String(input)).find((url) => url.includes("/rankings"));
      expect(rankingUrl).toContain("type=all");
    });
  });

  it("places market heat filters below the ranking and reloads for both selections", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/dashboard";
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/console/workbench-today")) {
        return new Response(JSON.stringify({ market_indices: { items: [] } }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (url.includes("/api/market-radar/rankings")) {
        const name = url.includes("type=track") && url.includes("window=30d")
          ? "三十日赛道"
          : url.includes("type=stock") ? "标的热度" : "市场热词";
        const items = [{
          tag_id: name === "三十日赛道" ? 2 : 1,
          trigger_count: 8,
          source_count: 3,
          heat_score: 12.5,
          rank_no: 1,
          rank_change: 3 as number | null,
          rank_movement: "up" as string,
          tag: { id: name === "三十日赛道" ? 2 : 1, name }
        }];
        if (name === "市场热词") {
          items.push(
            { ...items[0], tag_id: 3, rank_no: 2, rank_change: -2, rank_movement: "down", tag: { id: 3, name: "下行热词" } },
            { ...items[0], tag_id: 4, rank_no: 3, rank_change: 0, rank_movement: "flat", tag: { id: 4, name: "持平热词" } },
            { ...items[0], tag_id: 5, rank_no: 4, rank_change: null, rank_movement: "new", tag: { id: 5, name: "新热词" } }
          );
        }
        return new Response(JSON.stringify(items), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/api/track-discovery/tracks")) {
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ items: [], total: 0, limit: 4, offset: 0, has_more: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp();
    const marketTab = await screen.findByRole("tab", { name: "市场" });
    fireEvent.click(marketTab);
    await waitFor(() => expect(marketTab).toHaveAttribute("aria-selected", "true"));

    const ranking = await screen.findByText("1. 市场热词");
    const typeFilter = screen.getByRole("group", { name: "排行榜类型" });
    const windowFilter = screen.getByRole("group", { name: "时间范围" });

    expect(screen.queryByRole("heading", { name: "热度排行榜" })).not.toBeInTheDocument();
    expect(ranking.compareDocumentPosition(typeFilter) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(typeFilter.compareDocumentPosition(windowFilter) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 分页手势用 closest 向上找忽略标记，筛选器沉底后包在 .market-filter-bar 里，断言这条祖先链即可。
    expect(typeFilter.closest("[data-swipe-ignore='true']")).not.toBeNull();
    expect(typeFilter.closest(".market-filter-bar")).not.toBeNull();
    expect(screen.queryByText("信息总量")).not.toBeInTheDocument();
    expect(screen.queryByText("活跃标签")).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/api/market-radar/overview"))).toBe(false);
    const initialRankingUrl = fetchMock.mock.calls
      .map(([input]) => String(input))
      .find((url) => url.includes("/api/market-radar/rankings"));
    expect(initialRankingUrl).toContain("type=all");
    expect(initialRankingUrl).toContain("window=7d");
    expect(screen.getByRole("button", { name: "标的" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("button", { name: "标签" })).not.toBeInTheDocument();
    expect(screen.getAllByText("位次变化")).toHaveLength(4);
    expect(screen.queryByText("升降位次")).not.toBeInTheDocument();
    expect(screen.getAllByText("+3")).toHaveLength(1);
    expect(screen.getByText("-2")).toBeInTheDocument();
    expect(screen.getByText("--")).toBeInTheDocument();
    expect(screen.getByText("new")).toBeInTheDocument();
    expect(screen.getAllByText("12.5")).toHaveLength(4);
    expect(screen.getAllByText("8 次触发 · 3 来源")).toHaveLength(4);

    fireEvent.click(screen.getByRole("button", { name: "标的" }));
    expect(await screen.findByText("1. 标的热度")).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([input]) => {
      const url = String(input);
      return url.includes("/api/market-radar/rankings") && url.includes("type=stock") && url.includes("window=7d");
    })).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "赛道" }));
    fireEvent.click(screen.getByRole("button", { name: "30d" }));

    expect(await screen.findByText("1. 三十日赛道")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "赛道" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "30d" })).toHaveAttribute("aria-pressed", "true");
    expect(fetchMock.mock.calls.some(([input]) => {
      const url = String(input);
      return url.includes("/api/market-radar/rankings") && url.includes("type=track") && url.includes("window=30d");
    })).toBe(true);
  });

  it("keeps the market heat filters available below the loading state", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/dashboard";
    let resolveRankings!: (response: Response) => void;
    const pendingRankings = new Promise<Response>((resolve) => { resolveRankings = resolve; });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/market-radar/rankings")) return pendingRankings;
      if (url.includes("/api/track-discovery/tracks")) {
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/api/console/workbench-today")) {
        return new Response(JSON.stringify({ market_indices: { items: [] } }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(JSON.stringify({ items: [], total: 0, limit: 4, offset: 0, has_more: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }));

    renderApp();
    const marketTab = await screen.findByRole("tab", { name: "市场" });
    fireEvent.click(marketTab);
    await waitFor(() => expect(marketTab).toHaveAttribute("aria-selected", "true"));

    const loading = await screen.findByLabelText("加载中");
    const typeFilter = screen.getByRole("group", { name: "排行榜类型" });
    expect(loading.compareDocumentPosition(typeFilter) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    resolveRankings(new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } }));
    expect(await screen.findByText("暂无热度排行")).toBeInTheDocument();
  });

  it("今日报告显示入库时间和总数，没有报告时给空态", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/dashboard";
    const workbench = (todayReports: unknown) => new Response(JSON.stringify({
      market_indices: { items: [] },
      today_reports: todayReports
    }), { status: 200, headers: { "Content-Type": "application/json" } });

    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/console/workbench-today")) {
        return workbench({
          items: [{
            id: 9,
            title: "2026年9月20日市场雷达日报",
            source_module: "market_radar",
            created_at: "2026-09-21T03:00:00+08:00"
          }],
          total: 6
        });
      }
      return new Response(JSON.stringify({ items: [], total: 0, limit: 30, offset: 0, has_more: false }), {
        status: 200, headers: { "Content-Type": "application/json" }
      });
    }));

    const view = renderApp();
    expect(await screen.findByText("今日报告")).toBeInTheDocument();
    // 凌晨 3 点入库的日报，标题日期是昨天、入库日期是今天，两者都要看得见
    expect(await screen.findByText("2026年9月20日市场雷达日报")).toBeInTheDocument();
    // 来源模块显示中文名，不露英文代码
    expect(screen.getByText("市场雷达 · 09/21 03:00")).toBeInTheDocument();
    // 只显示 1 篇却共 6 篇，截断必须说出来
    expect(screen.getByText("近 1 篇 · 共 6 篇")).toBeInTheDocument();
    view.unmount();

    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/console/workbench-today")) return workbench({ items: [], total: 0 });
      return new Response(JSON.stringify({ items: [], total: 0, limit: 30, offset: 0, has_more: false }), {
        status: 200, headers: { "Content-Type": "application/json" }
      });
    }));
    renderApp();
    expect(await screen.findByText("今天还没有新报告")).toBeInTheDocument();
    expect(screen.queryByText(/共 .* 篇/)).not.toBeInTheDocument();
  });

  it("refreshes only the today dashboard queries after a top pull", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/dashboard";
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/console/workbench-today")) {
        return new Response(JSON.stringify({ market_indices: { items: [] } }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (url.includes("/api/reports")) {
        return new Response(JSON.stringify({ items: [], total: 0, limit: 4, offset: 0, has_more: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp();
    await screen.findByText("投研工作台");
    const pullRegion = screen.getByLabelText("今日看板下拉刷新");
    fireEvent.touchStart(pullRegion, {
      touches: [{ identifier: 1, clientX: 120, clientY: 100, target: pullRegion }]
    });
    fireEvent.touchMove(pullRegion, {
      touches: [{ identifier: 1, clientX: 120, clientY: 230, target: pullRegion }]
    });
    fireEvent.touchEnd(pullRegion, {
      changedTouches: [{ identifier: 1, clientX: 120, clientY: 230, target: pullRegion }]
    });

    await waitFor(() => {
      expect(fetchMock.mock.calls.filter(([input]) => String(input).includes("/api/console/workbench-today"))).toHaveLength(2);
    });
    // 今日报告跟着 workbench-today 一起回，今日这一屏不再单独请求报告库
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/api/reports"))).toBe(false);
    expect(fetchMock.mock.calls.some(([input]) => (
      /\/api\/(?:market-radar\/rankings|track-discovery\/materials|stock-analysis\/materials|portfolios\/overview)/.test(String(input))
    ))).toBe(false);
  });

  it("shows the track material feed in news materials and appends the next page", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/news";
    vi.stubGlobal("IntersectionObserver", DashboardObserverFake);
    const firstItems = Array.from({ length: 20 }, (_, index) => ({
      id: index + 1,
      track_id: 8,
      track_name: index === 0 ? "半导体" : `赛道 ${index + 1}`,
      direction: index === 0 ? "support" : "noise",
      material_title: index === 0 ? "先进制程取得进展" : `材料 ${index + 1}`,
      material_summary: index === 0 ? "产业链验证进度加快" : null,
      material_source_name: "来源 A",
      material_time: "2026-07-29T10:00:00+08:00"
    }));
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/track-discovery/materials")) {
        const secondPage = url.includes("offset=20");
        return new Response(JSON.stringify({
          items: secondPage ? [{
            id: 21,
            track_id: 9,
            track_name: "机器人",
            direction: "neutral",
            material_title: "第二页材料",
            material_source_name: "来源 B",
            material_time: "2026-07-29T08:00:00+08:00"
          }] : firstItems,
          total: 21,
          limit: 20,
          offset: secondPage ? 20 : 0,
          has_more: !secondPage,
          day_stats: [{ day: "2026-07-29", total: 21, positive: 4, negative: 1 }]
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ items: [], total: 0, limit: 20, offset: 0, has_more: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp();
    const materialsTab = await screen.findByRole("tab", { name: "材料" });
    fireEvent.click(materialsTab);
    await waitFor(() => expect(materialsTab).toHaveAttribute("aria-selected", "true"));
    fireEvent.click(await screen.findByRole("button", { name: "赛道" }));
    expect(await screen.findByText("先进制程取得进展")).toBeInTheDocument();
    expect(screen.getByText("21 条")).toBeInTheDocument();
    expect(screen.getByText("利好 4")).toBeInTheDocument();
    expect(screen.getByText("利空 1")).toBeInTheDocument();
    expect(screen.getByText("半导体")).toBeInTheDocument();
    expect(screen.getByText("产业链验证进度加快")).toBeInTheDocument();
    expect(screen.getByText("利好")).toBeInTheDocument();
    expect(screen.queryByText("升温赛道")).not.toBeInTheDocument();
    expect(screen.queryByText("重点赛道")).not.toBeInTheDocument();
    expect(screen.queryByText("赛道热度")).not.toBeInTheDocument();

    DashboardObserverFake.instances.at(-1)?.intersect();
    expect(await screen.findByText("第二页材料")).toBeInTheDocument();
    expect(screen.getByText("先进制程取得进展")).toBeInTheDocument();
    const materialUrls = fetchMock.mock.calls
      .map(([input]) => String(input))
      .filter((url) => url.includes("/api/track-discovery/materials"));
    expect(materialUrls).toHaveLength(2);
    expect(materialUrls.every((url) => url.includes("status=confirmed"))).toBe(true);
    expect(materialUrls.some((url) => url.includes("offset=0") && url.includes("limit=20"))).toBe(true);
    expect(materialUrls.some((url) => url.includes("offset=20") && url.includes("limit=20"))).toBe(true);
  });

  it("refreshes the active news material feed on pull and rewinds its paging", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/news";
    vi.stubGlobal("IntersectionObserver", DashboardObserverFake);
    const firstTrackItems = Array.from({ length: 20 }, (_, index) => ({
      id: index + 1,
      track_id: 8,
      track_name: `赛道 ${index + 1}`,
      direction: "noise",
      material_title: index === 0 ? "首页赛道材料" : `材料 ${index + 1}`,
      material_source_name: "来源 A",
      material_time: "2026-07-29T10:00:00+08:00"
    }));
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/track-discovery/materials")) {
        const secondPage = url.includes("offset=20");
        return new Response(JSON.stringify({
          items: secondPage ? [{
            id: 21,
            track_id: 9,
            track_name: "机器人",
            direction: "neutral",
            material_title: "第二页赛道材料",
            material_source_name: "来源 B",
            material_time: "2026-07-29T08:00:00+08:00"
          }] : firstTrackItems,
          total: 21,
          limit: 20,
          offset: secondPage ? 20 : 0,
          has_more: !secondPage
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ items: [], total: 0, limit: 20, offset: 0, has_more: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const trackMaterialUrls = () => fetchMock.mock.calls
      .map(([input]) => String(input))
      .filter((url) => url.includes("/api/track-discovery/materials"));
    const stockMaterialUrls = () => fetchMock.mock.calls
      .map(([input]) => String(input))
      .filter((url) => url.includes("/api/stock-analysis/materials"));

    renderApp();
    const materialsTab = await screen.findByRole("tab", { name: "材料" });
    fireEvent.click(materialsTab);
    await waitFor(() => expect(materialsTab).toHaveAttribute("aria-selected", "true"));
    await waitFor(() => expect(stockMaterialUrls()).toHaveLength(1));
    fireEvent.click(await screen.findByRole("button", { name: "赛道" }));
    expect(await screen.findByText("首页赛道材料")).toBeInTheDocument();

    DashboardObserverFake.instances.at(-1)?.intersect();
    expect(await screen.findByText("第二页赛道材料")).toBeInTheDocument();
    expect(trackMaterialUrls()).toHaveLength(2);
    const stockCountBeforePull = stockMaterialUrls().length;

    const region = await screen.findByLabelText("材料页下拉刷新");
    fireEvent.touchStart(region, {
      touches: [{ identifier: 1, clientX: 120, clientY: 100, target: region }]
    });
    fireEvent.touchMove(region, {
      touches: [{ identifier: 1, clientX: 122, clientY: 230, target: region }]
    });
    fireEvent.touchEnd(region, {
      touches: [],
      changedTouches: [{ identifier: 1, clientX: 122, clientY: 230, target: region }]
    });

    // 分页收回第一页，重拉只补一次 offset=0，不会把第二页或标的材料一起重拉
    await waitFor(() => expect(trackMaterialUrls()).toHaveLength(3));
    expect(trackMaterialUrls().at(-1)).toContain("offset=0");
    expect(trackMaterialUrls().filter((url) => url.includes("offset=20"))).toHaveLength(1);
    expect(screen.queryByText("第二页赛道材料")).not.toBeInTheDocument();
    expect(screen.getByText("首页赛道材料")).toBeInTheDocument();
    expect(stockMaterialUrls()).toHaveLength(stockCountBeforePull);
  });

  it("refreshes the market ranking on pull keeping the selected filters", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/dashboard";
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/console/workbench-today")) {
        return new Response(JSON.stringify({ market_indices: { items: [] } }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (url.includes("/api/market-radar/rankings")) {
        const name = url.includes("type=stock") ? "标的热度" : "市场热词";
        return new Response(JSON.stringify([{
          tag_id: 1,
          trigger_count: 8,
          source_count: 3,
          heat_score: 12.5,
          rank_no: 1,
          rank_change: 3,
          rank_movement: "up",
          tag: { id: 1, name }
        }]), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/api/track-discovery/tracks")) {
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ items: [], total: 0, limit: 4, offset: 0, has_more: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const rankingUrls = () => fetchMock.mock.calls
      .map(([input]) => String(input))
      .filter((url) => url.includes("/api/market-radar/rankings"));

    renderApp();
    const marketTab = await screen.findByRole("tab", { name: "市场" });
    fireEvent.click(marketTab);
    await waitFor(() => expect(marketTab).toHaveAttribute("aria-selected", "true"));
    expect(await screen.findByText("1. 市场热词")).toBeInTheDocument();

    const typeFilter = screen.getByRole("group", { name: "排行榜类型" });
    fireEvent.click(within(typeFilter).getByRole("button", { name: "标的" }));
    expect(await screen.findByText("1. 标的热度")).toBeInTheDocument();
    const countBeforePull = rankingUrls().length;

    const region = await screen.findByLabelText("市场页下拉刷新");
    fireEvent.touchStart(region, {
      touches: [{ identifier: 1, clientX: 120, clientY: 100, target: region }]
    });
    fireEvent.touchMove(region, {
      touches: [{ identifier: 1, clientX: 122, clientY: 230, target: region }]
    });
    fireEvent.touchEnd(region, {
      touches: [],
      changedTouches: [{ identifier: 1, clientX: 122, clientY: 230, target: region }]
    });

    // 重拉跟着当前选中的筛选走，不会退回默认的 type=all
    await waitFor(() => expect(rankingUrls()).toHaveLength(countBeforePull + 1));
    expect(rankingUrls().at(-1)).toContain("type=stock");
    expect(screen.getByText("1. 标的热度")).toBeInTheDocument();
  });

  it("defaults news materials to stock feed, appends next page, and keeps news highlighted in detail", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/news";
    const setNavigationState = vi.fn();
    window.LiuliNative = { setNavigationState };
    vi.stubGlobal("IntersectionObserver", DashboardObserverFake);
    const firstItems = Array.from({ length: 20 }, (_, index) => ({
      id: index + 1,
      stock_id: 18,
      stock_name: index === 0 ? "宁德时代" : `标的 ${index + 1}`,
      stock_code: index === 0 ? "300750" : `${300750 + index}`,
      impact_direction: index === 0 ? "weaken" : "noise",
      material_title: index === 0 ? "海外订单增速放缓" : `标的材料 ${index + 1}`,
      material_summary: index === 0 ? "短期需求承压" : null,
      material_source_name: "来源 C",
      material_time: "2026-07-29T11:00:00+08:00"
    }));
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/stock-analysis/materials/1")) {
        return new Response(JSON.stringify({
          id: 1,
          stock_id: 18,
          stock_name: "宁德时代",
          stock_code: "300750",
          impact_direction: "weaken",
          material_title: "海外订单增速放缓",
          material_content: "海外订单增速放缓的完整正文",
          material_source_name: "来源 C",
          status: "confirmed"
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/api/stock-analysis/materials")) {
        const secondPage = url.includes("offset=20");
        return new Response(JSON.stringify({
          items: secondPage ? [{
            id: 21,
            stock_id: 19,
            stock_name: "贵州茅台",
            stock_code: "600519",
            impact_direction: "support",
            material_title: "第二页标的材料",
            material_source_name: "来源 D",
            material_time: "2026-07-29T09:00:00+08:00"
          }] : firstItems,
          total: 21,
          limit: 20,
          offset: secondPage ? 20 : 0,
          has_more: !secondPage,
          day_stats: [{ day: "2026-07-29", total: 21, positive: 6, negative: 3 }]
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ items: [], total: 0, limit: 20, offset: 0, has_more: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp();
    const materialsTab = await screen.findByRole("tab", { name: "材料" });
    fireEvent.click(materialsTab);
    await waitFor(() => expect(materialsTab).toHaveAttribute("aria-selected", "true"));

    // 默认停在标的，顶部吸顶日期横栏展示后端真实日汇总，底部胶囊提供「标的 / 赛道」切换
    expect(await screen.findByText("海外订单增速放缓")).toBeInTheDocument();
    expect(screen.getByText("21 条")).toBeInTheDocument();
    expect(screen.getByText("利好 6")).toBeInTheDocument();
    expect(screen.getByText("利空 3")).toBeInTheDocument();
    expect(screen.getByText("宁德时代")).toBeInTheDocument();
    expect(screen.getByText("300750")).toBeInTheDocument();
    expect(screen.getByText("短期需求承压")).toBeInTheDocument();
    expect(screen.getByText("利空")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "标的" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "赛道" })).toHaveAttribute("aria-pressed", "false");

    DashboardObserverFake.instances.at(-1)?.intersect();
    expect(await screen.findByText("第二页标的材料")).toBeInTheDocument();
    expect(screen.getByText("海外订单增速放缓")).toBeInTheDocument();
    const materialUrls = fetchMock.mock.calls
      .map(([input]) => String(input))
      .filter((url) => url.includes("/api/stock-analysis/materials"));
    expect(materialUrls).toHaveLength(2);
    expect(materialUrls.every((url) => url.includes("status=confirmed"))).toBe(true);
    expect(materialUrls.some((url) => url.includes("offset=0") && url.includes("limit=20"))).toBe(true);
    expect(materialUrls.some((url) => url.includes("offset=20") && url.includes("limit=20"))).toBe(true);

    // 从资讯材料点进详情，原生底栏保持高亮在「资讯」
    fireEvent.click(screen.getByText("海外订单增速放缓"));
    expect(await screen.findByText("海外订单增速放缓的完整正文")).toBeInTheDocument();
    await waitFor(() => expect(setNavigationState).toHaveBeenLastCalledWith("news", true, true));
  });

  it("refreshes the stock pool on pull without rendering a bottom switcher", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/dashboard";
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/stock-analysis/pool") || url.includes("/api/track-discovery/tracks")) {
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/api/console/workbench-today")) {
        return new Response(JSON.stringify({ market_indices: { items: [] } }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(JSON.stringify({ items: [], total: 0, limit: 4, offset: 0, has_more: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const poolUrls = () => fetchMock.mock.calls
      .map(([input]) => String(input))
      .filter((url) => url.includes("/api/stock-analysis/pool"));

    renderApp();
    const stockTab = await screen.findByRole("tab", { name: "标的" });
    fireEvent.click(stockTab);
    await waitFor(() => expect(stockTab).toHaveAttribute("aria-selected", "true"));
    expect(await screen.findByText("该状态下暂无标的")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "标的视图" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "标的材料" })).not.toBeInTheDocument();

    const poolCountBeforePull = poolUrls().length;
    const region = await screen.findByLabelText("标的页下拉刷新");
    fireEvent.touchStart(region, {
      touches: [{ identifier: 1, clientX: 120, clientY: 100, target: region }]
    });
    fireEvent.touchMove(region, {
      touches: [{ identifier: 1, clientX: 122, clientY: 230, target: region }]
    });
    fireEvent.touchEnd(region, {
      touches: [],
      changedTouches: [{ identifier: 1, clientX: 122, clientY: 230, target: region }]
    });

    await waitFor(() => expect(poolUrls()).toHaveLength(poolCountBeforePull + 1));
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/api/stock-analysis/materials"))).toBe(false);
  });

  it("keeps edit groups as the pinned note navigation action", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/notes";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => new Response(
        String(input).includes("note-groups")
          ? "[]"
          : JSON.stringify({ items: [], total: 0, limit: 30, offset: 0, has_more: false }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      ))
    );

    renderApp();

    const editGroups = await screen.findByRole("button", { name: "编辑分组" });
    expect(editGroups).toHaveClass("secondary-navigation__end-action");
    // 只显示图标，不再是蓝色的「编辑」两个字
    expect(editGroups).toHaveTextContent("");
    expect(editGroups.querySelector("svg")).not.toBeNull();
    // 一屏摆五个页签：全部加四个自定义分组
    expect(document.querySelector(".secondary-navigation__track--fixed-count")).toHaveStyle({ "--secondary-navigation-visible-count": "5" });
    expect(screen.queryByText("编辑", { selector: ".note-toolbar *" })).not.toBeInTheDocument();
  });

  it("persists all custom note groups after direct handle reorder without sending the fixed all tab", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/notes";
    const reorderBodies: unknown[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/knowledge/note-groups/reorder")) {
        reorderBodies.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify([
          { id: 2, name: "原则", sort_order: 0, status: "active" },
          { id: 1, name: "复盘", sort_order: 1, status: "active" }
        ]), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/api/knowledge/note-groups")) {
        return new Response(JSON.stringify([
          { id: 1, name: "复盘", sort_order: 0, status: "active" },
          { id: 2, name: "原则", sort_order: 1, status: "active" }
        ]), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/api/market-radar/tags")) {
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ items: [], total: 0, limit: 30, offset: 0, has_more: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "编辑分组" }));
    const first = await screen.findByTestId("note-group-1");
    const second = screen.getByTestId("note-group-2");
    vi.spyOn(first, "getBoundingClientRect").mockReturnValue({ top: 0, bottom: 44, height: 44 } as DOMRect);
    vi.spyOn(second, "getBoundingClientRect").mockReturnValue({ top: 44, bottom: 88, height: 44 } as DOMRect);

    const handle = screen.getByRole("button", { name: "调整复盘顺序" });
    fireEvent.pointerDown(handle, { pointerId: 10, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(handle, { pointerId: 10, clientX: 20, clientY: 75 });
    fireEvent.pointerUp(handle, { pointerId: 10, clientX: 20, clientY: 75 });

    await waitFor(() => expect(reorderBodies).toEqual([{ ordered_ids: [2, 1] }]));
    const tabs = screen.getAllByRole("tab").map((item) => item.textContent);
    // 「全部」固定在最前，不参与排序；自定义分组按新顺序跟在后面
    expect(tabs).toEqual(["全部", "原则", "复盘"]);
  });

  it("edits a note group name inline and updates the note tabs", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/notes";
    vi.stubGlobal("visualViewport", {
      height: 480,
      offsetTop: 12,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    });
    const updateBodies: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/knowledge/note-groups/1")) {
        updateBodies.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ id: 1, name: "每周复盘", sort_order: 0, status: "active" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (url.includes("/api/knowledge/note-groups")) {
        return new Response(JSON.stringify([
          { id: 1, name: "复盘", sort_order: 0, status: "active" }
        ]), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/api/market-radar/tags")) {
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ items: [], total: 0, limit: 30, offset: 0, has_more: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }));

    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "编辑分组" }));
    expect(screen.getByText("笔记分组").closest(".sheet-backdrop")).toHaveStyle({ height: "480px", top: "12px" });
    fireEvent.click(await screen.findByRole("button", { name: "编辑复盘" }));
    fireEvent.change(screen.getByRole("textbox", { name: "分组名称" }), { target: { value: "每周复盘" } });
    fireEvent.click(screen.getByRole("button", { name: "保存分组名称" }));

    await waitFor(() => expect(updateBodies).toEqual([{
      id: 1,
      name: "每周复盘",
      sort_order: 0,
      status: "active"
    }]));
    expect(await screen.findByRole("tab", { name: "每周复盘" })).toBeInTheDocument();
  });

  it("rolls note groups back and reports an atomic reorder failure", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/notes";
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/knowledge/note-groups/reorder")) {
        return new Response(JSON.stringify({ detail: "order mismatch" }), {
          status: 400,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (url.includes("/api/knowledge/note-groups")) {
        return new Response(JSON.stringify([
          { id: 1, name: "复盘", sort_order: 0, status: "active" },
          { id: 2, name: "原则", sort_order: 1, status: "active" }
        ]), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/api/market-radar/tags")) {
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ items: [], total: 0, limit: 30, offset: 0, has_more: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }));

    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "编辑分组" }));
    const first = await screen.findByTestId("note-group-1");
    const second = screen.getByTestId("note-group-2");
    vi.spyOn(first, "getBoundingClientRect").mockReturnValue({ top: 0, bottom: 44, height: 44 } as DOMRect);
    vi.spyOn(second, "getBoundingClientRect").mockReturnValue({ top: 44, bottom: 88, height: 44 } as DOMRect);

    const handle = screen.getByRole("button", { name: "调整复盘顺序" });
    fireEvent.pointerDown(handle, { pointerId: 11, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(handle, { pointerId: 11, clientX: 20, clientY: 75 });
    fireEvent.pointerUp(handle, { pointerId: 11, clientX: 20, clientY: 75 });

    expect(await screen.findByText("分组排序保存失败，请重试")).toBeInTheDocument();
    await waitFor(() => {
      const tabs = screen.getAllByRole("tab").map((item) => item.textContent);
      expect(tabs).toEqual(["全部", "复盘", "原则"]);
    });
  });

  it("places the note body above a single time, group, and tags row", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/notes";
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const payload = url.includes("note-groups")
        ? [{ id: 3, name: "投资复盘", sort_order: 0, status: "active" }]
        : url.includes("market-radar/tags")
          ? []
          : {
              items: [
                {
                  id: 9,
                  content: "关注产业链变化",
                  status: "active",
                  updated_at: "2026-07-25T09:30:00",
                  group: { id: 3, name: "投资复盘", sort_order: 0, status: "active" },
                  tags: [{ id: 5, name: "半导体" }, { id: 6, name: "产业链" }]
                },
                {
                  id: 10,
                  content: "无分组随手记",
                  status: "active",
                  updated_at: "2026-07-25T10:00:00",
                  group: null,
                  tags: []
                }
              ],
              total: 2,
              limit: 30,
              offset: 0,
              has_more: false
            };
      return new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } });
    }));

    renderApp();

    const body = await screen.findByText("关注产业链变化");
    const meta = body.nextElementSibling;
    expect(meta).toHaveClass("note-card-meta");
    expect(meta?.firstElementChild).toHaveAttribute("datetime", "2026-07-25T09:30:00");
    expect(meta?.children[1]).toHaveTextContent("投资复盘");
    expect(meta?.children[1]).toHaveAttribute("data-group-tone", "violet");
    expect(meta?.children[2]).toHaveTextContent("#半导体 #产业链");
    expect(meta?.nextElementSibling).toBeNull();

    const ungroupedMeta = screen.getByText("无分组随手记").nextElementSibling;
    expect(ungroupedMeta?.querySelector("time")).toBeInTheDocument();
    expect(ungroupedMeta?.querySelector(".note-card-group, .note-card-tags")).toBeNull();
    const noteEntry = screen.getByRole("button", { name: "写笔记" });
    expect(noteEntry).toHaveClass("floating-button");
  });

  it("labels stock detail materials as 利好 or 利空 and leaves noise unlabelled", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/stocks/12";
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (!url.includes("/api/stock-analysis/stocks/12/detail")) {
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({
        stock: { id: 12, stock_name: "示例股份", stock_code: "600000", status: "watching" },
        pool: null,
        summary: { material_count: 80 },
        tracks: [],
        latest_score: null,
        latest_valuation: null,
        score_history: [],
        materials: [
          { id: 1, impact_direction: "positive", status: "confirmed", material_title: "订单超预期" },
          { id: 2, impact_direction: "negative", status: "confirmed", material_title: "毛利率下滑" },
          { id: 3, impact_direction: "neutral", status: "pending", material_title: "高管变动" },
          { id: 4, impact_direction: "noise", status: "confirmed", material_title: "无关快讯" }
        ],
        disclosures: [
          {
            id: 101,
            disclosure_type: "annual_report",
            title: "示例股份：2025年年度报告",
            report_period: "2025A",
            publish_time: "2026-04-30T20:00:00Z",
            source_url: "https://example.com/annual.pdf"
          },
          {
            id: 102,
            disclosure_type: "announcement",
            title: "示例股份：关于股东增持进展的公告",
            publish_time: "2026-05-10T18:00:00Z",
            source_url: null
          }
        ],
        notes: []
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }));

    renderApp();

    // 子页签挂在横滑分页器上，点胶囊页签也走分页器的归位动画
    fireEvent.click(await screen.findByRole("button", { name: "材料" }));
    expect(screen.getByTestId("horizontal-tab-pager")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "材料" })).toHaveAttribute("aria-pressed", "true"));

    const positive = await screen.findByText("利好");
    expect(positive).toHaveClass("material-direction--positive");
    expect(positive.closest(".material-card")).toHaveTextContent("订单超预期");
    expect(screen.getByText("利空")).toHaveClass("material-direction--negative");
    expect(screen.getByText("中性")).toHaveClass("material-direction--neutral");
    expect(screen.getByText("近 4 条 · 共 80 条")).toBeInTheDocument();
    expect(screen.queryByText("无关快讯")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "看全部" }));
    const noiseCard = (await screen.findByText("无关快讯")).closest(".material-card");
    expect(noiseCard?.querySelector(".material-direction")).toBeNull();
    // 公告财报已独立拆到「公告」页签，不再混在「材料」页签里
    expect(screen.queryByText("示例股份：2025年年度报告")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "公告" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "公告" })).toHaveAttribute("aria-pressed", "true"));
    const annualLink = (await screen.findByText("示例股份：2025年年度报告")).closest("a");
    expect(annualLink).toHaveAttribute("href", "https://example.com/annual.pdf");
    expect(annualLink).toHaveTextContent("年报 · 2025A");
    expect(screen.getByText("示例股份：关于股东增持进展的公告")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "只看财报" }));
    expect(screen.getByText("示例股份：2025年年度报告")).toBeInTheDocument();
    expect(screen.queryByText("示例股份：关于股东增持进展的公告")).not.toBeInTheDocument();
  });

  it("reloads the note list and its group tabs after a top pull", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/notes";
    let noteContent = "第一版想法";
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const payload = url.includes("note-groups")
        ? [{ id: 3, name: "投资复盘", sort_order: 0, status: "active" }]
        : url.includes("market-radar/tags")
          ? []
          : {
              items: [{ id: 9, content: noteContent, status: "active", updated_at: "2026-07-25T09:30:00", group: null, tags: [] }],
              total: 1,
              limit: 30,
              offset: 0,
              has_more: false
            };
      return new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp();

    expect(await screen.findByText("第一版想法")).toBeInTheDocument();
    const pullRegion = screen.getByLabelText("笔记下拉刷新");
    noteContent = "刷新后的想法";
    fireEvent.touchStart(pullRegion, {
      touches: [{ identifier: 1, clientX: 120, clientY: 100, target: pullRegion }]
    });
    fireEvent.touchMove(pullRegion, {
      touches: [{ identifier: 1, clientX: 120, clientY: 230, target: pullRegion }]
    });
    fireEvent.touchEnd(pullRegion, {
      changedTouches: [{ identifier: 1, clientX: 120, clientY: 230, target: pullRegion }]
    });

    expect(await screen.findByText("刷新后的想法")).toBeInTheDocument();
    await waitFor(() => {
      expect(fetchMock.mock.calls.filter(([input]) => String(input).includes("/api/knowledge/note-groups"))).toHaveLength(2);
    });
  });

  it("searches existing tags and submits persistent tag relations for a note", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/notes/9";
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("note-groups")) return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      if (url.includes("market-radar/tags")) return new Response(JSON.stringify([
        { id: 5, name: "半导体", status: "active" },
        { id: 8, name: "AI 算力", status: "active" },
        { id: 13, name: "已停用", status: "disabled" }
      ]), { status: 200, headers: { "Content-Type": "application/json" } });
      const note = { id: 9, content: "关注产业链变化", status: "active", tags_text: "半导体", tags: [{ id: 5, name: "半导体" }] };
      return new Response(JSON.stringify(note), { status: init?.method === "PUT" ? 200 : 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp();
    expect(await screen.findByRole("button", { name: /#半导体/ })).toBeInTheDocument();
    const tagsInput = screen.getByPlaceholderText("搜索并选择关联标签");
    fireEvent.change(tagsInput, { target: { value: "算力" } });
    expect(await screen.findByRole("option", { name: "#AI 算力" })).toBeInTheDocument();
    expect(screen.queryByText("#已停用")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("option", { name: "#AI 算力" }));
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));

    await waitFor(() => {
      const putCall = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT");
      expect(putCall).toBeDefined();
      expect(JSON.parse(String(putCall?.[1]?.body))).toMatchObject({ tags: null, tag_ids: [5, 8] });
    });
  });

  it("opens tasks on AI recommendations before pending reports and alert events", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/tasks";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ items: [], total: 0, limit: 50, offset: 0, has_more: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        })
      )
    );

    renderApp();

    const tabs = await screen.findAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["推荐词", "报告", "笔记", "预警"]);
    expect(screen.getByRole("tab", { name: "推荐词" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByPlaceholderText("搜索推荐词")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "新增 AI 推荐词" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "已通过" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "已拒绝" })).not.toBeInTheDocument();
  });

  function pendingReportsFetchMock(rows: unknown[]) {
    const calls: Array<{ url: string; method: string }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: String(init?.method ?? "GET") });
      if (url.includes("/api/knowledge/research-feedback")) {
        return new Response(JSON.stringify(rows), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ items: [], total: 0, limit: 50, offset: 0, has_more: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });
    return { calls, fetchMock };
  }

  const pendingReportRow = {
    id: 7,
    title: "宁德时代-2026-09-12-标的评级报告",
    report_id: 41,
    researcher_code: "R001",
    business_module: "stock_analysis",
    source: "mcp",
    status: "received",
    returned_at: "2026-09-12T14:32:00"
  };

  it("lists pending reports the backend marked importable", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/tasks";
    const { calls, fetchMock } = pendingReportsFetchMock([pendingReportRow]);
    vi.stubGlobal("fetch", fetchMock);

    renderApp();
    fireEvent.click(await screen.findByRole("tab", { name: "报告" }));

    expect(await screen.findByRole("button", { name: "阅读" })).toBeInTheDocument();
    expect(screen.getByText("宁德时代-2026-09-12-标的评级报告")).toBeInTheDocument();
    expect(screen.getByText("标的评级报告")).toBeInTheDocument();
    expect(screen.getByText("R001")).toBeInTheDocument();
    expect(screen.queryByText("stock_analysis")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "导入" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "删除" })).toBeInTheDocument();
    const listCall = calls.find((call) => call.url.includes("/api/knowledge/research-feedback"));
    expect(new URL(String(listCall?.url), "http://localhost").searchParams.get("pending_import")).toBe("true");
  });

  it("opens the report reader from a pending report", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/tasks";
    const { fetchMock } = pendingReportsFetchMock([pendingReportRow]);
    vi.stubGlobal("fetch", fetchMock);

    renderApp();
    fireEvent.click(await screen.findByRole("tab", { name: "报告" }));
    fireEvent.click(await screen.findByRole("button", { name: "阅读" }));

    await waitFor(() => expect(window.location.hash).toBe("#/reports/41"));
  });

  it("imports a pending report and reloads the list", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/tasks";
    const { calls, fetchMock } = pendingReportsFetchMock([pendingReportRow]);
    vi.stubGlobal("fetch", fetchMock);

    renderApp();
    fireEvent.click(await screen.findByRole("tab", { name: "报告" }));
    fireEvent.click(await screen.findByRole("button", { name: "导入" }));

    await waitFor(() => expect(calls.some((call) => call.method === "POST" && call.url.includes("/research-feedback/7/import"))).toBe(true));
    expect(await screen.findByText("已导入《宁德时代-2026-09-12-标的评级报告》")).toBeInTheDocument();
    await waitFor(() => expect(calls.filter((call) => call.method === "GET" && call.url.includes("pending_import")).length).toBeGreaterThan(1));
  });

  it("shows the backend reason when a pending report import fails", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/tasks";
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (String(init?.method ?? "GET") === "POST" && url.includes("/import")) {
        return new Response(JSON.stringify({ detail: "未找到股票：宁德时代" }), {
          status: 400,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (url.includes("/api/knowledge/research-feedback")) {
        return new Response(JSON.stringify([pendingReportRow]), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ items: [], total: 0, limit: 50, offset: 0, has_more: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp();
    fireEvent.click(await screen.findByRole("tab", { name: "报告" }));
    fireEvent.click(await screen.findByRole("button", { name: "导入" }));

    expect(await screen.findByText("导入失败：未找到股票：宁德时代")).toBeInTheDocument();
  });

  it("deletes a pending report only after the confirmation sheet", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/tasks";
    const { calls, fetchMock } = pendingReportsFetchMock([pendingReportRow]);
    vi.stubGlobal("fetch", fetchMock);

    renderApp();
    fireEvent.click(await screen.findByRole("tab", { name: "报告" }));
    fireEvent.click(await screen.findByRole("button", { name: "删除" }));

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    fireEvent.click(await screen.findByRole("button", { name: "确认删除" }));

    await waitFor(() => expect(calls.some((call) => call.method === "DELETE" && call.url.includes("/research-feedback/7"))).toBe(true));
  });

  it("refreshes pending reports on pull", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/tasks";
    const { calls, fetchMock } = pendingReportsFetchMock([pendingReportRow]);
    vi.stubGlobal("fetch", fetchMock);

    renderApp();
    fireEvent.click(await screen.findByRole("tab", { name: "报告" }));
    await screen.findByText("宁德时代-2026-09-12-标的评级报告");
    const listCalls = () => calls.filter((call) => call.method === "GET" && call.url.includes("pending_import")).length;
    const before = listCalls();

    const pullRegion = screen.getByLabelText("待处理报告下拉刷新");
    // 切页动画落定前报告页还是相邻页，下拉只归当前页
    await waitFor(() => expect(pullRegion.closest(".horizontal-tab-pager__page--current")).not.toBeNull());
    fireEvent.touchStart(pullRegion, { touches: [{ identifier: 1, clientX: 120, clientY: 100, target: pullRegion }] });
    fireEvent.touchMove(pullRegion, { touches: [{ identifier: 1, clientX: 121, clientY: 230, target: pullRegion }] });
    fireEvent.touchEnd(pullRegion, { changedTouches: [{ identifier: 1, clientX: 121, clientY: 230, target: pullRegion }] });

    await waitFor(() => expect(listCalls()).toBeGreaterThan(before));
  });

  it("rewinds alert paging after a pull refresh", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/tasks";
    const alertRequests: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (!url.includes("/api/alerts/events")) {
        return new Response(JSON.stringify({ items: [], total: 0, limit: 50, offset: 0, has_more: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      alertRequests.push(url);
      const offset = Number(new URL(url, "http://localhost").searchParams.get("offset") ?? 0);
      return new Response(JSON.stringify({
        items: [{ id: offset + 1, status: "unread", event_level: "info", title: `事件-${offset}`, message: "内容", event_time: "2026-07-20T00:00:00" }],
        total: 200,
        limit: 50,
        offset,
        has_more: true
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp();
    fireEvent.click(await screen.findByRole("tab", { name: "预警" }));
    await screen.findByText("事件-0");
    fireEvent.click(await screen.findByRole("button", { name: "加载更多" }));
    await screen.findByText("事件-50");

    const pullRegion = screen.getByLabelText("预警事件下拉刷新");
    fireEvent.touchStart(pullRegion, { touches: [{ identifier: 1, clientX: 120, clientY: 100, target: pullRegion }] });
    fireEvent.touchMove(pullRegion, { touches: [{ identifier: 1, clientX: 121, clientY: 230, target: pullRegion }] });
    fireEvent.touchEnd(pullRegion, { changedTouches: [{ identifier: 1, clientX: 121, clientY: 230, target: pullRegion }] });

    await waitFor(() => expect(alertRequests).toHaveLength(3));
    expect(new URL(alertRequests[2], "http://localhost").searchParams.get("offset")).toBe("0");
  });

  it("lists only unread alerts and returns to the alerts tab without the handled one", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/tasks";
    const listUrls: string[] = [];
    let handled = false;
    const event = (id: number) => ({ id, status: "unread", event_level: "info", title: `预警-${id}`, message: "内容", event_time: "2026-07-20T00:00:00" });
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/alerts/events/1/handle")) {
        handled = true;
        return json({ ...event(1), status: "handled" });
      }
      if (url.includes("/api/alerts/events/1")) return json(event(1));
      if (url.includes("/api/alerts/events")) {
        listUrls.push(url);
        const items = handled ? [event(2)] : [event(1), event(2)];
        return json({ items, total: items.length, limit: 50, offset: 0, has_more: false });
      }
      return json({ items: [], total: 0, limit: 50, offset: 0, has_more: false });
    }));

    // 线上 QueryClient 是 refetchOnMount: false，回列表不会自己补拉，这正是要测的
    renderApp(createMobileQueryClient());
    fireEvent.click(await screen.findByRole("tab", { name: "预警" }));
    fireEvent.click(await screen.findByText("预警-1"));
    fireEvent.click(await screen.findByRole("button", { name: "标记已处理" }));

    await waitFor(() => expect(window.location.hash).toBe("#/tasks"));
    await screen.findByText("预警-2");
    await waitFor(() => expect(screen.queryByText("预警-1")).not.toBeInTheDocument());
    expect(screen.getByRole("tab", { name: "预警" })).toHaveAttribute("aria-selected", "true");
    expect(listUrls.every((url) => new URL(url, "http://localhost").searchParams.get("status") === "unread")).toBe(true);
  });

  it("moves the pending hint count into the load-more remaining count", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/tasks";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({
          items: [
            { id: 1, suggested_text: "推荐词一", status: "pending", rejected_count: 0 },
            { id: 2, suggested_text: "推荐词二", status: "pending", rejected_count: 0 }
          ],
          total: 5,
          limit: 20,
          offset: 0,
          has_more: true
        }), { status: 200, headers: { "Content-Type": "application/json" } })
      )
    );

    renderApp();

    expect(await screen.findByRole("button", { name: "加载更多（3）" })).toBeInTheDocument();
    expect(screen.queryByText(/待审核\s*5/)).not.toBeInTheDocument();
    expect(screen.queryByText("点击卡片进入审核")).not.toBeInTheDocument();
  });

  it("resets AI recommendation pagination after a top pull", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/tasks";
    const suggestionRequests: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (!url.includes("/ai-tag-suggestions")) {
        return new Response(JSON.stringify({ items: [], total: 0, limit: 100, offset: 0, has_more: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      suggestionRequests.push(url);
      const offset = Number(new URL(url, "http://localhost").searchParams.get("offset") ?? 0);
      return new Response(JSON.stringify({
        items: [{ id: offset + suggestionRequests.length, suggested_text: `推荐词-${offset}-${suggestionRequests.length}`, status: "pending", rejected_count: 0 }],
        total: 50,
        limit: 20,
        offset,
        has_more: true
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp();

    expect(await screen.findByText("推荐词-0-1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "加载更多（49）" }));
    await screen.findByText("推荐词-20-2");

    const pullRegion = screen.getByLabelText("AI 推荐词下拉刷新");
    fireEvent.touchStart(pullRegion, {
      touches: [{ identifier: 1, clientX: 120, clientY: 100, target: pullRegion }]
    });
    fireEvent.touchMove(pullRegion, {
      touches: [{ identifier: 1, clientX: 121, clientY: 230, target: pullRegion }]
    });
    fireEvent.touchEnd(pullRegion, {
      changedTouches: [{ identifier: 1, clientX: 121, clientY: 230, target: pullRegion }]
    });

    await waitFor(() => expect(suggestionRequests).toHaveLength(3));
    expect(new URL(suggestionRequests[2], "http://localhost").searchParams.get("offset")).toBe("0");

    fireEvent.click(screen.getByRole("button", { name: "加载更多（49）" }));
    await waitFor(() => expect(suggestionRequests).toHaveLength(4));
    expect(new URL(suggestionRequests[3], "http://localhost").searchParams.get("offset")).toBe("20");
  });

  it("opens a compact review detail page when a recommendation card is clicked", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/tasks";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify(
        String(input).includes("/hotwords")
          ? { items: [], total: 0, limit: 100, offset: 0, has_more: false }
          : {
            items: [{
              id: 11,
              suggested_text: "半导体设备",
              score: 8.5,
              reason: "订单增长与国产替代共振",
              status: "pending",
              rejected_count: 3,
              created_at: "2026-07-20T08:00:00Z"
            }],
            total: 1,
            limit: 20,
            offset: 0,
            has_more: false
          }
      ), { status: 200, headers: { "Content-Type": "application/json" } }))
    );

    renderApp();
    const card = (await screen.findByText("半导体设备")).closest("button");
    expect(card).not.toBeNull();
    fireEvent.click(card!);

    expect(await screen.findByRole("heading", { name: "审核推荐词" })).toBeInTheDocument();
    expect(window.location.hash).toBe("#/tasks/suggestions/11");
    expect(screen.getByText("订单增长与国产替代共振")).toBeInTheDocument();
    expect(screen.getByLabelText("最终标签词")).toHaveValue("半导体设备");
    expect(screen.queryByText(/评分/)).not.toBeInTheDocument();
    expect(screen.queryByText(/历史拒绝/)).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByText("长按卡片 1 秒进行审核")).not.toBeInTheDocument();
  });

  it("restores a directly opened recommendation detail from session storage", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.sessionStorage.setItem("liuli.mobile.ai-suggestion.31", JSON.stringify({
      id: 31,
      suggested_text: "先进封装",
      reason: "封装技术持续演进",
      status: "pending",
      rejected_count: 0
    }));
    window.location.hash = "#/tasks/suggestions/31";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ items: [], total: 0, limit: 100, offset: 0, has_more: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        })
      )
    );

    renderApp();

    expect(await screen.findByRole("heading", { name: "审核推荐词" })).toBeInTheDocument();
    expect(screen.getByText("先进封装")).toBeInTheDocument();
    expect(screen.getByText("封装技术持续演进")).toBeInTheDocument();
  });

  it("shows a deterministic fallback when recommendation detail data is unavailable", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/tasks/suggestions/99";
    vi.stubGlobal("fetch", vi.fn());

    renderApp();

    expect(await screen.findByText("推荐词数据已失效")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "返回待办列表" }));
    expect(window.location.hash).toBe("#/tasks");
  });

  it("approves a recommendation from the detail page and returns to tasks", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.sessionStorage.setItem("liuli.mobile.ai-suggestion.33", JSON.stringify({
      id: 33,
      suggested_text: "机器人关节",
      reason: "产业链需求增加",
      status: "pending",
      rejected_count: 0
    }));
    window.location.hash = "#/tasks/suggestions/33";
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => new Response(JSON.stringify(
      init?.method === "POST"
        ? { id: 33, suggested_text: "机器人关节", status: "approved", rejected_count: 0 }
        : { items: [], total: 0, limit: 100, offset: 0, has_more: false }
    ), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    renderApp();
    fireEvent.change(await screen.findByLabelText("最终标签词"), { target: { value: "机器人核心零部件" } });
    fireEvent.click(screen.getByRole("button", { name: "通过" }));

    await waitFor(() => expect(window.location.hash).toBe("#/tasks"));
    const approveCall = fetchMock.mock.calls.find(([input, init]) =>
      init?.method === "POST" && String(input).includes("/ai-tag-suggestions/33/approve")
    );
    expect(approveCall).toBeDefined();
    expect(JSON.parse(String(approveCall?.[1]?.body))).toMatchObject({
      final_tag_name: "机器人核心零部件",
      target_type: "hotword"
    });
  });

  it("keeps the review open and shows the latest structured error for each action", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.sessionStorage.setItem("liuli.mobile.ai-suggestion.33", JSON.stringify({
      id: 33, suggested_text: "机器人", status: "pending", rejected_count: 0
    }));
    window.location.hash = "#/tasks/suggestions/33";
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json({ items: [] });
      const message = String(input).endsWith("/approve") ? "标签已归属其他热词" : "推荐词已处理";
      return Response.json({ detail: { message, tag_id: 42 } }, { status: 409 });
    }));
    renderApp();
    fireEvent.change(await screen.findByLabelText("最终标签词"), { target: { value: "机器人关节" } });
    fireEvent.click(screen.getByRole("button", { name: "通过" }));
    expect(await screen.findByText("标签已归属其他热词")).toBeInTheDocument();
    expect(screen.getByLabelText("最终标签词")).toHaveValue("机器人关节");
    fireEvent.click(screen.getByRole("button", { name: "拒绝" }));
    expect(await screen.findByText("推荐词已处理")).toBeInTheDocument();
    expect(screen.queryByText("标签已归属其他热词")).not.toBeInTheDocument();
  });

  it("restores the AI recommendation list around the next card after approval", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/tasks";
    vi.spyOn(window, "scrollY", "get").mockReturnValue(640);
    let approved = false;
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const top = this.dataset.suggestionId === "42" ? (approved ? 100 : 180) : 40;
      return {
        x: 0,
        y: top,
        top,
        right: 320,
        bottom: top + 72,
        left: 0,
        width: 320,
        height: 72,
        toJSON: () => ({})
      };
    });
    let pendingListGetCount = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST" && url.includes("/ai-tag-suggestions/41/approve")) {
        approved = true;
        return new Response(JSON.stringify({
          id: 41,
          suggested_text: "第一条推荐词",
          status: "approved",
          rejected_count: 0
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/ai-tag-suggestions")) {
        pendingListGetCount += 1;
        return new Response(JSON.stringify({
          items: approved ? [{
            id: 42,
            suggested_text: "第二条推荐词",
            reason: "保留当前位置的锚点",
            status: "pending",
            rejected_count: 0
          }] : [{
            id: 41,
            suggested_text: "第一条推荐词",
            reason: "审核后从列表移除",
            status: "pending",
            rejected_count: 0
          }, {
            id: 42,
            suggested_text: "第二条推荐词",
            reason: "保留当前位置的锚点",
            status: "pending",
            rejected_count: 0
          }],
          total: approved ? 1 : 2,
          limit: 20,
          offset: 0,
          has_more: false
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({
        items: [],
        total: 0,
        limit: 100,
        offset: 0,
        has_more: false
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp();
    fireEvent.click((await screen.findByText("第一条推荐词")).closest("button")!);
    fireEvent.click(await screen.findByRole("button", { name: "通过" }));

    await waitFor(() => expect(window.location.hash).toBe("#/tasks"));
    expect(screen.queryByText("第一条推荐词")).not.toBeInTheDocument();
    expect(await screen.findByText("第二条推荐词")).toBeInTheDocument();
    await waitFor(() => {
      expect(window.scrollTo).toHaveBeenCalledWith({ top: 560, behavior: "auto" });
    });
    expect(pendingListGetCount).toBeGreaterThan(1);
    expect(screen.queryByText("待审核 1")).not.toBeInTheDocument();
    rectSpy.mockRestore();
  });

  it("restores the AI recommendation list scroll position when no next card remains", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/tasks";
    vi.spyOn(window, "scrollY", "get").mockReturnValue(640);
    let approved = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST" && url.includes("/ai-tag-suggestions/51/approve")) {
        approved = true;
        return new Response(JSON.stringify({
          id: 51,
          suggested_text: "最后一条推荐词",
          status: "approved",
          rejected_count: 0
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/ai-tag-suggestions")) {
        return new Response(JSON.stringify({
          items: approved ? [] : [{
            id: 51,
            suggested_text: "最后一条推荐词",
            reason: "没有可用的下一条锚点",
            status: "pending",
            rejected_count: 0
          }],
          total: approved ? 0 : 1,
          limit: 20,
          offset: 0,
          has_more: false
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({
        items: [],
        total: 0,
        limit: 100,
        offset: 0,
        has_more: false
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp();
    fireEvent.click((await screen.findByText("最后一条推荐词")).closest("button")!);
    fireEvent.click(await screen.findByRole("button", { name: "通过" }));

    expect(await screen.findByText("暂无待审核推荐词")).toBeInTheDocument();
    await waitFor(() => {
      expect(window.scrollTo).toHaveBeenCalledWith({ top: 640, behavior: "auto" });
    });
  });

  it("rejects one recommendation without confirmation and returns to tasks", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.sessionStorage.setItem("liuli.mobile.ai-suggestion.32", JSON.stringify({
      id: 32,
      suggested_text: "液冷服务器",
      reason: "数据中心散热需求提升",
      status: "pending",
      rejected_count: 0
    }));
    window.location.hash = "#/tasks/suggestions/32";
    const confirmSpy = vi.spyOn(window, "confirm");
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => new Response(JSON.stringify(
      init?.method === "POST"
        ? { id: 32, suggested_text: "液冷服务器", status: "rejected", rejected_count: 1 }
        : { items: [], total: 0, limit: 100, offset: 0, has_more: false }
    ), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "拒绝" }));

    await waitFor(() => expect(window.location.hash).toBe("#/tasks"));
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([input, init]) =>
      init?.method === "POST" && String(input).includes("/ai-tag-suggestions/32/reject")
    )).toBe(true);
  });

  it("rejects every currently loaded recommendation one by one and reports the success count", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/tasks";
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST" && url.includes("/reject")) {
        return new Response(JSON.stringify({ id: Number(url.match(/suggestions\/(\d+)/)?.[1]), status: "rejected" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(JSON.stringify({
        items: [
          { id: 21, suggested_text: "推荐词一", score: 7, reason: "原因一", status: "pending", rejected_count: 0 },
          { id: 22, suggested_text: "推荐词二", score: 6, reason: "原因二", status: "pending", rejected_count: 1 }
        ],
        total: 4,
        limit: 20,
        offset: 0,
        has_more: true
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const confirmSpy = vi.spyOn(window, "confirm");

    renderApp();
    await screen.findByText("推荐词二");
    fireEvent.click(screen.getByRole("button", { name: "一键拒绝已加载推荐词" }));

    expect(await screen.findByText("已拒绝 2 条推荐词")).toBeInTheDocument();
    const rejectCalls = fetchMock.mock.calls.filter(([input, init]) =>
      init?.method === "POST" && String(input).includes("/reject")
    );
    expect(rejectCalls.map(([input]) => String(input))).toEqual([
      expect.stringContaining("/ai-tag-suggestions/21/reject"),
      expect.stringContaining("/ai-tag-suggestions/22/reject")
    ]);
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("continues bulk rejection after a failure and reports both counts", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/tasks";
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST" && url.includes("/41/reject")) {
        return Response.json({ detail: { message: "推荐词已处理" } }, { status: 409 });
      }
      if (init?.method === "POST" && url.includes("/reject")) {
        return new Response(JSON.stringify({ id: 42, status: "rejected" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(JSON.stringify({
        items: [
          { id: 41, suggested_text: "失败项", reason: "原因一", status: "pending", rejected_count: 0 },
          { id: 42, suggested_text: "成功项", reason: "原因二", status: "pending", rejected_count: 0 }
        ],
        total: 2,
        limit: 20,
        offset: 0,
        has_more: false
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp();
    await screen.findByText("成功项");
    fireEvent.click(screen.getByRole("button", { name: "一键拒绝已加载推荐词" }));

    expect(await screen.findByText("已拒绝 1 条，1 条失败。「失败项」推荐词已处理")).toBeInTheDocument();
    expect(screen.getByText("失败项")).toBeInTheDocument();
    expect(screen.queryByText("成功项")).not.toBeInTheDocument();
  });

  it("keeps all loaded rows when every bulk rejection request fails", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/tasks";
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") return new Response("failed", { status: 500 });
      return new Response(JSON.stringify({
        items: [
          { id: 61, suggested_text: "保留一", reason: "原因一", status: "pending", rejected_count: 0 },
          { id: 62, suggested_text: "保留二", reason: "原因二", status: "pending", rejected_count: 0 }
        ],
        total: 2,
        limit: 20,
        offset: 0,
        has_more: false
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp();
    await screen.findByText("保留二");
    fireEvent.click(screen.getByRole("button", { name: "一键拒绝已加载推荐词" }));

    expect(await screen.findByText("已拒绝 0 条，2 条失败")).toBeInTheDocument();
    expect(screen.getByText("保留一")).toBeInTheDocument();
    expect(screen.getByText("保留二")).toBeInTheDocument();
  });

  it("prevents duplicate bulk rejection while requests are running", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/tasks";
    let resolveReject!: () => void;
    const pendingReject = new Promise<void>((resolve) => { resolveReject = resolve; });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        await pendingReject;
        return new Response(JSON.stringify({ id: 51, status: "rejected" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(JSON.stringify({
        items: [{ id: 51, suggested_text: "唯一推荐词", reason: "原因", status: "pending", rejected_count: 0 }],
        total: 1,
        limit: 20,
        offset: 0,
        has_more: false
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp();
    await screen.findByText("唯一推荐词");
    const button = screen.getByRole("button", { name: "一键拒绝已加载推荐词" });
    fireEvent.click(button);
    fireEvent.click(button);

    await waitFor(() => expect(button).toBeDisabled());
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
    resolveReject();
    expect(await screen.findByText("已拒绝 1 条推荐词")).toBeInTheDocument();
  });

  it("shows unhandled task counts by type on the today welcome card", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/dashboard";
    const page = (total: number) => JSON.stringify({ items: [], total, limit: 1, offset: 0, has_more: total > 1 });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        const json = (body: string) => new Response(body, { status: 200, headers: { "Content-Type": "application/json" } });
        if (url.includes("/api/console/workbench-today")) return json(JSON.stringify({ market_indices: { items: [] } }));
        if (url.includes("/api/market-radar/ai-tag-suggestions")) return json(page(5));
        if (url.includes("/api/knowledge/research-feedback")) return json(JSON.stringify([{ id: 1, title: "a" }, { id: 2, title: "b" }]));
        if (url.includes("/api/knowledge/notes")) return json(page(0));
        if (url.includes("/api/alerts/events")) return json(page(3));
        return json(page(0));
      })
    );

    renderApp();

    // 按类型拆成数字，数量为 0 的笔记不出现
    expect(await screen.findByRole("button", { name: "推荐词待审 5" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "报告待处理 2" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "预警未读 3" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /笔记待归档/ })).not.toBeInTheDocument();
    expect(screen.queryByText("重要信息、风险事件和研究记录集中在这里。")).not.toBeInTheDocument();

    // 点数字直接进待办里对应的页签
    fireEvent.click(screen.getByRole("button", { name: "预警未读 3" }));
    expect(await screen.findByRole("tab", { name: "预警" })).toHaveAttribute("aria-selected", "true");
  });

  it("keeps the welcome description when there are no unhandled tasks", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/dashboard";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        const body = url.includes("/api/knowledge/research-feedback")
          ? "[]"
          : url.includes("/api/console/workbench-today")
            ? JSON.stringify({ market_indices: { items: [] } })
            : JSON.stringify({ items: [], total: 0, limit: 1, offset: 0, has_more: false });
        return new Response(body, { status: 200, headers: { "Content-Type": "application/json" } });
      })
    );

    renderApp();

    expect(await screen.findByText("重要信息、风险事件和研究记录集中在这里。")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /待审|待处理|待归档|未读/ })).not.toBeInTheDocument();
  });

  it("shows the web-aligned portfolio performance on the today dashboard", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/dashboard";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/console/workbench-today")) {
          return new Response(JSON.stringify({
            market_indices: { items: [] },
            portfolio_today: {
              portfolio_count: 2,
              position_count: 6,
              total_value: 123456,
              position_market_value: 100000,
              cash_amount: 23456,
              day_pnl: 789,
              day_pct: 1.23,
              latest_quote_time: "2026-07-20T07:00:00Z"
            }
          }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return new Response(JSON.stringify({ items: [], total: 0, limit: 30, offset: 0, has_more: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      })
    );

    renderApp();

    expect(await screen.findByText("投研工作台")).toBeInTheDocument();
    // 今日各卡片自己管加载态，不再整屏等最慢的那个查询，所以这里要等卡片出现
    expect(await screen.findByText("今日组合")).toBeInTheDocument();
    expect(screen.queryByText("组合表现")).not.toBeInTheDocument();
    expect(screen.queryByText("重要资讯")).not.toBeInTheDocument();
    expect(screen.queryByText("未读预警")).not.toBeInTheDocument();
    expect(screen.queryByText("最近笔记")).not.toBeInTheDocument();
    expect(screen.getByText("+1.23%")).toBeInTheDocument();
    expect(screen.queryByText("+123.00%")).not.toBeInTheDocument();
  });

  it("shows missing portfolio daily performance without a gain or loss tone", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/dashboard";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/console/workbench-today")) {
          return new Response(JSON.stringify({
            market_indices: { items: [] },
            portfolio_today: {
              portfolio_count: 1,
              position_count: 1,
              total_value: 1000,
              position_market_value: 900,
              cash_amount: 100,
              day_pnl: null,
              day_pct: null,
              latest_quote_time: null
            }
          }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return new Response(JSON.stringify({ items: [], total: 0, limit: 30, offset: 0, has_more: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      })
    );

    renderApp();

    expect(await screen.findByText("今日组合")).toBeInTheDocument();
    const pnlRow = screen.getByText("今日盈亏", { selector: "span" });
    const pctRow = screen.getByText("今日涨跌幅", { selector: "span" });
    expect(pnlRow).toHaveTextContent("今日盈亏 --");
    expect(pctRow).toHaveTextContent("今日涨跌幅 --");
    expect(pnlRow.querySelector("b")).not.toHaveClass("positive");
    expect(pnlRow.querySelector("b")).not.toHaveClass("negative");
    expect(pctRow.querySelector("b")).not.toHaveClass("positive");
    expect(pctRow.querySelector("b")).not.toHaveClass("negative");
  });

  it("places the compact target portfolio card directly below today's performance", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/dashboard";
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/portfolios/overview")) {
        return new Response(JSON.stringify({
          portfolio_options: [{ id: 7, name: "成长组合", base_currency: "CNY" }],
          summary: {
            total_value: 200000,
            position_market_value: 180000,
            cash_amount: 20000,
            month_pnl: 3400,
            year_pnl: 12000,
            day_pnl: 1234,
            day_pct: 0.68
          },
          pie_items: [
            { label: "宁德时代", market_value: 72000, weight: 40, current_price: 286.5, day_pct: 1.2, quote_time: "2026-07-29T10:30:00" },
            { label: "贵州茅台", market_value: 54000, weight: 30, current_price: 1420, day_pct: -0.8, quote_time: "2026-07-29T10:30:00" },
            { label: "缺失行情", market_value: 18000, weight: null, day_pct: null }
          ]
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/api/console/workbench-today")) {
        return new Response(JSON.stringify({ market_indices: { items: [] } }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (url.includes("/api/stock-analysis/pool")) {
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ items: [], total: 0, limit: 4, offset: 0, has_more: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }));

    renderApp();
    const portfolioTab = await screen.findByRole("tab", { name: "组合" });
    fireEvent.click(portfolioTab);
    await waitFor(() => expect(portfolioTab).toHaveAttribute("aria-selected", "true"));

    const selector = await screen.findByRole("heading", { name: "组合选择" });
    const today = screen.getByRole("heading", { name: "今日表现" });
    const treemap = screen.getByRole("heading", { name: "持仓一览" });
    const recentAdvice = screen.getByRole("heading", { name: "最近建议" });
    const recentTrades = screen.getByRole("heading", { name: "最近调仓" });
    const tradeEntry = screen.getByRole("button", { name: "记调仓" });
    const totalValue = screen.getByText("总市值");

    expect(screen.getByText("月度盈亏")).toBeInTheDocument();
    expect(screen.queryByText("年度盈亏")).not.toBeInTheDocument();
    expect(totalValue.compareDocumentPosition(today) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(today.compareDocumentPosition(treemap) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(treemap.compareDocumentPosition(selector) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(selector.compareDocumentPosition(recentAdvice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(recentAdvice.compareDocumentPosition(recentTrades) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tradeEntry).toHaveClass("floating-button");
    expect(screen.queryByRole("heading", { name: "标的市值占比" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("刷新标的组合")).not.toBeInTheDocument();
    // 标的组合卡片已去掉，仓位占比和涨跌都交给持仓一览
    expect(screen.queryByRole("heading", { name: "标的组合" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("持仓一览")).toHaveTextContent("宁德时代:40:1.2、贵州茅台:30:-0.8、缺失行情:--:--");

    fireEvent.click(screen.getByRole("button", { name: "成长组合" }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes("/api/portfolios/overview?portfolio_id=7"))).toBe(true));
    expect(vi.mocked(fetch).mock.calls.filter(([input]) => String(input).includes("/api/portfolios/overview"))).toHaveLength(2);

    const siblingRequestCount = vi.mocked(fetch).mock.calls.filter(([input]) => (
      /\/api\/(?:console\/workbench-today|market-radar\/rankings|track-discovery\/dashboard|stock-analysis\/dashboard)/.test(String(input))
    )).length;
    const pullRegion = await screen.findByLabelText("组合页下拉刷新");
    fireEvent.touchStart(pullRegion, {
      touches: [{ identifier: 1, clientX: 120, clientY: 100, target: pullRegion }]
    });
    fireEvent.touchMove(pullRegion, {
      touches: [{ identifier: 1, clientX: 122, clientY: 230, target: pullRegion }]
    });
    fireEvent.touchEnd(pullRegion, {
      touches: [],
      changedTouches: [{ identifier: 1, clientX: 122, clientY: 230, target: pullRegion }]
    });

    await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([input]) => String(input).includes("/api/portfolios/overview?portfolio_id=7"))).toHaveLength(2));
    expect(vi.mocked(fetch).mock.calls.filter(([input]) => String(input).includes("/api/portfolios/overview"))).toHaveLength(3);
    expect(vi.mocked(fetch).mock.calls.filter(([input]) => (
      /\/api\/(?:console\/workbench-today|market-radar\/rankings|track-discovery\/dashboard|stock-analysis\/dashboard)/.test(String(input))
    ))).toHaveLength(siblingRequestCount);
  });

  it("records a trade from the portfolio tab with an allocation preview", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/dashboard";
    const setNavigationState = vi.fn();
    window.LiuliNative = { setNavigationState };
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/portfolios/7/trades")) {
        return json({ change: null, position_quantity_before: 1000, position_quantity_after: 1500, cash_synced: true });
      }
      if (url.includes("/api/portfolios/overview")) {
        return json({ portfolio_options: [{ id: 7, name: "成长组合", base_currency: "CNY" }], summary: { total_value: 100000, cash_amount: 60000 }, pie_items: [] });
      }
      if (url.includes("/api/portfolios/7/dashboard")) {
        return json({
          portfolio: { id: 7, name: "成长组合" },
          summary: { market_value: 40000, cash_amount: 60000 },
          positions: [
            { id: 1, portfolio_id: 7, group_id: 3, stock_id: 11, stock_name: "宁德时代", stock_code: "300750", quantity: 1000, current_price: 10, market_value: 10000 },
            { id: 2, portfolio_id: 7, group_id: null, stock_id: 12, stock_name: "贵州茅台", stock_code: "600519", quantity: 100, current_price: 300, market_value: 30000 }
          ]
        });
      }
      if (url.includes("/api/portfolios/adjust-advice/candidates")) return json([
        { id: 101, researcher_code: "portfolio_001", researcher_name: "组合微操大师", target_trade_date: "2026-11-12", action: "add", quantity: 100, linked_change: null },
        { id: 102, researcher_code: "portfolio_002", researcher_name: "组合趋势进攻师", target_trade_date: "2026-11-12", action: "add", quantity: 200, linked_change: null }
      ]);
      if (url.includes("/api/portfolios/7/groups")) return json([{ id: 3, name: "卫星仓", target_weight: 0.2 }]);
      if (url.includes("position-changes")) {
        return json([{ id: 5, portfolio_id: 7, portfolio_name: "成长组合", stock_id: 12, stock_name: "贵州茅台", quantity_before: 200, quantity_after: 100, quantity_delta: -100, change_date: "2026-10-08", reason_type: "personal" }]);
      }
      if (url.includes("/api/stock-analysis/pool")) return json([]);
      return json({ items: [], total: 0, limit: 4, offset: 0, has_more: false, market_indices: { items: [] } });
    }));

    renderApp();
    const portfolioTab = await screen.findByRole("tab", { name: "组合" });
    fireEvent.click(portfolioTab);
    expect(await screen.findByRole("heading", { name: "最近调仓" })).toBeInTheDocument();
    expect(await screen.findByText("−100 股")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "成长组合" }));
    fireEvent.click(await screen.findByRole("button", { name: "记调仓" }));

    expect(await screen.findByRole("heading", { name: "记一笔调仓" })).toBeInTheDocument();
    await waitFor(() => expect(setNavigationState).toHaveBeenLastCalledWith("dashboard", false, true));
    // 当前持仓按仓位占比降序展示：贵州茅台（30,000）排在宁德时代（10,000）前面
    const maotai = await screen.findByRole("button", { name: /贵州茅台/ });
    const catl = screen.getByRole("button", { name: /宁德时代/ });
    expect(maotai.compareDocumentPosition(catl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(catl);
    expect(screen.getByText("持有 1,000 股")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "AI 建议" }));
    expect(await screen.findByRole("button", { name: /组合趋势进攻师/ })).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "建议研究员筛选" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /组合微操大师/ }));
    expect(screen.getByRole("button", { name: /组合微操大师/ })).toHaveClass("is-active");
    fireEvent.click(screen.getByRole("button", { name: /组合趋势进攻师/ }));
    expect(screen.getByRole("button", { name: /组合微操大师/ })).not.toHaveClass("is-active");
    expect(screen.getByRole("button", { name: /组合趋势进攻师/ })).toHaveClass("is-active");
    fireEvent.click(screen.getByRole("button", { name: /组合趋势进攻师/ }));
    expect(screen.getByRole("button", { name: /组合趋势进攻师/ })).not.toHaveClass("is-active");
    fireEvent.click(screen.getByRole("button", { name: "个人判断" }));
    fireEvent.change(screen.getByPlaceholderText("输入股数"), { target: { value: "500" } });
    expect(screen.getByText("持有 1,000 → 1,500 股")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /同步现金/ })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));

    expect(await screen.findByRole("heading", { name: "确认调仓" })).toBeInTheDocument();
    expect(screen.getByText(/1,000 → 1,500（\+500）/)).toBeInTheDocument();
    expect(screen.getByText(/10\.0% → 15\.0%/)).toBeInTheDocument();
    expect(screen.getByText("分组：卫星仓 目标 20.0%")).toBeInTheDocument();
    expect(screen.getByText(/60\.0% → 55\.0%/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "确认记录" }));

    await waitFor(() => expect(window.location.hash).toBe("#/dashboard"));
    const tradeCall = vi.mocked(fetch).mock.calls.find(([input]) => String(input).includes("/api/portfolios/7/trades"));
    expect(JSON.parse(String(tradeCall?.[1]?.body))).toMatchObject({
      stock_id: 11,
      side: "buy",
      quantity: 500,
      price: null,
      reason_type: "personal",
      advice_item_id: null,
      sync_cash: true,
      client_request_id: expect.stringMatching(/\S{8,}/)
    });
    expect(window.localStorage.getItem("liuli.mobile.trade.lastPortfolioId")).toBe("7");
  });

  it("shows a dedicated treemap empty state when the portfolio has no target data", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/dashboard";
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/portfolios/overview")) {
        return new Response(JSON.stringify({
          portfolio_options: [],
          summary: { total_value: 0, position_market_value: 0, cash_amount: 0, month_pnl: 0, year_pnl: 0, day_pnl: 0, day_pct: null },
          pie_items: []
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/api/console/workbench-today")) {
        return new Response(JSON.stringify({ market_indices: { items: [] } }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (url.includes("/api/stock-analysis/pool")) {
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ items: [], total: 0, limit: 4, offset: 0, has_more: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }));

    renderApp();
    const portfolioTab = await screen.findByRole("tab", { name: "组合" });
    fireEvent.click(portfolioTab);
    await waitFor(() => expect(portfolioTab).toHaveAttribute("aria-selected", "true"));

    expect(await screen.findByRole("heading", { name: "持仓一览" })).toBeInTheDocument();
    expect(screen.getByText("暂无持仓数据")).toBeInTheDocument();
    expect(screen.queryByLabelText("持仓一览")).not.toBeInTheDocument();
  });

  it.each([
    ["归档笔记", "确认归档笔记", "确认归档", "POST", "/api/knowledge/notes/7/archive"],
    ["删除笔记", "确认删除笔记", "确认删除", "DELETE", "/api/knowledge/notes/7"]
  ])("runs the %s action after in-page confirmation", async (actionLabel, dialogTitle, confirmLabel, method, endpoint) => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/notes/7";
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => new Response(
        String(input).includes("note-groups")
          ? "[]"
          : JSON.stringify({ id: 7, content: "需要处理的笔记", status: "active", group_id: null }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      ));
    vi.stubGlobal("fetch", fetchMock);

    renderApp();

    fireEvent.click(await screen.findByRole("button", { name: actionLabel }));
    expect(screen.getByRole("dialog", { name: dialogTitle })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: confirmLabel }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(endpoint),
      expect.objectContaining({ method })
    ));
  });

  it("编辑笔记没有改动时保存置灰，有改动时返回先确认放弃", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/notes/7";
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => new Response(
      String(input).includes("note-groups") ? "[]" : JSON.stringify({ id: 7, content: "原始内容", status: "active", group_id: null }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    )));

    renderApp();

    const save = await screen.findByRole("button", { name: "保存修改" });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByDisplayValue("原始内容"), { target: { value: "改过的内容" } });
    expect(save).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "返回" }));
    expect(screen.getByRole("dialog", { name: "放弃未保存的修改？" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByDisplayValue("改过的内容")).toBeInTheDocument();
  });

  it("从分组页签点进笔记再返回，仍停在原分组", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/notes";
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    const note = { id: 7, content: "复盘分组里的笔记", status: "active", group_id: 3, group: { id: 3, name: "投资复盘" }, tags: [] };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("note-groups")) return json([{ id: 3, name: "投资复盘", status: "active", sort_order: 0 }]);
      if (url.includes("/api/tags") || url.includes("/api/market-radar/tags")) return json([]);
      if (url.includes("/notes/7")) return json(note);
      if (url.includes("/api/knowledge/notes")) return json({ items: [note], total: 1, limit: 30, offset: 0, has_more: false });
      return json({ items: [], total: 0, limit: 30, offset: 0, has_more: false });
    }));

    renderApp(createMobileQueryClient());
    const groupTab = await screen.findByRole("tab", { name: "投资复盘" });
    fireEvent.click(groupTab);
    await waitFor(() => expect(groupTab).toHaveAttribute("aria-selected", "true"));
    // 全部和投资复盘两页都挂着同一条，点当前可见页里的那条
    const cards = await screen.findAllByText("复盘分组里的笔记", { selector: "p" });
    fireEvent.click(cards.find((card) => !card.closest("[aria-hidden='true']")) ?? cards[0]);
    fireEvent.click(await screen.findByRole("button", { name: "返回" }));

    await waitFor(() => expect(window.location.hash).toBe("#/notes"));
    expect(await screen.findByRole("tab", { name: "投资复盘" })).toHaveAttribute("aria-selected", "true");
  });

  it("从待办笔记进去归档后，回到待办的笔记页签", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/tasks";
    let archived = false;
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    const note = { id: 7, content: "外部写进来的笔记", status: "active", group_id: null, note_type: "mcp" };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("note-groups") || url.includes("/api/tags") || url.includes("/api/market-radar/tags")) return json([]);
      if (url.includes("/notes/7/archive")) { archived = true; return json({ ...note, status: "archived" }); }
      if (url.includes("/notes/7")) return json(note);
      if (url.includes("/api/knowledge/notes") && (init?.method ?? "GET") === "GET") {
        return json({ items: archived ? [] : [note], total: archived ? 0 : 1, limit: 30, offset: 0, has_more: false });
      }
      return json({ items: [], total: 0, limit: 30, offset: 0, has_more: false });
    }));

    renderApp(createMobileQueryClient());
    fireEvent.click(await screen.findByRole("tab", { name: "笔记" }));
    fireEvent.click(await screen.findByText("外部写进来的笔记"));
    fireEvent.click(await screen.findByRole("button", { name: "归档笔记" }));
    fireEvent.click(screen.getByRole("button", { name: "确认归档" }));

    await waitFor(() => expect(window.location.hash).toBe("#/tasks"));
    expect(await screen.findByRole("tab", { name: "笔记" })).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(screen.queryByText("外部写进来的笔记")).not.toBeInTheDocument());
  });

  it("从笔记列表进去归档后，回到列表不再显示这条笔记", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/notes";
    let archived = false;
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    const note = { id: 7, content: "需要处理的笔记", status: "active", group_id: null };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("note-groups") || url.includes("/api/tags")) return json([]);
      if (url.includes("/notes/7/archive")) { archived = true; return json({ ...note, status: "archived" }); }
      if (url.includes("/notes/7")) return json(note);
      if (url.includes("/api/knowledge/notes") && (init?.method ?? "GET") === "GET") {
        return json({ items: archived ? [] : [note], total: archived ? 0 : 1, limit: 30, offset: 0, has_more: false });
      }
      return json({ items: [], total: 0, limit: 30, offset: 0, has_more: false });
    }));

    // 用线上同一份 QueryClient 配置：refetchOnMount 为 false 时列表回来不会自己补拉，这正是要测的
    renderApp(createMobileQueryClient());

    fireEvent.click(await screen.findByText("需要处理的笔记"));
    fireEvent.click(await screen.findByRole("button", { name: "归档笔记" }));
    fireEvent.click(screen.getByRole("button", { name: "确认归档" }));
    await waitFor(() => expect(window.location.hash).toBe("#/notes"));
    await waitFor(() => expect(screen.queryByText("需要处理的笔记")).not.toBeInTheDocument());
  });

  it("赛道库单按钮循环五种排序，保留筛选和返回状态，点条目进详情", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/dashboard";
    vi.stubGlobal("IntersectionObserver", DashboardObserverFake);
    const cycle = (direction: string) => ({ direction, judgment: "周期判断", confidence: "medium", research_date: "2026-11-08", snapshot_id: 1 });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      // 赛道详情必须走 /detail：不带的那个路由只返回扁平 TrackRead，
      // 少了 summary/stocks/materials，详情页会在渲染时抛异常整页白屏
      // 结尾允许带查询串：移动端会加 include_heat_trends=false 跳过 90 天热度序列
      if (/\/api\/track-discovery\/tracks\/7\/detail(\?|$)/.test(url)) {
        return new Response(JSON.stringify({
          track: { id: 7, name: "AI算力", status: "active", industry_phase: "expansion", market_phase: "accelerate" },
          summary: { tag_count: 1, material_count: 0, pending_material_count: 2, high_importance_material_count: 0, bound_stock_count: 1, latest_heat_score: 89, heat_change: 8 },
          latest_snapshot: {
            id: 1, track_id: 7, research_date: "2026-07-05", researcher_code: "track_analyst_001",
            headline_cycle: "long", core_judgment: "算力需求从训练转向推理", key_contradiction: "先进封装产能是唯一瓶颈",
            market_heat_score: 8.5, growth_speed_score: 9, concentration_score: 8,
            cycle_resilience_score: 6.5, current_market_size_score: 7.5, future_market_size_score: 9,
            overall_score: 8.08, track_grade: "S", heat_tier: "T1"
          },
          trend_snapshots: [],
          materials: [{
            id: 1, track_id: 7, direction: "support", material_title: "先进封装扩产落地",
            material_summary: "产能紧张带来议价权", material_source_name: "SEMI",
            material_url: "https://example.com/packaging", material_time: "2026-07-04T10:00:00"
          }],
          stocks: [], tags: []
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      // 综合分与资金热度、周期方向背离，验证每种排序使用自己的维度。
      if (url.includes("/api/track-discovery/tracks?")) {
        return new Response(JSON.stringify([
          { id: 9, name: "固态电池", status: "active", current_view: "尚在验证", track_grade: "C", heat_tier: "T0", overall_score: 5.4,
            cycle_views: { short: cycle("positive"), mid: cycle("neutral"), long: cycle("positive") } },
          { id: 7, name: "AI算力", status: "active", current_view: "算力需求从训练转向推理", track_grade: "S", heat_tier: "T1", overall_score: 8.08,
            industry_phase: "expansion", market_phase: "recede", cycle_views: { short: cycle("negative"), mid: cycle("positive"), long: cycle("neutral") } },
          { id: 11, name: "待研究赛道", status: "candidate" }
        ]), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/api/stock-analysis/pool")) {
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/api/console/workbench-today")) {
        return new Response(JSON.stringify({ market_indices: { items: [] } }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ items: [], total: 0, limit: 10, offset: 0, has_more: false }), {
        status: 200, headers: { "Content-Type": "application/json" }
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp();
    const trackTab = await screen.findByRole("tab", { name: "赛道" });
    fireEvent.click(trackTab);
    await waitFor(() => expect(trackTab).toHaveAttribute("aria-selected", "true"));

    // 默认直接落在赛道库
    expect(await screen.findByText("AI算力")).toBeInTheDocument();
    // 归档等同软删除，移动端不做回收站，分档里不该出现
    expect(screen.queryByRole("button", { name: /归档/ })).not.toBeInTheDocument();
    expect(screen.getByText("固态电池")).toBeInTheDocument();
    const card = screen.getByText("AI算力").closest(".track-list-row")!;
    expect(card.querySelector(".track-list-row__meta")).toHaveTextContent("扩张·退潮8.1分短·偏弱中·偏强长·中性");
    expect(card).not.toHaveTextContent("热度");
    expect(screen.getByText("待研究赛道").closest(".track-list-row")).toHaveTextContent("—·——分短·—中·—长·—");
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/api/track-discovery/dashboard"))).toBe(false);
    // 两个角标：评级在左、热度档位在右，列表接口直接带下来，不用等详情
    expect(screen.getByText("S")).toBeInTheDocument();
    expect(screen.getByText("T1")).toBeInTheDocument();
    // 评级高的排在前面，哪怕接口给的顺序是反的
    const trackOrder = () => screen.getAllByRole("button").map((item) => item.textContent || "");
    const rankOf = (name: string) => trackOrder().findIndex((text) => text.includes(name));
    expect(rankOf("AI算力")).toBeLessThan(rankOf("固态电池"));

    for (const [label, first, second] of [
      ["热度", "固态电池", "AI算力"],
      ["短期", "固态电池", "AI算力"],
      ["中期", "AI算力", "固态电池"],
      ["长期", "固态电池", "AI算力"],
      ["评分", "AI算力", "固态电池"]
    ]) {
      expect(screen.getAllByRole("button", { name: /^赛道排序：/ })).toHaveLength(1);
      fireEvent.click(screen.getByRole("button", { name: /^赛道排序：/ }));
      expect(screen.getByRole("button", { name: `赛道排序：${label}` })).toBeInTheDocument();
      expect(rankOf(first)).toBeLessThan(rankOf(second));
    }
    fireEvent.click(screen.getByRole("button", { name: "赛道排序：评分" }));
    fireEvent.click(screen.getByRole("button", { name: "赛道排序：热度" }));
    fireEvent.click(screen.getByRole("button", { name: /候选/ }));
    expect(screen.queryByText("AI算力")).not.toBeInTheDocument();
    expect(screen.getByText("待研究赛道")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^全部/ }));
    expect(screen.queryByRole("group", { name: "赛道视图" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "赛道材料" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "赛道排序：短期" })).toBeInTheDocument();

    fireEvent.click(screen.getByText("AI算力"));
    await waitFor(() => expect(window.location.hash).toBe("#/tracks/7"));
    expect(await screen.findByRole("heading", { name: "AI算力" })).toBeInTheDocument();
    expect(screen.getByText("算力需求从训练转向推理")).toBeInTheDocument();
    expect(screen.getByText("先进封装产能是唯一瓶颈")).toBeInTheDocument();
    // 热度那格是"资讯热度"，不是六维里研究员打的资金热度；窗口和环比都要露出来，
    // 否则一个孤零零的 89 读不出高低。
    expect(screen.getByText("7日")).toBeInTheDocument();
    expect(screen.getByText(/资讯热度/)).toBeInTheDocument();
    expect(screen.getByText("+8")).toHaveClass("heat-change--up");

    // 材料卡与看板信息流、标的详情同构：标题、方向标、摘要、来源时间，整卡点进材料详情
    fireEvent.click(screen.getByRole("button", { name: "材料" }));
    const materialCard = (await screen.findByText("先进封装扩产落地")).closest(".material-card");
    expect(materialCard).not.toBeNull();
    // 方向标沿用两端共用的口径：support 和 positive 都显示利好
    expect(materialCard?.querySelector(".material-direction")).toHaveTextContent("利好");
    expect(materialCard).toHaveTextContent("产能紧张带来议价权");
    // 列表态不再挂原文外链，原文收到材料详情页
    expect(materialCard?.querySelector("a")).toBeNull();
    fireEvent.click(screen.getByText("先进封装扩产落地"));
    await waitFor(() => expect(window.location.hash).toBe("#/materials/track/1"));
    window.location.hash = "#/tracks/7";
    // 必须打到 /detail：不带的那个路由只返回扁平 TrackRead，页面会缺字段。
    // 光断言渲染结果抓不到这个错——兜底之后地址写错也只是显示 0，所以直接断言请求地址。
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/api/track-discovery/tracks/7/detail"),
      expect.anything()
    );
    window.location.hash = "#/dashboard";
    expect(await screen.findByRole("button", { name: "赛道排序：短期" })).toBeInTheDocument();
    expect(rankOf("固态电池")).toBeLessThan(rankOf("AI算力"));
  });

  it("材料详情展示全文和原文入口，实体名可点回赛道", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/materials/track/1";
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/track-discovery/materials/1")) {
        return new Response(JSON.stringify({
          id: 1, track_id: 7, track_name: "AI算力", material_type: "source_item", material_id: 88,
          direction: "support", importance_level: "high", status: "confirmed", note: "等下季度产能数据验证",
          material_title: "先进封装扩产落地", material_source_name: "SEMI",
          material_url: "https://example.com/packaging", material_time: "2026-07-04T10:00:00",
          material_content: "台积电宣布先进封装产能翻倍，2027 年前分三期落地。"
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ items: [], total: 0, limit: 10, offset: 0, has_more: false }), {
        status: 200, headers: { "Content-Type": "application/json" }
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp();

    expect(await screen.findByRole("heading", { name: "先进封装扩产落地" })).toBeInTheDocument();
    // 卡片上只有两行摘要，全文只在这一页
    expect(screen.getByText(/台积电宣布先进封装产能翻倍/)).toBeInTheDocument();
    expect(screen.getByText("利好")).toHaveClass("material-direction--positive");
    expect(screen.getByText("已确认")).toBeInTheDocument();
    expect(screen.getByText("等下季度产能数据验证")).toBeInTheDocument();
    // 原文外链从列表收到这里，是这一页唯一的外链
    expect(screen.getByRole("link", { name: /查看原文/ })).toHaveAttribute("href", "https://example.com/packaging");
    // 实体名是回到赛道的入口：信息流里的材料卡不再单独挂实体链接
    fireEvent.click(screen.getByRole("button", { name: /AI算力/ }));
    await waitFor(() => expect(window.location.hash).toBe("#/tracks/7"));
  });

  it("赛道详情拿到缺字段的响应也不白屏，返回按钮始终在", async () => {
    // 回归：曾经把详情接口写成不带 /detail 的那个，返回的扁平 TrackRead 没有
    // stocks/summary，渲染时抛异常把整个外壳连同返回按钮一起带走，用户退不出去。
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/tracks/7";
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/track-discovery/tracks/7")) {
        // 故意只给扁平字段，模拟接口形状对不上
        return new Response(JSON.stringify({ id: 7, name: "AI算力", status: "active" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(JSON.stringify({ items: [], total: 0, limit: 10, offset: 0, has_more: false }), {
        status: 200, headers: { "Content-Type": "application/json" }
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp();

    expect(await screen.findByRole("heading", { name: "AI算力" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "返回" })).toBeInTheDocument();
    // 计数降级成 0 而不是抛异常
    expect(screen.getAllByText("0").length).toBeGreaterThan(0);
  });

  it("点今日组合卡片直达组合页签", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/dashboard";
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/console/workbench-today")) {
        return new Response(JSON.stringify({
          market_indices: { items: [] },
          portfolio_today: { portfolio_count: 1, position_count: 2, total_value: 50000, position_market_value: 40000, cash_amount: 10000, day_pnl: 500, day_pct: 1.0, latest_quote_time: null }
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/api/portfolios/overview")) {
        return new Response(JSON.stringify({ portfolio_options: [], summary: { total_value: 50000 }, pie_items: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/api/stock-analysis/pool")) {
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ items: [], total: 0, limit: 30, offset: 0, has_more: false }), { status: 200, headers: { "Content-Type": "application/json" } });
    }));

    renderApp();

    const todayPortfolioCard = await screen.findByRole("button", { name: /今日组合/ });
    expect(todayPortfolioCard).toHaveTextContent("+1.00%");
    fireEvent.click(todayPortfolioCard);
    await waitFor(() => expect(screen.getByRole("tab", { name: "组合" })).toHaveAttribute("aria-selected", "true"));
  });

  it("笔记弹层支持点遮罩和系统返回关闭，并在打开期间接管返回", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/notes";
    const setNavigationState = vi.fn();
    window.LiuliNative = { setNavigationState };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.includes("note-groups") || url.includes("market-radar/tags")
        ? []
        : { items: [], total: 0, limit: 30, offset: 0, has_more: false };
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    }));

    renderApp();

    const addButton = await screen.findByRole("button", { name: "写笔记" });
    await waitFor(() => expect(setNavigationState).toHaveBeenLastCalledWith("notes", true, false));

    fireEvent.click(addButton);
    expect(screen.getByText("现在的想法是…")).toBeInTheDocument();
    await waitFor(() => expect(setNavigationState).toHaveBeenLastCalledWith("notes", true, true));

    act(() => { window.dispatchEvent(new CustomEvent("liuli:back")); });
    await waitFor(() => expect(screen.queryByText("现在的想法是…")).not.toBeInTheDocument());
    await waitFor(() => expect(setNavigationState).toHaveBeenLastCalledWith("notes", true, false));

    fireEvent.click(addButton);
    const backdrop = screen.getByText("现在的想法是…").closest(".sheet-backdrop") as HTMLElement;
    fireEvent.click(backdrop);
    expect(screen.queryByText("现在的想法是…")).not.toBeInTheDocument();
  });

  it("从我的进入报告中心保持底栏高亮在我的", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/me";
    const setNavigationState = vi.fn();
    window.LiuliNative = { setNavigationState };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.includes("/api/auth/me")
        ? { id: 1, username: "admin", display_name: null }
        : { items: [], total: 0, limit: 50, offset: 0, has_more: false };
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    }));

    renderApp();

    fireEvent.click(await screen.findByRole("button", { name: "报告中心" }));
    expect(await screen.findByRole("heading", { name: "报告中心" })).toBeInTheDocument();
    await waitFor(() => expect(setNavigationState).toHaveBeenLastCalledWith("me", true, true));
  });

  it("标的池按 limit=100 整页铺开全部卡片，不再出现下一页翻页格", async () => {
    window.localStorage.setItem(tokenStorageKey, "token");
    window.location.hash = "#/dashboard";
    const poolItems = Array.from({ length: 30 }, (_, index) => ({
      id: index + 1,
      stock_id: 100 + index,
      stock_name: `测试标的${index + 1}`,
      stock_code: String(600001 + index),
      status: "focused"
    }));
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/stock-analysis/pool")) {
        return new Response(JSON.stringify(poolItems), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/api/track-discovery/tracks")) {
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/api/console/workbench-today")) {
        return new Response(JSON.stringify({ market_indices: { items: [] } }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ items: [], total: 0, limit: 4, offset: 0, has_more: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp();
    const stockTab = await screen.findByRole("tab", { name: "标的" });
    fireEvent.click(stockTab);
    await waitFor(() => expect(stockTab).toHaveAttribute("aria-selected", "true"));

    expect(await screen.findByText("测试标的1")).toBeInTheDocument();
    expect(screen.getByText("测试标的30")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /下一页|回到首页/ })).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/api/stock-analysis/pool?limit=100"))).toBe(true);
  });
});
