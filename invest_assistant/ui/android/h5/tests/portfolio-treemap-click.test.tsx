import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PortfolioTreemap } from "../src/components/PortfolioTreemap";

const mockLayoutNodes = [
  {
    getId: () => "0",
    getLayout: () => ({ x: 1, y: 1, width: 120, height: 140, borderWidth: 2, isInView: true, invisible: false })
  },
  {
    getId: () => "1",
    getLayout: () => ({ x: 123, y: 1, width: 100, height: 140, borderWidth: 2, isInView: true, invisible: false })
  },
  {
    getId: () => "2",
    getLayout: () => ({ x: 1, y: 143, width: 80, height: 40, borderWidth: 2, isInView: true, invisible: false })
  }
];

vi.mock("echarts/core", () => ({
  use: vi.fn(),
  init: vi.fn(() => ({
    setOption: vi.fn(),
    resize: vi.fn(),
    dispose: vi.fn(),
    getModel: () => ({
      getSeriesByIndex: () => ({
        layoutInfo: { x: 0, y: 0 },
        getViewRoot: () => ({
          getLayout: () => ({ x: 0, y: 0 }),
          viewChildren: mockLayoutNodes
        })
      })
    })
  }))
}));

vi.mock("echarts/charts", () => ({ TreemapChart: {} }));
vi.mock("echarts/renderers", () => ({ CanvasRenderer: {} }));

describe("PortfolioTreemap tile interaction", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      disconnect() {}
    });
  });

  it("overlays native buttons on clickable tiles without blocking scroll or swipe gestures", () => {
    const onSelect = vi.fn();
    const { container } = render(
      <PortfolioTreemap
        items={[
          { stockId: 101, name: "顺丰控股", marketValue: 149, weight: 14.9, dayPct: -0.38 },
          { stockId: 202, name: "招商银行", marketValue: 147, weight: 14.7, dayPct: 1.2 },
          { stockId: null, name: "未关联标的", marketValue: 40, weight: 4.0, dayPct: 0 }
        ]}
        onSelect={onSelect}
      />
    );

    const root = screen.getByLabelText("持仓热力图");
    expect(root).not.toHaveAttribute("data-swipe-ignore");
    expect(container.querySelector("[data-swipe-ignore]")).toBeNull();

    const sfButton = screen.getByRole("button", { name: "查看顺丰控股详情" });
    const cmbButton = screen.getByRole("button", { name: "查看招商银行详情" });
    expect(screen.queryByRole("button", { name: "查看未关联标的详情" })).not.toBeInTheDocument();

    expect(sfButton).toHaveStyle({ left: "3px", top: "3px", width: "116px", height: "136px" });
    expect(cmbButton).toHaveStyle({ left: "125px", top: "3px", width: "96px", height: "136px" });

    fireEvent.click(cmbButton);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ stockId: 202, name: "招商银行" }));
  });
});
