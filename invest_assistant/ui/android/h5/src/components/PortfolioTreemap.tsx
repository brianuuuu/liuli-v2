import * as echarts from "echarts/core";
import { TreemapChart } from "echarts/charts";
import { CanvasRenderer } from "echarts/renderers";
import { useEffect, useRef, useState } from "react";
import { buildPortfolioTreemapOption, type PortfolioTreemapItem, type TreemapRect } from "./portfolioTreemapOption";

echarts.use([TreemapChart, CanvasRenderer]);

type TreemapNodeLayout = {
  x?: number;
  y?: number;
  width: number;
  height: number;
  borderWidth?: number;
  isInView?: boolean;
  invisible?: boolean;
};
type TreemapNode = {
  getId(): string;
  getLayout(): TreemapNodeLayout | undefined;
  children?: TreemapNode[];
  viewChildren?: TreemapNode[];
};
type TreemapSeriesModel = {
  layoutInfo?: { x?: number; y?: number };
  getViewRoot(): TreemapNode | undefined;
};
type ChartWithModel = { getModel(): { getSeriesByIndex(index: number): TreemapSeriesModel | undefined } };

type TileBox = TreemapRect & { left: number; top: number };
type TileHit = TileBox & { id: string; item: PortfolioTreemapItem };

/**
 * 读出每个块排好后的坐标与内容尺寸（已扣描边）。ECharts 没有公开接口给 treemap 块的位置，
 * 只能从 series 的视图根节点取；既用于按实际尺寸排字，也用于叠加原生点击热区。
 */
function tileBoxes(chart: echarts.ECharts) {
  const boxes = new Map<string, TileBox>();
  const series = (chart as unknown as ChartWithModel).getModel?.().getSeriesByIndex(0);
  const root = series?.getViewRoot?.();
  if (!root) return boxes;
  const rootLayout = root.getLayout?.();
  const originX = (series?.layoutInfo?.x ?? 0) + (rootLayout?.x ?? 0);
  const originY = (series?.layoutInfo?.y ?? 0) + (rootLayout?.y ?? 0);
  for (const node of root.viewChildren ?? root.children ?? []) {
    const layout = node.getLayout();
    if (!layout || layout.isInView === false || layout.invisible) continue;
    const border = layout.borderWidth ?? 0;
    const width = Math.max(layout.width - border * 2, 0);
    const height = Math.max(layout.height - border * 2, 0);
    if (width <= 0 || height <= 0) continue;
    boxes.set(node.getId(), {
      left: originX + (layout.x ?? 0) + border,
      top: originY + (layout.y ?? 0) + border,
      width,
      height
    });
  }
  return boxes;
}

export function PortfolioTreemap({
  items,
  onSelect
}: {
  items: PortfolioTreemapItem[];
  onSelect?: (item: PortfolioTreemapItem) => void;
}) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const [hits, setHits] = useState<TileHit[]>([]);

  useEffect(() => {
    if (!canvasRef.current) return;
    const chart = echarts.init(canvasRef.current);
    const theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    // 先排版拿到每个块的真实尺寸，再按尺寸重排块上文字并同步点击热区；尺寸变化时重算
    const render = () => {
      chart.setOption(buildPortfolioTreemapOption(items, theme));
      const boxes = tileBoxes(chart);
      if (boxes.size) chart.setOption(buildPortfolioTreemapOption(items, theme, boxes));
      const nextHits: TileHit[] = [];
      for (const [id, box] of boxes) {
        const item = items[Number(id)];
        if (item?.stockId) nextHits.push({ id, ...box, item });
      }
      setHits(nextHits);
    };
    render();
    const observer = new ResizeObserver(() => {
      chart.resize();
      render();
    });
    observer.observe(canvasRef.current);
    return () => {
      observer.disconnect();
      chart.dispose();
    };
  }, [items]);

  return (
    <div className="portfolio-treemap" aria-label="持仓热力图">
      <div className="portfolio-treemap__canvas" ref={canvasRef} aria-hidden="true" />
      {onSelect ? hits.map((hit) => (
        <button
          key={hit.id}
          type="button"
          className="portfolio-treemap__hit"
          style={{ left: hit.left, top: hit.top, width: hit.width, height: hit.height }}
          aria-label={`查看${hit.item.name}详情`}
          onClick={() => onSelect(hit.item)}
        />
      )) : null}
    </div>
  );
}
