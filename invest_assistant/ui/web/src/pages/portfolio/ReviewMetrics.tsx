import { CheckCircleFilled, ClockCircleOutlined, FundOutlined, ThunderboltOutlined } from "@ant-design/icons";
import { Progress } from "antd";
import type { AdjustAdviceReviews, PositionChangeReviewRow } from "../../types/api";
import { HintTitle } from "./HintTitle";
import { SampleCount } from "./SampleCount";
import type { ReviewFilter } from "./tradeReviewModel";

type Score = { correct: number; samples: number };

function score(rows: Score[]): Score {
  return rows.reduce((sum, row) => ({ correct: sum.correct + row.correct, samples: sum.samples + row.samples }), { correct: 0, samples: 0 });
}

type Metric = Score & {
  label: string;
  filter: ReviewFilter;
  note?: string;
  pending?: boolean;
};

export function ReviewMetrics({ changes, advice, filter, onFilter, researcher }: {
  changes: PositionChangeReviewRow[];
  advice: AdjustAdviceReviews;
  filter: ReviewFilter;
  onFilter: (filter: ReviewFilter) => void;
  researcher: boolean;
}) {
  const { summary, signal_stats, risk_stats, market_review } = advice;
  const actual: Metric[] = [
    { label: "AI 建议", filter: { view: "changes", source: "ai_advice" }, ...score(changes.filter((x) => x.reason_type === "ai_advice")) },
    { label: "个人判断", filter: { view: "changes", source: "personal" }, ...score(changes.filter((x) => x.reason_type === "personal")) }
  ];
  const metrics: Metric[] = [
    { label: "增持胜率", filter: { view: "signals", direction: "add", subset: "counted" }, ...score(signal_stats.by_signal.filter((x) => x.action === "add")) },
    { label: "减持胜率", filter: { view: "signals", direction: "reduce", subset: "counted" }, ...score(signal_stats.by_signal.filter((x) => x.action === "reduce")) },
    { label: "明确采纳率", filter: { view: "signals", subset: "adopted" }, correct: summary.executed_count, samples: summary.tracked_count, note: "已采纳" },
    { label: "警示命中率", filter: { view: "risks", subset: "counted" }, ...score(risk_stats.map((x) => ({ correct: x.hits, samples: x.samples }))), note: "命中" },
    { label: "仓位方向胜率", filter: { view: "market", subset: "counted" }, ...score(market_review.stats) },
    { label: "待评估", filter: { view: "signals", status: "pending" }, correct: summary.pending_count, samples: summary.advice_count, pending: true }
  ];

  function card(metric: Metric) {
    const { label, samples, correct, filter: target, note, pending } = metric;
    const isTrade = target.view === "changes";
    const selected = filter.view === target.view && (isTrade
      ? (researcher ? target.source === "ai_advice" : filter.source === target.source)
      : target.subset === filter.subset && target.direction === filter.direction && target.status === filter.status);
    const percent = samples ? 100 * correct / samples : 0;
    return (
      <button key={label} type="button" className={pending ? "review-kpi is-pending" : "review-kpi"}
        aria-pressed={selected} disabled={isTrade && researcher && target.source === "personal"}
        onClick={() => {
          if (selected && isTrade && researcher) return;
          if (isTrade && filter.view === "changes") {
            onFilter({ ...filter, source: selected || researcher ? undefined : target.source });
          } else {
            onFilter(selected || (isTrade && researcher) ? { view: target.view } : target);
          }
        }}>
        <span className="review-kpi-info">
          <span className="review-kpi-label">{label}{selected ? <CheckCircleFilled /> : pending ? <ClockCircleOutlined /> : null}</span>
          <span className="review-kpi-value">
            {pending ? <>{correct}<small>条</small></> : samples ? <>{percent.toFixed(1)}<small>%</small></> : "NA"}
          </span>
          <span className="review-kpi-note">
            {pending ? `共 ${samples} 条建议` : samples ? <>
              {note ? `${note} ${correct}` : `${correct} 胜`} / <SampleCount value={samples} />
              {!note && (isTrade ? " 笔" : target.view === "market" ? " 次" : " 条")}
            </> : "暂无样本"}
          </span>
          {!isTrade && <span className="review-meter"><i style={{ width: `${percent}%` }} /></span>}
        </span>
        {isTrade && <Progress aria-hidden type="circle" percent={percent} showInfo={false} size={54} strokeWidth={11}
          strokeColor={target.source === "personal" ? "#139c98" : "var(--ll-accent)"} railColor="var(--ll-border-soft)" />}
      </button>
    );
  }

  return (
    <div className="review-kpi-strip">
      <section className="review-kpi-group review-actual">
        <header><FundOutlined />实际调仓 <small>20 日胜率</small>
          <HintTitle title={null} hint="按成交来源区分，20 日方向正确笔数除以已评估笔数。点击来源筛选实际调仓。" />
        </header>
        <div className="review-kpi-row">{actual.map(card)}</div>
      </section>
      <section className="review-kpi-group review-ai">
        <header><ThunderboltOutlined />AI 建议表现
          <HintTitle title={null} hint="增减持胜率只统计已触价且已评估的建议。点击各指标查看对应明细，顶部统计保留全页范围。" />
        </header>
        <div className="review-kpi-row">{metrics.map(card)}</div>
      </section>
    </div>
  );
}
