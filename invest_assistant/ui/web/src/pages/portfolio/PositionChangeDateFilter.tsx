import { DatePicker, Segmented } from "antd";
import { buildPositionChangeReviewRange, type PositionChangeReviewRange } from "./positionChangeReviewRange";

const periods = [
  { label: "近一周", value: "week" },
  { label: "近一月", value: "month" },
  { label: "近三月", value: "quarter" }
] as const;

export function PositionChangeDateFilter({ value, onChange }: {
  value: PositionChangeReviewRange;
  onChange: (range: PositionChangeReviewRange) => void;
}) {
  const presets = periods.map((period) => ({ ...period, range: buildPositionChangeReviewRange(period.value) }));
  const active = presets.find(({ range }) => range.every((date, i) => date.isSame(value[i], "day")));
  return (
    <>
      <Segmented className="review-periods" value={active?.value ?? ""} options={[...periods]}
        onChange={(key) => {
          const preset = presets.find((period) => period.value === key);
          if (preset) onChange(preset.range);
        }} />
      <DatePicker.RangePicker
        className="position-change-date-filter"
        aria-label="复盘日期范围"
        value={value}
        format="YYYY-MM-DD"
        allowClear={false}
        placeholder={["开始日期", "结束日期"]}
        presets={periods.map(({ label, value: period }) => ({ label, value: () => buildPositionChangeReviewRange(period) }))}
        onChange={(range) => {
          if (range?.[0] && range[1]) onChange([range[0], range[1]]);
        }}
      />
    </>
  );
}
