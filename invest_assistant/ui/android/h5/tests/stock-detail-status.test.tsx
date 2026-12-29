import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StockDetailPage } from "../src/pages/StockDetailPage";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

function makeDetail(status = "focused", includePool = true) {
  return {
    stock: { id: 42, stock_code: "002352", stock_name: "顺丰控股", status: "active" },
    pool: includePool
      ? { id: 9, stock_id: 42, status, source: "manual", reason: "核心物流", track_ids: [3, 8] }
      : null,
    summary: { track_count: 1, material_count: 0, note_count: 0 },
    latest_score: null,
    score_history: [],
    latest_valuation: null,
    valuation_history: [],
    latest_trend: null,
    trend_history: [],
    materials: [],
    disclosures: [],
    tracks: [{ id: 100, status: "active", track: { id: 3, name: "可持续高股息" } }],
    tags: [],
    notes: []
  };
}

function renderStockDetail() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/stocks/42"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Routes>
          <Route path="/stocks/:id" element={<StockDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe("StockDetailPage status picker", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens aligned pill options excluding the active status and updates pool status preserving fields", async () => {
    let currentStatus = "focused";
    const putBodies: unknown[] = [];

    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/stock-analysis/stocks/42/detail")) {
        return json(makeDetail(currentStatus));
      }
      if (url.includes("/api/stock-analysis/pool/9") && init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        putBodies.push(body);
        currentStatus = body.status;
        return json({ id: 9, ...body });
      }
      return json([]);
    }));

    renderStockDetail();

    const trigger = await screen.findByRole("button", { name: "标的分组：重点跟踪" });
    expect(trigger).toHaveTextContent("重点跟踪");
    expect(trigger.querySelector("svg")).toBeNull();

    fireEvent.click(trigger);

    const menu = screen.getByRole("menu", { name: "修改标的分组" });
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((el) => el.textContent)).toEqual(["候选", "观察"]);
    expect(within(menu).queryByText("重点跟踪")).not.toBeInTheDocument();
    expect(within(menu).queryByText("归档")).not.toBeInTheDocument();

    // 再次点击原胶囊直接收起，不发请求
    fireEvent.click(trigger);
    expect(screen.queryByRole("menu", { name: "修改标的分组" })).not.toBeInTheDocument();
    expect(putBodies).toHaveLength(0);

    // 重新展开并切换到「观察」
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("menuitem", { name: "观察" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "标的分组：观察" })).toBeInTheDocument());
    expect(putBodies).toEqual([{
      stock_id: 42,
      status: "watching",
      source: "manual",
      reason: "核心物流",
      track_ids: [3, 8]
    }]);

    // 切换后再展开，此时下方对齐显示「重点跟踪」「候选」
    fireEvent.click(screen.getByRole("button", { name: "标的分组：观察" }));
    expect(within(screen.getByRole("menu", { name: "修改标的分组" })).getAllByRole("menuitem").map((el) => el.textContent)).toEqual(["重点跟踪", "候选"]);
  });

  it("closes the dropdown on outside pointerdown and native back without leaving the page", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(makeDetail("focused"))));

    renderStockDetail();

    const trigger = await screen.findByRole("button", { name: "标的分组：重点跟踪" });
    fireEvent.click(trigger);
    expect(screen.getByRole("menu", { name: "修改标的分组" })).toBeInTheDocument();

    fireEvent.pointerDown(screen.getByRole("heading", { name: "顺丰控股" }));
    expect(screen.queryByRole("menu", { name: "修改标的分组" })).not.toBeInTheDocument();

    fireEvent.click(trigger);
    expect(screen.getByRole("menu", { name: "修改标的分组" })).toBeInTheDocument();

    window.dispatchEvent(new CustomEvent("liuli:back"));
    await waitFor(() => expect(screen.queryByRole("menu", { name: "修改标的分组" })).not.toBeInTheDocument());
  });

  it("resets vertical scroll position to top when entering stock detail from a scrolled page", async () => {
    document.documentElement.scrollTop = 260;
    document.body.scrollTop = 260;
    vi.stubGlobal("fetch", vi.fn(async () => json(makeDetail("focused"))));

    renderStockDetail();

    await screen.findByRole("heading", { name: "顺丰控股" });
    expect(document.documentElement.scrollTop).toBe(0);
    expect(document.body.scrollTop).toBe(0);
  });
});
