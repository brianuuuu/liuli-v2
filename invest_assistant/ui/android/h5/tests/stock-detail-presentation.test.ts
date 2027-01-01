import { describe, expect, it } from "vitest";
import { parentPathForDetail, sectionForPath } from "../src/app/navigation";
import {
  disclosureParseStatusLabel,
  disclosureReportPeriod,
  disclosureSourceLabel,
  disclosureTypeLabel,
  filterDisclosures,
  isPeriodicDisclosure
} from "../../../shared/disclosurePresentation";
import { buildResearchTrendOption, trendKeyPointIndices } from "../src/components/StockDetailCharts";
import {
  DEFAULT_STOCK_DETAIL_SECTION,
  STOCK_DETAIL_SECTIONS,
  actionableMaterials,
  assumptionResultTone,
  formatValuationGap,
  OVERVIEW_TREND_POINTS,
  overviewChangeTone,
  overviewTrends,
  parseValuationAssumptions,
  priorityRankLabel,
  ratingScoreRows,
  scoreTrendRows,
  suggestedGroupLabel,
  trackNames,
  trendDimensions,
  trendHistoryRows,
  trendLevelTone,
  trendNarratives,
  valuationGapTone,
  valuationHistoryRows,
  valuationModelLabel
} from "../src/pages/stockDetailPresentation";
import type {
  StockDetail,
  StockDetailMaterial,
  StockScoreSnapshot,
  StockTrendSnapshot,
  StockValuationSnapshot
} from "../src/types/api";

const score = {
  id: 1,
  report_time: "2026-08-31",
  business_moat_score: 8.5,
  management_score: 7.5,
  governance_score: 8,
  strategy_score: 8,
  certainty_score: 8.2,
  growth_score: 6.5,
  total_score: 7.8
} as StockScoreSnapshot;

describe("标的详情路由", () => {
  it("详情页归属看板并回退到看板", () => {
    expect(sectionForPath("/stocks/42")).toBe("dashboard");
    expect(parentPathForDetail("/stocks/42")).toBe("/dashboard");
    expect(parentPathForDetail("/stocks")).toBeNull();
  });
});

describe("标的详情分区", () => {
  it("默认进入概览，评级、估值、趋势、笔记、材料、公告各自独立成页", () => {
    expect(DEFAULT_STOCK_DETAIL_SECTION).toBe("overview");
    expect(STOCK_DETAIL_SECTIONS.map((item) => item.label)).toEqual(["概览", "评级", "估值", "趋势", "笔记", "材料", "公告"]);
    expect(STOCK_DETAIL_SECTIONS.map((item) => item.value)).toEqual([
      "overview",
      "rating",
      "valuation",
      "trend",
      "notes",
      "materials",
      "disclosures"
    ]);
  });
});

describe("公告展示与筛选口径", () => {
  it("中文映射公告类型、来源与解析状态，并仅对定期报告展示报告期", () => {
    expect(disclosureTypeLabel("annual_report")).toBe("年报");
    expect(disclosureTypeLabel("interim_report")).toBe("半年报");
    expect(disclosureTypeLabel("quarterly_report")).toBe("季报");
    expect(disclosureTypeLabel("announcement")).toBe("公告");
    expect(isPeriodicDisclosure("annual_report")).toBe(true);
    expect(isPeriodicDisclosure("announcement")).toBe(false);
    expect(disclosureReportPeriod("annual_report", "2025A")).toBe("2025A");
    expect(disclosureReportPeriod("annual_report", "603986")).toBeNull();
    expect(disclosureReportPeriod("announcement", "2025A")).toBeNull();
    expect(disclosureSourceLabel("cninfo")).toBe("巨潮");
    expect(disclosureParseStatusLabel("parsed")).toBe("已解析");
  });

  it("按全部与仅看财报筛选公告列表", () => {
    const rows = [
      { id: 1, disclosure_type: "annual_report" },
      { id: 2, disclosure_type: "announcement" },
      { id: 3, disclosure_type: "quarterly_report" }
    ];
    expect(filterDisclosures(rows, "all").map((item) => item.id)).toEqual([1, 2, 3]);
    expect(filterDisclosures(rows, "periodic").map((item) => item.id)).toEqual([1, 3]);
  });
});

const trend = {
  id: 9,
  research_date: "2026-09-11",
  market_data_date: "2026-09-10",
  trend_level: "T2",
  researcher_code: "trend_001",
  main_track: "消费电子",
  track_short: "中",
  track_mid: "中",
  track_long: "强",
  company_position: "核心受益",
  market_recognition: "品牌出海有辨识度，AI 家庭生态叙事发酵；尚未证明成为全市场主线核心",
  capital_recognition: "9月3日放量启动后缩量回踩，成交量约20日均量的七成",
  stock_stage: "修复",
  mainline_cycle: "发酵",
  suggested_group: "candidate",
  priority_rank: null,
  core_logic: "突破后回踩修复，等待量价确认。",
  primary_risk: "放量跌破平台上沿则修复逻辑弱化。"
} as StockTrendSnapshot;

describe("趋势展示口径", () => {
  it("T0 与 T1 视为强势，其余不着色", () => {
    expect(trendLevelTone("T0")).toBe("positive");
    expect(trendLevelTone("T1")).toBe("positive");
    expect(trendLevelTone("T2")).toBe("");
    expect(trendLevelTone("T5")).toBe("");
    expect(trendLevelTone(null)).toBe("");
  });

  it("分组建议与全池排名按中文呈现，未排名不显示为 0", () => {
    expect(suggestedGroupLabel("focused")).toBe("重点");
    expect(suggestedGroupLabel("candidate")).toBe("候选");
    expect(suggestedGroupLabel(null)).toBe("-");
    expect(priorityRankLabel(null)).toBe("未做全池排名");
    expect(priorityRankLabel(3)).toBe("全池第 3 位");
  });

  it("六维合并赛道三个期限，认可度整句不截断", () => {
    const rows = trendDimensions(trend);
    expect(rows.map((item) => item.label)).toEqual(["赛道趋势", "公司地位", "市场认可", "资金认可", "日线位置", "主线周期"]);
    expect(rows[0].value).toBe("中 / 中 / 强");
    expect(rows[2].value).toBe(trend.market_recognition);
    expect(trendDimensions({} as StockTrendSnapshot).map((item) => item.value)).toEqual(["-", "-", "-", "-", "-", "-"]);
  });

  it("长文本只列出有内容的字段，主要风险单独着色", () => {
    const rows = trendNarratives(trend);
    expect(rows.map((item) => item.label)).toEqual(["核心逻辑", "主要风险"]);
    expect(rows[1].risk).toBe(true);
    expect(trendNarratives({ ...trend, core_logic: "  ", primary_risk: null } as StockTrendSnapshot)).toEqual([]);
  });

  it("历史趋势与历史估值都按时间倒序，最新在最前", () => {
    const trends = trendHistoryRows([
      { ...trend, id: 1, research_date: "2026-07-05" },
      { ...trend, id: 2, research_date: "2026-09-11" }
    ]);
    expect(trends.map((item) => item.id)).toEqual([2, 1]);
    const valuations = valuationHistoryRows([
      { id: 1, analysis_date: "2026-04-25" },
      { id: 2, analysis_date: "2026-09-10" }
    ] as StockValuationSnapshot[]);
    expect(valuations.map((item) => item.id)).toEqual([2, 1]);
  });
});

describe("展示口径", () => {
  it("六维评分保持顺序，没有可比评分时只提供本期分数", () => {
    const { rows, comparisonDate } = ratingScoreRows(score, []);
    expect(comparisonDate).toBeNull();
    expect(rows.map(({ label, value, delta }) => [label, value, delta])).toEqual([
      ["壁垒", 8.5, null],
      ["管理", 7.5, null],
      ["治理", 8, null],
      ["战略", 8, null],
      ["确定性", 8.2, null],
      ["成长", 6.5, null]
    ]);
  });

  it("旧评分使用同研究员的上一研究日最新版本", () => {
    const current = { ...score, id: 10, researcher_code: "analyst_001" };
    const previous = { ...current, id: 3, report_time: "2026-08-15", business_moat_score: 8 };
    const { rows, comparisonDate } = ratingScoreRows(current, [
      { ...previous, id: 2, business_moat_score: 7 },
      { ...current, id: 8, business_moat_score: 9 },
      { ...previous, id: 9, report_time: "2026-08-29", researcher_code: "analyst_002" },
      previous
    ]);
    expect(comparisonDate).toBe("2026-08-15");
    expect(rows[0]).toMatchObject({ value: 8.5, previous: 8, delta: 0.5 });
    expect(rows[1]).toMatchObject({ delta: 0 });
  });

  it("估值空间沿用涨红跌绿，并给出模型中文名", () => {
    expect(formatValuationGap(0.1234)).toBe("+12.34%");
    expect(formatValuationGap(-0.05)).toBe("-5.00%");
    expect(formatValuationGap(null)).toBe("-");
    expect(valuationGapTone(0.1)).toBe("positive");
    expect(valuationGapTone(-0.1)).toBe("negative");
    expect(valuationGapTone(0)).toBe("");
    expect(valuationModelLabel("fcf")).toBe("FCF 模型");
    expect(valuationModelLabel(null)).toBe("-");
  });

  it("材料默认隐藏已忽略和噪音", () => {
    const rows = [
      { id: 1, status: "confirmed", impact_direction: "negative" },
      { id: 2, status: "ignored", impact_direction: "neutral" },
      { id: 3, status: "confirmed", impact_direction: "noise" },
      { id: 4, status: "pending", impact_direction: "neutral" }
    ] as StockDetailMaterial[];
    expect(actionableMaterials(rows).map((item) => item.id)).toEqual([1, 4]);
  });

  it("评分趋势按时间正序并只保留最近若干期", () => {
    const rows = ["2026-01-31", "2026-08-31", "2026-03-31"].map((report_time, index) => ({
      ...score,
      id: index + 1,
      report_time
    }));
    expect(scoreTrendRows(rows, 2).map((item) => item.report_time)).toEqual(["2026-03-31", "2026-08-31"]);
  });

  it("赛道名过滤空值", () => {
    const detail = { tracks: [{ id: 1, track: { name: "医疗器械" } }, { id: 2, track: null }] } as StockDetail;
    expect(trackNames(detail)).toEqual(["医疗器械"]);
  });
});

describe("估值假设解析", () => {
  it("解析出本次假设和上一期验证", () => {
    const parsed = parseValuationAssumptions(JSON.stringify({
      previous_period: "2025-Q4",
      last_assumptions_vs_actual: [{ metric: "收入同比增速", assumed: "25%", actual: "18%", result: "不如预期" }],
      current_assumptions: [{ metric: "收入同比增速", assumed: "18%" }]
    }));

    // previous_period 是被验证的那一期，不是本次的报告期
    expect(parsed?.previous_period).toBe("2025-Q4");
    expect(parsed?.current_assumptions?.[0]).toEqual({ metric: "收入同比增速", assumed: "18%" });
    expect(parsed?.last_assumptions_vs_actual?.[0].result).toBe("不如预期");
  });

  it("没填、坏结构、空内容一律当没填，卡片不渲染", () => {
    expect(parseValuationAssumptions(null)).toBeNull();
    expect(parseValuationAssumptions("")).toBeNull();
    expect(parseValuationAssumptions("不是 JSON")).toBeNull();
    expect(parseValuationAssumptions(JSON.stringify(["数组不是对象"]))).toBeNull();
    // 两个列表都空时没有可展示的内容，不给老标的留空卡
    expect(parseValuationAssumptions(JSON.stringify({ previous_period: "2025-Q4", last_assumptions_vs_actual: [], current_assumptions: [] }))).toBeNull();
  });

  it("丢掉没有 metric 的条目", () => {
    const parsed = parseValuationAssumptions(JSON.stringify({
      current_assumptions: [{ metric: "净利率", assumed: "12%" }, { assumed: "没有指标名" }]
    }));

    expect(parsed?.current_assumptions).toHaveLength(1);
  });

  it("判定配色沿用涨红跌绿，未知判定归中性", () => {
    expect(assumptionResultTone("超预期")).toBe("positive");
    expect(assumptionResultTone("不如预期")).toBe("negative");
    expect(assumptionResultTone("符合预期")).toBe("neutral");
    expect(assumptionResultTone("略好于预期")).toBe("neutral");
    expect(assumptionResultTone(null)).toBeNull();
  });
});

describe("概览：最近变化曲线", () => {
  const baseDetail = {
    stock: { id: 1 },
    score_history: [],
    valuation_history: [],
    trend_history: [],
    materials: [],
    disclosures: [],
    tracks: [],
    notes: []
  } as unknown as StockDetail;

  it("三条曲线按时间正序，标题行比较最新两期：评级看总分，T 级变小算变好，估值比合理市值", () => {
    const detail = {
      ...baseDetail,
      score_history: [
        { ...score, id: 2, report_time: "2026-08-31", total_score: 7.8, investment_level: "A" },
        { ...score, id: 1, report_time: "2026-05-01", total_score: 7.2, investment_level: "B" }
      ],
      trend_history: [
        { ...trend, id: 1, research_date: "2026-09-11", trend_level: "T2" },
        { ...trend, id: 2, research_date: "2026-08-01", trend_level: "T3" }
      ],
      valuation_history: [
        { id: 1, analysis_date: "2026-06-01", expected_market_value_3y: 1500 },
        { id: 2, analysis_date: "2026-09-01", expected_market_value_3y: 1200 }
      ]
    } as unknown as StockDetail;
    expect(overviewTrends(detail)).toEqual([
      {
        key: "trend", label: "趋势变化", from: "T3", to: "T2", direction: "up", date: "2026-09-11", section: "trend",
        points: [
          { date: "2026-08-01", value: 3, label: "T3" },
          { date: "2026-09-11", value: 2, label: "T2" }
        ]
      },
      {
        key: "score", label: "综合评分", from: "B 7.2", to: "A 7.8", direction: "up", date: "2026-08-31", section: "rating",
        points: [
          { date: "2026-05-01", value: 7.2, label: "B 7.2" },
          { date: "2026-08-31", value: 7.8, label: "A 7.8" }
        ]
      },
      {
        key: "valuation", label: "合理市值", from: "1,500", to: "1,200", direction: "down", date: "2026-09-01", section: "valuation",
        points: [
          { date: "2026-06-01", value: 1500, label: "1,500" },
          { date: "2026-09-01", value: 1200, label: "1,200" }
        ]
      }
    ]);
    expect(overviewChangeTone("up")).toBe("positive");
    expect(overviewChangeTone("down")).toBe("negative");
    expect(overviewChangeTone("first")).toBe("");
  });

  it("只有一期标为首次；缺字段、认不出的 T 级和没填合理市值的估值都略过", () => {
    const detail = {
      ...baseDetail,
      score_history: [score],
      trend_history: [{ ...trend, trend_level: "待定" }],
      valuation_history: [{ id: 1, analysis_date: "2026-06-01", expected_market_value_3y: null }]
    } as unknown as StockDetail;
    expect(overviewTrends(detail)).toEqual([
      {
        key: "score", label: "综合评分", from: null, to: "- 7.8", direction: "first", date: "2026-08-31", section: "rating",
        points: [{ date: "2026-08-31", value: 7.8, label: "- 7.8" }]
      }
    ]);
    expect(overviewTrends({ ...baseDetail, trend_history: undefined, valuation_history: undefined } as unknown as StockDetail)).toEqual([]);
  });

  it("每条曲线只留最近若干期", () => {
    const history = Array.from({ length: OVERVIEW_TREND_POINTS + 3 }, (_, index) => ({
      ...score,
      id: index,
      report_time: `2025-${String(index % 12 + 1).padStart(2, "0")}-${String(index + 1).padStart(2, "0")}`,
      total_score: 6 + index / 10
    }));
    const [scoreTrend] = overviewTrends({ ...baseDetail, score_history: history } as unknown as StockDetail);
    expect(scoreTrend.points).toHaveLength(OVERVIEW_TREND_POINTS);
  });
});

describe("概览图表配置", () => {
  it("评分与合理市值在记录不超过 4 期时渲染低频圆角细柱，隐藏左纵轴并按方向着色", () => {
    const scoreOpt = buildResearchTrendOption({
      kind: "score",
      direction: "down",
      mode: "light",
      points: [
        { date: "2026-08-30", value: 7.6, label: "B 7.6" },
        { date: "2026-10-29", value: 7.19, label: "B 7.19" }
      ]
    });
    expect(scoreOpt.yAxis.show).toBe(false);
    expect(scoreOpt.series[0].type).toBe("bar");
    // 同评级不重复标字母，直接展示具体分值；最新柱按方向着色
    expect(scoreOpt.series[0].data.map((item) => item.label.formatter)).toEqual(["7.6", "7.19"]);
    expect(scoreOpt.series[0].data[1].itemStyle.color).toBe("#16a34a");

    const gradeShiftOpt = buildResearchTrendOption({
      kind: "score",
      direction: "up",
      mode: "light",
      points: [
        { date: "2026-06-15", value: 7.4, label: "B 7.4" },
        { date: "2026-08-30", value: 7.8, label: "B 7.8" },
        { date: "2026-11-18", value: 8.35, label: "A 8.35" }
      ]
    });
    expect(gradeShiftOpt.series[0].data.map((item) => item.label.formatter)).toEqual(["B 7.4", "7.8", "A 8.35"]);
    expect(gradeShiftOpt.series[0].data[2].itemStyle.color).toBe("#dc2626");
  });

  it("评分与合理市值超过 4 期时自动切换为轻量曲线，并仅在首尾和极值处标值", () => {
    const opt = buildResearchTrendOption({
      kind: "valuation",
      direction: "up",
      mode: "light",
      points: [
        { date: "2026-01-10", value: 180, label: "180" },
        { date: "2026-03-10", value: 190, label: "190" },
        { date: "2026-05-10", value: 240, label: "240" },
        { date: "2026-07-10", value: 215, label: "215" },
        { date: "2026-09-10", value: 230, label: "230" }
      ]
    });
    expect(opt.yAxis.show).toBe(false);
    expect(opt.series[0].type).toBe("line");
    expect(opt.series[0].data.map((item) => item.label.show)).toEqual([true, false, true, false, true]);
  });

  it("趋势阶梯线只保留首点、变档拐点与末点，末期掉档时标签左移避开竖线", () => {
    const points = [
      { date: "2026-09-12", value: 4, label: "T4" },
      { date: "2026-09-20", value: 3, label: "T3" },
      { date: "2026-10-03", value: 3, label: "T3" },
      { date: "2026-11-13", value: 3, label: "T3" },
      { date: "2026-12-12", value: 4, label: "T4" }
    ];
    expect(trendKeyPointIndices(points)).toEqual([0, 1, 4]);
    const opt = buildResearchTrendOption({ kind: "trend", direction: "down", mode: "light", points });
    expect(opt.yAxis.show).toBe(false);
    expect("inverse" in opt.yAxis && opt.yAxis.inverse).toBe(true);
    const series = opt.series[0];
    expect(series.type).toBe("line");
    if (series.type !== "line" || !("step" in series)) throw new Error("expected trend step series");
    expect(series.step).toBe("end");
    expect(series.data.map((item) => item.symbolSize)).toEqual([6, 6, 0, 0, 8]);
    expect(series.data[4].label.position).toBe("left");
  });
});
