import { FilterOutlined, RedoOutlined, SettingOutlined, VerticalRightOutlined } from "@ant-design/icons";
import { Button, Checkbox, Dropdown, Popover, Select, Tag } from "antd";
import { marketDirectionLabels, tradeDirectionLabels } from "./positionChangeLabels";
import { changeColumnNames } from "./PositionChangeReview";
import { statusLabels, type ReviewFilter, type SourceFilterKey } from "./tradeReviewModel";

const sources = { ai_advice: "AI 建议", personal: "个人判断", other: "其他" };

function FilterSelect({ name, labels, value, onChange }: {
  name: string; labels: Record<string, string>; value?: string; onChange: (key?: string) => void;
}) {
  const options = Object.entries(labels).map(([key, label]) => ({ key, label, value: key }));
  const title = `全部${name}`;
  if (!value) return <Select size="small" aria-label={name} popupMatchSelectWidth={false}
    options={[{ label: title, value: "" }, ...options]} value="" onChange={(key) => onChange(key || undefined)} />;
  return (
    <Tag closable onClose={(e) => { e.preventDefault(); onChange(); }} className="review-filter-tag">
      <Dropdown trigger={["click"]} menu={{ items: options, selectedKeys: [value], onClick: ({ key }) => onChange(key) }}>
        <button type="button">{name} · {labels[value]}</button>
      </Dropdown>
    </Tag>
  );
}

export function ReviewFilters({ filter, onFilter, total, count, visible, onColumns, researcher, detailsOpen, onShow, onStats, incomplete }: {
  filter: ReviewFilter;
  onFilter: (filter: ReviewFilter) => void;
  count: number;
  total: number;
  visible: string[];
  onColumns: (columns: string[]) => void;
  researcher: boolean;
  detailsOpen: boolean;
  onShow: () => void;
  onStats: () => void;
  incomplete: boolean;
}) {
  const { view, source, direction, status, subset } = filter;
  const statuses = view === "risks" ? ["pending", "hit", "miss"] : ["pending", "correct", "wrong", "neutral"];
  if (view === "market") statuses.push("excluded");
  const subsetLabel = subset === "adopted" ? "已采纳" : incomplete && view === "signals" ? "近期触价已评估" : "计入统计";
  const unit = view === "changes" ? "笔" : view === "market" ? "次" : "条";
  return (
    <div className="review-filters">
      <FilterOutlined />
      {view === "changes" && !researcher && <FilterSelect name="来源" labels={sources} value={source}
        onChange={(source) => onFilter({ ...filter, source: source as SourceFilterKey | undefined })} />}
      {view !== "risks" && <FilterSelect name="方向" labels={view === "market" ? marketDirectionLabels : tradeDirectionLabels}
        value={direction} onChange={(direction) => onFilter({ ...filter, direction, subset: direction === "hold" ? undefined : subset })} />}
      <FilterSelect name="状态" labels={Object.fromEntries(statuses.map((key) => [key, statusLabels[key]]))} value={status}
        onChange={(status) => onFilter({ ...filter, status, subset: subset === "counted" && (status === "pending" || status === "excluded") ? undefined : subset })} />
      {subset && <Tag className="review-filter-tag" closable onClose={(e) => { e.preventDefault(); onFilter({ ...filter, subset: undefined }); }}>{subsetLabel}</Tag>}
      {(source || direction || status || subset) && <Button size="small" type="link" icon={<RedoOutlined />} onClick={() => onFilter({ view })}>重置</Button>}
      <div className="review-filter-actions">
        <span>{count === total ? `共 ${total} ${unit}` : <>已筛选 <b>{count}</b> / {total} {unit}</>}</span>
        {view === "changes" ? (
          <Popover trigger="click" placement="bottomRight" title="调仓明细列" content={
            <Checkbox.Group value={visible} className="review-column-settings" onChange={onColumns}
              options={Object.entries(changeColumnNames).map(([value, label]) => ({ value, label, disabled: ["stock", "status"].includes(value) }))} />
          }>
            <Button type="text" size="small" icon={<SettingOutlined />}>列设置</Button>
          </Popover>
        ) : <Button type="text" size="small" onClick={onStats}>分类汇总</Button>}
        {!detailsOpen && <Button type="link" size="small" icon={<VerticalRightOutlined />} onClick={onShow} disabled={!count}>展开详情</Button>}
      </div>
    </div>
  );
}
