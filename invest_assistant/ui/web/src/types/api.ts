import type { KnowledgeNote } from "../api/knowledge";
import type { ScoreContinuityFields } from "../../../shared/scoreContinuity";

export type TokenResponse = {
  access_token: string;
  token_type: string;
};

export type UserMe = {
  id: number;
  username: string;
  display_name?: string | null;
  email?: string | null;
  status: string;
};

export type ChangePasswordPayload = {
  old_password: string;
  new_password: string;
};

export type ChangePasswordResponse = {
  success: boolean;
};

export type Id = number;

export type Page<T> = {
  items: T[];
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
};

export type JobConfig = {
  id: number;
  job_name: string;
  module_name: string;
  display_name?: string;
  description?: string | null;
  config_json: Record<string, unknown>;
  ext_json: Record<string, unknown>;
  params_schema?: Record<string, unknown> | null;
  last_run_at?: string | null;
  last_status?: string | null;
  next_run_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type JobRunRequest = {
  id: number;
  job_name: string;
  params_json?: string | null;
  status: string;
  requested_by?: number | null;
  requested_at: string;
  started_at?: string | null;
  finished_at?: string | null;
  error_message?: string | null;
};

export type JobRunLog = {
  id: number;
  job_name: string;
  module_name: string;
  trigger_type: string;
  status: string;
  params_json?: string | null;
  result_json?: string | null;
  started_at: string;
  finished_at: string;
  duration_ms: number;
  fetched_count: number;
  processed_count: number;
  inserted_count: number;
  updated_count: number;
  error_message?: string | null;
};

export type Report = {
  id: number;
  title: string;
  report_type: string;
  source_module: string;
  target_type?: string | null;
  target_id?: number | null;
  summary?: string | null;
  file_format?: string | null;
  file_path?: string | null;
  generated_by?: string | null;
  status?: string | null;
  publish_time?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type Disclosure = {
  id: number;
  title: string;
  stock_id?: number | null;
  stock_code?: string | null;
  stock_name?: string | null;
  source?: string | null;
  disclosure_type: string;
  publish_date?: string | null;
  publish_time?: string | null;
  report_period?: string | null;
  source_url?: string | null;
  file_path?: string | null;
  parsed_text_path?: string | null;
  parsed_markdown_path?: string | null;
  parse_status?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type Stock = {
  id: number;
  symbol?: string | null;
  stock_code?: string | null;
  name?: string | null;
  stock_name?: string | null;
  name_pinyin?: string | null;
  name_abbr?: string | null;
  market?: string | null;
  exchange?: string | null;
  industry?: string | null;
  status?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type DataSourceStatus = {
  key: string;
  name: string;
  module: string;
  provider: string;
  record_count: number;
  status?: string | null;
  last_sync_at?: string | null;
};

export type SystemConfig = {
  id: number;
  config_key: string;
  config_value: string;
  config_type: string;
  module_name?: string | null;
  description?: string | null;
  enabled: boolean;
  created_at?: string | null;
  updated_at?: string | null;
};

export type TagKind = "stock" | "track" | "hotword";
export type TagOwner = { kind: TagKind; id: number; name: string };

export type MarketTag = {
  id: number;
  name: string;
  types: TagKind[];
  owners?: TagOwner[];
  source?: string | null;
  status: string;
  created_at?: string | null;
  updated_at?: string | null;
};

export type SourceItem = {
  id: number;
  source_type: string;
  source_name: string;
  title: string;
  content: string;
  source_url?: string | null;
  publish_time?: string | null;
  related_type?: string | null;
  related_id?: number | null;
  is_important?: boolean;
  author?: string | null;
  created_at?: string | null;
  source_tags?: SourceTag[];
};

export type SourceTag = {
  id: number;
  source_item_id: number;
  tag_id: number;
  trigger_text?: string | null;
  confidence: number;
  extractor: string;
  created_at?: string | null;
  tag?: MarketTag | null;
};

export type TagHeat = {
  id: number;
  tag_id: number;
  window_type: string;
  stat_time: string;
  trigger_count: number;
  source_count: number;
  heat_score: number;
  avg_count: number;
  rank_no: number;
  previous_rank_no?: number | null;
  rank_change?: number | null;
  rank_movement?: "up" | "down" | "flat" | "new" | string | null;
  created_at?: string | null;
  tag?: MarketTag | null;
};

export type TagTrendPoint = {
  stat_time: string;
  heat_score: number;
  trigger_count: number;
  rank_no: number | null;
};

export type TagBindingPayload = {
  name: string;
  source?: string | null;
  status?: "active";
};

export type TagBinding = {
  id: number;
  tag: MarketTag;
  source?: string | null;
  status: string;
  created_at?: string | null;
  updated_at?: string | null;
};

export type AiTagSuggestion = {
  id: number;
  suggested_text: string;
  final_tag_name?: string | null;
  score?: number | null;
  reason?: string | null;
  final_tag_id?: number | null;
  rejected_count: number;
  ext_json: string;
  status: string;
  created_at?: string | null;
  updated_at?: string | null;
};

export type Hotword = {
  id: number;
  name: string;
  description?: string | null;
  status: string;
  tags: TagBinding[];
  created_at?: string | null;
  updated_at?: string | null;
};

export type TrackCycle = 'short' | 'mid' | 'long';
export type TrackResearchSource = {
  snapshot_id: number;
  report_id?: number | null;
  research_date: string;
};
export type TrackCycleJudgment = {
  direction: 'positive' | 'neutral' | 'negative' | 'uncertain';
  judgment: string;
  confidence: 'high' | 'medium' | 'low';
};
export type TrackCycleView = TrackCycleJudgment & TrackResearchSource;
export type TrackCycleViews = Partial<Record<TrackCycle, TrackCycleView>>;
export type TrackCurrentResearch = {
  cycle_views?: TrackCycleViews;
  score_source?: TrackResearchSource | null;
  research_date?: string | null;
  next_verification?: string | null;
  next_verification_date?: string | null;
};
/** 综合评级，S 最高。由六维评分的平均分分档，后端算好下发。 */
export type TrackGrade = 'S' | 'A' | 'B' | 'C' | 'D';
/** 资金热度档位，T0 最热。只由 market_heat_score 决定，与评级各自独立。 */
export type TrackHeatTier = 'T0' | 'T1' | 'T2' | 'T3' | 'T4';
export type TrackIndustryPhase = 'intro' | 'expansion' | 'mature' | 'contraction';
export type TrackMarketPhase = 'latent' | 'start' | 'ferment' | 'accelerate' | 'climax' | 'divergence' | 'recede';

export type Track = TrackCurrentResearch & {
  id: number;
  name: string;
  description?: string | null;
  status: string;
  current_view?: string | null;
  industry_phase?: TrackIndustryPhase | null;
  market_phase?: TrackMarketPhase | null;
  confidence_level?: string | null;
  latest_snapshot_id?: number | null;
  // 最新快照的两个角标和排序用的综合分，随列表下发。未研究的赛道三项都是 null。
  track_grade?: TrackGrade | null;
  heat_tier?: TrackHeatTier | null;
  overall_score?: number | null;
  headline_cycle?: TrackCycle | null;
  tag?: MarketTag | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type GraphTag = MarketTag & { role: TagKind };

export type MarketGraphEdge = {
  stock_tag?: GraphTag | null;
  related_tag?: GraphTag | null;
  weight: number;
  source_count: number;
  latest_source_item_id?: number | null;
};

export type MarketGraph = {
  nodes: GraphTag[];
  edges: MarketGraphEdge[];
};

export type TrackCandidate = {
  tag: MarketTag;
  heat: {
    window_type: string;
    trigger_count: number;
    source_count: number;
    heat_score: number;
    rank_no: number;
  };
};

export type TrackMaterial = {
  id: number;
  track_id: number;
  track_name?: string | null;
  material_type: "source_item" | string;
  material_id: number;
  material_title?: string | null;
  material_summary?: string | null;
  material_source_name?: string | null;
  material_url?: string | null;
  material_time?: string | null;
  direction?: string | null;
  importance_level?: string | null;
  status: string;
  note?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

/** 赛道对比的一行：未研究的赛道快照字段全为 null，前端显示"待研究"。 */
export type TrackComparisonItem = TrackCurrentResearch & {
  track_id: number;
  name: string;
  status: string;
  industry_phase?: TrackIndustryPhase | null;
  market_phase?: TrackMarketPhase | null;
  /** 7 日资讯热度（标签热度聚合），与快照里研究员打的资金热度不是一回事 */
  current_heat: number;
  track_grade?: TrackGrade | null;
  heat_tier?: TrackHeatTier | null;
  overall_score?: number | null;
  snapshot_id?: number | null;
  research_date?: string | null;
  researcher_code?: string | null;
  headline_cycle?: TrackCycle | null;
  market_heat_score?: number | null;
  growth_speed_score?: number | null;
  concentration_score?: number | null;
  cycle_resilience_score?: number | null;
  current_market_size_score?: number | null;
  future_market_size_score?: number | null;
  core_judgment?: string | null;
  key_contradiction?: string | null;
  next_verification?: string | null;
  risk_falsification?: string | null;
};

export type TrackTrendSnapshot = {
  id: number;
  track_id: number;
  research_date: string;
  researcher_code?: string | null;
  report_id?: number | null;
  headline_cycle: TrackCycle;
  core_judgment?: string | null;
  // 六维评分，0—10，一律"分高=更有利"：cycle_resilience 10 表示弱周期能穿越周期，
  // concentration 10 表示格局收敛龙头有定价权，读反了平均分就没有意义。
  market_heat_score: number | null;
  growth_speed_score: number | null;
  concentration_score: number | null;
  cycle_resilience_score: number | null;
  current_market_size_score: number | null;
  future_market_size_score: number | null;
  // 派生三项，后端算好写库，前端只读不算。
  overall_score: number | null;
  track_grade: TrackGrade | null;
  heat_tier: TrackHeatTier | null;
  cycle_views_json?: string | null;
  demand_space?: string | null;
  supply_competition?: string | null;
  profit_cashflow?: string | null;
  policy_catalyst?: string | null;
  market_capital?: string | null;
  pricing_expectation_gap?: string | null;
  key_contradiction?: string | null;
  segments_json?: string | null;
  industry_phase?: TrackIndustryPhase | null;
  market_phase?: TrackMarketPhase | null;
  scenarios_json?: string | null;
  next_verification?: string | null;
  next_verification_date?: string | null;
  risk_falsification?: string | null;
  change_vs_last?: string | null;
  data_gaps?: string | null;
  data_sources_json?: string | null;
  created_at?: string | null;
};

/** segments_json 解析后的结构，代表公司只作展示，可检索的绑定在 stock_track_relation。 */
export type TrackSegment = {
  segment: string;
  stance: 'benefiting' | 'pressured';
  reason?: string | null;
  constraint?: string | null;
  representative_stocks?: string[];
};

export type TrackScenario = {
  name: 'base' | 'bull' | 'bear';
  key_variable?: string | null;
  trigger?: string | null;
  path?: string | null;
  window?: string | null;
};

export type TrackDataSource = {
  type: string;
  source?: string | null;
  as_of?: string | null;
};

export type TrackDetailSummary = {
  tag_count: number;
  material_count: number;
  pending_material_count: number;
  high_importance_material_count: number;
  bound_stock_count: number;
  note_count?: number;
  // 资讯热度：7d 窗口内带该赛道标签的资讯条数；heat_change 是相对一天前的变化。
  latest_heat_score?: number | null;
  heat_change?: number | null;
  last_updated_at?: string | null;
};

export type TrackDetailHeatPoint = {
  stat_time: string;
  heat_score: number;
  trigger_count: number;
  source_count: number;
  rank_no?: number | null;
};

export type TrackDetailHeatTrend = {
  window_type: string;
  points: TrackDetailHeatPoint[];
};

export type TrackDetailStockRelation = {
  id: number;
  stock_id: number;
  track_id: number;
  stock_name?: string | null;
  stock_code?: string | null;
  symbol?: string | null;
  relation_type?: string | null;
  conviction: number;
  reason?: string | null;
  status: string;
  created_at?: string | null;
  updated_at?: string | null;
};

/**
 * 详情页历史快照列表只回这些列。完整快照有近二十列长文本，一次回 30 份能到几百 KB，
 * 而列表只显示日期、角标、六维分数和核心判断一句话。正文看 latest_snapshot，
 * 要翻某一份历史原文走 /trend-snapshots。
 */
export type TrackTrendSnapshotBrief = Pick<
  TrackTrendSnapshot,
  | 'id'
  | 'track_id'
  | 'research_date'
  | 'researcher_code'
  | 'report_id'
  | 'headline_cycle'
  | 'core_judgment'
  | 'market_heat_score'
  | 'growth_speed_score'
  | 'concentration_score'
  | 'cycle_resilience_score'
  | 'current_market_size_score'
  | 'future_market_size_score'
  | 'overall_score'
  | 'track_grade'
  | 'heat_tier'
  | 'cycle_views_json'
  | 'next_verification'
  | 'next_verification_date'
>;

export type TrackDetail = TrackCurrentResearch & {
  track: Track;
  summary: TrackDetailSummary;
  heat_trends: TrackDetailHeatTrend[];
  latest_snapshot?: TrackTrendSnapshot | null;
  score_snapshot?: TrackTrendSnapshotBrief | null;
  trend_snapshots: TrackTrendSnapshotBrief[];
  materials: TrackMaterial[];
  stocks: TrackDetailStockRelation[];
  // 笔记经标签归属到赛道：笔记打的标签绑定在这条赛道上就算。
  notes?: KnowledgeNote[];
  tags: TagBinding[];
};

export type TrackDashboardSummary = {
  warming_tracks_count: number;
  focus_tracks_count: number;
  pending_materials_count: number;
  top_heat_track?: {
    track_id: number;
    name: string;
    heat_score: number;
  } | null;
};

export type TrackHeatRanking = TrackCurrentResearch & {
  rank: number;
  track_id: number;
  track_name: string;
  status?: string | null;
  current_heat: number;
  today_material_count?: number;
  confirmed_material_count?: number;
  processed_material_count?: number;
  pending_material_count?: number;
  rank_change_24h?: number | null;
  rank_change_7d?: number | null;
  rank_change_30d?: number | null;
  industry_phase?: TrackIndustryPhase | null;
  market_phase?: TrackMarketPhase | null;
  headline_cycle?: TrackCycle | null;
  track_grade?: TrackGrade | null;
  heat_tier?: TrackHeatTier | null;
  overall_score?: number | null;
  snapshot_id?: number | null;
};

export type TrackDashboardFocusTrack = TrackCurrentResearch & {
  track_id: number;
  name: string;
  current_view?: string | null;
  industry_phase?: TrackIndustryPhase | null;
  market_phase?: TrackMarketPhase | null;
  confidence_level?: string | null;
  headline_cycle?: TrackCycle | null;
  track_grade?: TrackGrade | null;
  heat_tier?: TrackHeatTier | null;
  overall_score?: number | null;
  bound_stock_count: number;
  recent_material_count: number;
  current_heat: number;
  snapshot_id?: number | null;
};

export type TrackDashboardMaterial = TrackMaterial & {
  track_name: string;
};

export type TrackDashboardAnalysisSummary = TrackCurrentResearch & {
  track_id: number;
  track_name: string;
  research_date?: string | null;
  industry_phase?: TrackIndustryPhase | null;
  market_phase?: TrackMarketPhase | null;
  confidence_level?: string | null;
  headline_cycle?: TrackCycle | null;
  track_grade?: TrackGrade | null;
  heat_tier?: TrackHeatTier | null;
  overall_score?: number | null;
  core_judgment?: string | null;
  key_contradiction?: string | null;
  next_verification?: string | null;
  risk_falsification?: string | null;
  snapshot_id?: number | null;
};

export type TrackDashboard = {
  summary: TrackDashboardSummary;
  heat_rankings: TrackHeatRanking[];
  focus_tracks: TrackDashboardFocusTrack[];
  latest_materials: TrackDashboardMaterial[];
  default_track_id?: number | null;
  analysis_summary?: TrackDashboardAnalysisSummary | null;
};

export type StockPoolItem = {
  id: number;
  stock_id: number;
  symbol?: string | null;
  stock_code?: string | null;
  stock_name?: string | null;
  investment_level?: string | null;
  expectation_gap_rate?: number | null;
  trend_level?: string | null;
  track_ids?: number[];
  tracks?: Pick<Track, "id" | "name" | "status">[];
  status: string;
  source?: string | null;
  reason?: string | null;
  earnings_follow_up?: StockEarningsFollowUp | null;
  created_at?: string | null;
  updated_at?: string | null;
};

/** 新财报出来后还没跟上的研究项，三项都补完后端就不再返回。 */
export type StockEarningsFollowUp = {
  report_period: string;
  publish_date: string;
  missing: ("valuation" | "score" | "trend")[];
};

export type StockScoreSnapshot = ScoreContinuityFields & {
  id: number;
  stock_id: number;
  report_time: string;
  researcher_code?: string | null;
  business_moat_score: number;
  management_score: number;
  governance_score: number;
  strategy_score: number;
  certainty_score: number;
  growth_score: number;
  total_score: number;
  investment_level?: string | null;
  core_logic?: string | null;
  primary_risk?: string | null;
  created_at?: string | null;
};

export type StockDailyBar = {
  id: number;
  stock_id: number;
  ts_code: string;
  trade_date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  pre_close?: number | null;
  change?: number | null;
  pct_chg?: number | null;
  vol?: number | null;
  amount?: number | null;
  ma5?: number | null;
  ma20?: number | null;
  ma60?: number | null;
  ma250?: number | null;
  source: string;
  adj: string;
  created_at?: string | null;
  updated_at?: string | null;
};

export type StockScoreComparisonItem = {
  stock_id: number;
  symbol?: string | null;
  stock_code?: string | null;
  stock_name?: string | null;
  status?: string;
  tracks?: Pick<Track, "id" | "name" | "status">[];
  score_id?: number | null;
  report_time?: string | null;
  researcher_code?: string | null;
  business_moat_score?: number | null;
  management_score?: number | null;
  governance_score?: number | null;
  strategy_score?: number | null;
  certainty_score?: number | null;
  growth_score?: number | null;
  total_score?: number | null;
  investment_level?: string | null;
  core_logic?: string | null;
  primary_risk?: string | null;
  created_at?: string | null;
};

/** 标的对比"趋势"页的一行：标的池每只标的的最新趋势研究，没有快照时 trend_id 为 null。 */
export type StockTrendComparisonItem = {
  stock_id: number;
  symbol?: string | null;
  stock_code?: string | null;
  stock_name?: string | null;
  status?: string;
  tracks?: Pick<Track, "id" | "name" | "status">[];
  trend_id?: number | null;
  research_date?: string | null;
  market_data_date?: string | null;
  researcher_code?: string | null;
  trend_level?: string | null;
  suggested_group?: string | null;
  priority_rank?: number | null;
  main_track?: string | null;
  company_position?: string | null;
  stock_stage?: string | null;
  remaining_upside?: string | null;
  trend_duration?: string | null;
  core_logic?: string | null;
  primary_risk?: string | null;
  next_verification?: string | null;
  data_gaps?: string | null;
};

export type StockValuationComparisonItem = {
  stock_id: number;
  symbol?: string | null;
  stock_code?: string | null;
  stock_name?: string | null;
  status?: string;
  tracks?: Pick<Track, "id" | "name" | "status">[];
  valuation_id?: number | null;
  company?: string | null;
  company_code?: string | null;
  report_period?: string | null;
  report_release_date?: string | null;
  current_market_value?: number | null;
  financial_performance_json?: string | null;
  trend_reference_json?: string | null;
  guidance_check_json?: string | null;
  quarter_performance?: string | null;
  quarter_main_reason?: string | null;
  profit_model_json?: string | null;
  fcf_model_json?: string | null;
  revenue_model_json?: string | null;
  /** 估值假设原始 JSON 文本，选填，老快照为空。解析走 parseValuationAssumptions。 */
  valuation_assumptions_json?: string | null;
  primary_model?: string | null;
  expected_market_value_3y?: number | null;
  expectation_gap_rate?: number | null;
  analysis_date?: string | null;
  researcher?: string | null;
  created_at?: string | null;
};

export type StockCompareGroup = {
  id: number;
  name: string;
  track_id?: number | null;
  stock_ids: string;
  description?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type StockTrackRelation = {
  id: number;
  stock_id: number;
  track_id: number;
  relation_type?: string | null;
  conviction: number;
  reason?: string | null;
  status: string;
  track?: Track | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type StockTrackTagBinding = StockTrackRelation;

export type StockMaterial = {
  id: number;
  stock_id: number;
  material_type: "source_item" | "company_disclosure" | string;
  material_id: number;
  impact_direction?: "positive" | "negative" | "neutral" | "noise" | string | null;
  importance_level?: "high" | "medium" | "low" | string | null;
  status: "pending" | "confirmed" | "ignored" | string;
  note?: string | null;
  material_title?: string | null;
  material_summary?: string | null;
  material_source_name?: string | null;
  material_url?: string | null;
  material_time?: string | null;
  disclosure_type?: string | null;
  report_period?: string | null;
  parse_status?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type StockMaterialPayload = {
  material_type: string;
  material_id: number;
  impact_direction?: string | null;
  importance_level?: string | null;
  status?: string;
  note?: string | null;
};

export type StockDashboardTopScoreStock = {
  stock_id: number;
  stock_name?: string | null;
  stock_code?: string | null;
  total_score?: number | null;
};

export type StockDashboardSummary = {
  pool_count: number;
  focused_count: number;
  pending_materials_count: number;
  top_score_stock?: StockDashboardTopScoreStock | null;
};

export type StockDashboardScorePoint = {
  report_time: string;
  total_score: number;
  business_moat_score?: number | null;
  management_score?: number | null;
  governance_score?: number | null;
  strategy_score?: number | null;
  certainty_score?: number | null;
  growth_score?: number | null;
};

export type StockDashboardScoreTrend = {
  stock_id: number;
  stock_name?: string | null;
  stock_code?: string | null;
  points: StockDashboardScorePoint[];
};

export type StockDashboardValuationPoint = {
  analysis_date: string;
  report_period?: string | null;
  current_market_value?: number | null;
  expected_market_value_3y?: number | null;
  expectation_gap_rate?: number | null;
};

export type StockDashboardValuationTrend = {
  stock_id: number;
  stock_name?: string | null;
  stock_code?: string | null;
  points: StockDashboardValuationPoint[];
};

export type StockDashboardScoreRanking = {
  rank: number;
  stock_id: number;
  stock_name?: string | null;
  stock_code?: string | null;
  status?: string | null;
  tracks?: Pick<Track, "id" | "name" | "status">[];
  report_time?: string | null;
  researcher_code?: string | null;
  investment_level?: string | null;
  business_moat_score?: number | null;
  management_score?: number | null;
  governance_score?: number | null;
  strategy_score?: number | null;
  certainty_score?: number | null;
  growth_score?: number | null;
  total_score?: number | null;
};

export type StockDashboardFocusStock = {
  stock_id: number;
  stock_name?: string | null;
  stock_code?: string | null;
  status: string;
  reason?: string | null;
  tracks?: Pick<Track, "id" | "name" | "status">[];
  latest_score?: number | null;
  bound_track_count: number;
  recent_material_count: number;
};

export type StockDashboardHotStock = {
  rank: number;
  stock_id: number;
  stock_name?: string | null;
  stock_code?: string | null;
  status?: string | null;
  source_item_count: number;
  material_count: number;
  high_importance_material_count: number;
  latest_material_time?: string | null;
};

export type StockDashboardMaterial = StockMaterial & {
  stock_name?: string | null;
  stock_code?: string | null;
};

export type StockDashboardValuationSummary = {
  report_period?: string | null;
  current_market_value?: number | null;
  quarter_performance?: string | null;
  primary_model?: string | null;
  expected_market_value_3y?: number | null;
  expectation_gap_rate?: number | null;
  analysis_date?: string | null;
  researcher?: string | null;
};

export type StockDashboardLatestValuation = {
  stock_id: number;
  stock_name?: string | null;
  stock_code?: string | null;
  report_period?: string | null;
  current_market_value?: number | null;
  quarter_performance?: string | null;
  primary_model?: string | null;
  expected_market_value_3y?: number | null;
  expectation_gap_rate?: number | null;
  analysis_date?: string | null;
  researcher?: string | null;
};

export type StockDashboardValuationGapRanking = StockDashboardLatestValuation & {
  rank: number;
};

export type StockDashboardStrongestTrend = {
  rank: number;
  stock_id: number;
  stock_name?: string | null;
  stock_code?: string | null;
  status?: string | null;
  trend_level?: string | null;
  stock_stage?: string | null;
  company_position?: string | null;
  main_track?: string | null;
  priority_rank?: number | null;
  research_date?: string | null;
};

export type StockDashboardNoteSummary = {
  id: number;
  note_type: string;
  title: string;
  content: string;
  updated_at?: string | null;
};

export type StockDashboardSelectedStockSummary = {
  stock_id: number;
  stock_name?: string | null;
  stock_code?: string | null;
  status?: string | null;
  reason?: string | null;
  tracks?: Pick<Track, "id" | "name" | "status">[];
  latest_score?: StockDashboardScorePoint | null;
  latest_valuation?: StockDashboardValuationSummary | null;
  latest_note?: StockDashboardNoteSummary | null;
  recent_materials: StockDashboardMaterial[];
};

export type StockDashboard = {
  summary: StockDashboardSummary;
  score_trends: StockDashboardScoreTrend[];
  valuation_trends: StockDashboardValuationTrend[];
  score_rankings: StockDashboardScoreRanking[];
  latest_valuations: StockDashboardLatestValuation[];
  top_valuation_gaps: StockDashboardValuationGapRanking[];
  strongest_trends: StockDashboardStrongestTrend[];
  hot_stocks: StockDashboardHotStock[];
  focus_stocks: StockDashboardFocusStock[];
  latest_materials: StockDashboardMaterial[];
  pending_materials: StockDashboardMaterial[];
  default_stock_id?: number | null;
  selected_stock_summary?: StockDashboardSelectedStockSummary | null;
};

/** 估值假设：支撑本次估值的 1-3 个可量化指标，供下一期财报对照。 */
export type ValuationAssumptions = {
  /** 被验证的那一期的报告期，不是本次的；首次估值为 null。 */
  previous_period?: string | null;
  /** 本期财报与上次假设的对照，逐条给判定。上一期没记录假设时为空数组。 */
  last_assumptions_vs_actual?: Array<{ metric: string; assumed?: string | null; actual?: string | null; result?: string | null }>;
  /** 本次估值假设，1-3 条，供下一期财报对照。 */
  current_assumptions?: Array<{ metric: string; assumed?: string | null }>;
};

export type StockDetailValuationSnapshot = {
  id: number;
  stock_id: number;
  company?: string | null;
  company_code?: string | null;
  report_period?: string | null;
  report_release_date?: string | null;
  current_market_value?: number | null;
  financial_performance_json?: string | null;
  trend_reference_json?: string | null;
  guidance_check_json?: string | null;
  quarter_performance?: string | null;
  quarter_main_reason?: string | null;
  profit_model_json?: string | null;
  fcf_model_json?: string | null;
  revenue_model_json?: string | null;
  primary_model?: string | null;
  expected_market_value_3y?: number | null;
  expectation_gap_rate?: number | null;
  valuation_assumptions_json?: string | null;
  analysis_date?: string | null;
  researcher?: string | null;
  created_at?: string | null;
};

export type StockTrendSnapshot = {
  id: number;
  stock_id: number;
  research_date: string;
  trend_level: string;
  market_data_date?: string | null;
  researcher_code?: string | null;
  track_id?: number | null;
  main_track?: string | null;
  track_short?: string | null;
  track_mid?: string | null;
  track_long?: string | null;
  company_position?: string | null;
  market_recognition?: string | null;
  capital_recognition?: string | null;
  stock_stage?: string | null;
  mainline_cycle?: string | null;
  remaining_upside?: string | null;
  trend_duration?: string | null;
  suggested_group?: string | null;
  priority_rank?: number | null;
  core_logic?: string | null;
  primary_risk?: string | null;
  next_verification?: string | null;
  data_gaps?: string | null;
  report_id?: number | null;
  created_at?: string | null;
};

export type StockDetailSummary = {
  track_count: number;
  material_count: number;
  high_importance_material_count: number;
  note_count: number;
  last_updated_at?: string | null;
};

export type StockDetailDisclosure = Disclosure;

export type StockDetail = {
  stock: Stock;
  pool?: StockPoolItem | null;
  summary: StockDetailSummary;
  latest_score?: StockScoreSnapshot | null;
  score_history: StockScoreSnapshot[];
  latest_valuation?: StockDetailValuationSnapshot | null;
  valuation_history: StockDetailValuationSnapshot[];
  latest_trend?: StockTrendSnapshot | null;
  trend_history: StockTrendSnapshot[];
  materials: StockMaterial[];
  disclosures: StockDetailDisclosure[];
  tracks: StockTrackRelation[];
  // 笔记经标签归属到标的：笔记打的标签绑定在这只股票上就算。
  notes: KnowledgeNote[];
  tags: TagBinding[];
};


export type Portfolio = {
  id: number;
  user_id?: number | null;
  name: string;
  base_currency: string;
  created_at?: string | null;
  updated_at?: string | null;
};

export type PortfolioPosition = {
  id: number;
  portfolio_id: number;
  group_id?: number | null;
  stock_id: number;
  stock_code?: string | null;
  stock_name?: string | null;
  symbol?: string | null;
  quantity: number;
  current_price?: number | null;
  previous_close?: number | null;
  market_value?: number | null;
  previous_market_value?: number | null;
  day_pnl?: number | null;
  day_pct?: number | null;
  quote_time?: string | null;
  price_source?: string | null;
  target_weight?: number | null;
  note?: string | null;
  status: string;
  created_at?: string | null;
  updated_at?: string | null;
};

export type PortfolioSummary = {
  position_count: number;
  market_value: number;
  previous_market_value: number;
  cash_amount?: number | null;
  day_pnl?: number | null;
  day_pct?: number | null;
  latest_quote_time?: string | null;
};

export type PortfolioQuoteWarning = {
  stock_code: string;
  message: string;
};

export type PortfolioDashboard = {
  /** 所有组合时为 null */
  portfolio: Portfolio | null;
  summary: PortfolioSummary;
  positions: PortfolioPosition[];
  warnings: PortfolioQuoteWarning[];
};

export type PortfolioGroup = {
  id: number;
  portfolio_id: number;
  name: string;
  group_type: string;
  target_weight?: number | null;
  max_stock_count?: number | null;
  sort_order: number;
  note?: string | null;
  status: string;
  created_at?: string | null;
  updated_at?: string | null;
};

export type PortfolioCashBalance = {
  id?: number | null;
  portfolio_id: number;
  amount: number;
  currency: string;
  note?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type PortfolioCashFlow = {
  id: number;
  portfolio_id: number;
  flow_type: string;
  amount: number;
  currency: string;
  flow_date: string;
  note?: string | null;
  created_at?: string | null;
};

export type PortfolioPositionChange = {
  researcher_code?: string | null;
  researcher_name?: string | null;
  id: number;
  portfolio_id: number;
  stock_id: number;
  stock_code?: string | null;
  stock_name?: string | null;
  quantity_before: number;
  quantity_after: number;
  quantity_delta: number;
  change_date: string;
  price?: number | null;
  price_source?: "manual" | "estimated" | string | null;
  reason_type?: PositionChangeReasonType | null;
  advice_item_id?: number | null;
  advice_target_trade_date?: string | null;
  advice_action?: string | null;
  note?: string | null;
  created_at?: string | null;
};

export type PositionChangeReasonType = "ai_advice" | "personal" | "fund_allocation" | "corporate_action" | "other";

export type AdjustAdviceCandidate = {
  researcher_code?: string | null;
  researcher_name?: string | null;
  id: number;
  target_trade_date: string;
  action: "add" | "reduce" | string;
  rating?: number | null;
  quantity?: number | null;
  price_low?: number | null;
  price_high?: number | null;
  core_logic?: string | null;
  /** 已被调仓关联时给出那笔调仓；一条建议只能关联一次，下拉里置灰 */
  linked_change?: { id: number; change_date: string; quantity_delta: number } | null;
};

export type PositionChangeReviewRow = {
  reason_type: PositionChangeReasonType | "unlabeled";
  action: "add" | "reduce";
  change_count: number;
  samples: number;
  correct: number;
  wrong: number;
  neutral: number;
  win_rate?: number | null;
  avg_effect_5d?: number | null;
  avg_effect_20d?: number | null;
  avg_effect_60d?: number | null;
  stock_count: number;
  /** |股数变化| × 调仓价的合计；没有价格的调仓不计入 */
  amount?: number | null;
  /** 调仓金额 × 按方向折算的 20 日收益之和：相对不做这些调仓的估算，不是已实现盈亏 */
  impact_20d?: number | null;
  changes: PositionChangeReviewDetail[];
};

/** 每笔以自身成交价独立评估（先统一复权尺度）；effect_* 已按方向折算，正数表示判断有利 */
export type PositionChangeReviewDetail = {
  researcher_code?: string | null;
  researcher_name?: string | null;
  id: number;
  reason_type: PositionChangeReasonType | "unlabeled";
  action: "add" | "reduce";
  change_date: string;
  portfolio_id: number;
  portfolio_name?: string | null;
  stock_id: number;
  stock_code?: string | null;
  stock_name?: string | null;
  quantity_delta: number;
  price?: number | null;
  price_source?: "manual" | "estimated" | string | null;
  amount?: number | null;
  effect_5d?: number | null;
  effect_20d?: number | null;
  effect_60d?: number | null;
  /** 至今效果比率：Web 乘 amount 显示至今金额；满 60 日固定，to_date_days 可为 0，换算依据缺失时为空 */
  effect_to_date?: number | null;
  to_date_days?: number | null;
  impact_20d?: number | null;
  verdict?: "correct" | "wrong" | "neutral" | null;
  advice_item_id?: number | null;
  advice_target_trade_date?: string | null;
  note?: string | null;
};

export type PositionChangeReview = {
  rules: string;
  rows: PositionChangeReviewRow[];
};

export type PortfolioAllocationTrack = {
  id: number;
  name: string;
};

export type PortfolioOverviewAllocationRow = {
  type: string;
  stock_id?: number;
  stock_code?: string | null;
  label: string;
  market_value: number;
  weight: number;
  current_price?: number | null;
  quote_time?: string | null;
  day_pct?: number | null;
  tracks?: PortfolioAllocationTrack[];
};

export type PortfolioOverview = {
  scope: "all" | "single" | string;
  portfolio_id?: number | null;
  portfolio_options: Portfolio[];
  summary: {
    portfolio_count: number;
    position_count: number;
    position_market_value: number;
    cash_amount: number;
    total_value: number;
    day_pnl: number | null;
    day_pct?: number | null;
    month_pnl?: number | null;
    year_pnl: number;
  };
  allocation_rows: PortfolioOverviewAllocationRow[];
  pie_items: PortfolioOverviewAllocationRow[];
};

export type PortfolioValueSnapshot = {
  portfolio_id?: number | null;
  snapshot_date: string;
  total_value: number;
  position_market_value: number;
  cash_amount: number;
  day_pnl?: number | null;
  day_pct?: number | null;
  position_count: number;
  source?: string | null;
};

export type PortfolioReviewCurvePoint = {
  date: string;
  total_value: number;
  portfolio_return_pct?: number | null;
  benchmark_return_pct?: number | null;
  excess_return_pct?: number | null;
  daily_return_pct?: number | null;
  external_flow?: number | null;
  benchmark_close?: number | null;
};

export type PortfolioReviewCalendarItem = {
  key: string;
  label: string;
  return_pct?: number | null;
  value?: number | null;
};

export type PortfolioReviewPerformance = {
  scope: "all" | "single" | string;
  portfolio_id?: number | null;
  period: "month" | "year" | "all" | string;
  start_date: string;
  end_date: string;
  portfolio_options: Portfolio[];
  benchmark: {
    code: string;
    name: string;
  };
  summary: {
    portfolio_return_pct?: number | null;
    benchmark_return_pct?: number | null;
    excess_return_pct?: number | null;
    max_drawdown_pct?: number | null;
    effective_days: number;
  };
  curve_points: PortfolioReviewCurvePoint[];
  calendar: {
    granularity: "day" | "month" | "year" | string;
    items: PortfolioReviewCalendarItem[];
  };
};

export type AdjustAdviceItem = {
  id: number;
  stock_id: number;
  stock_code: string;
  stock_name: string;
  action: "add" | "reduce" | "hold" | "wait" | string;
  rating?: number | null;
  quantity?: number | null;
  price_low?: number | null;
  price_high?: number | null;
  primary_signal_code?: string | null;
  value_zone?: string | null;
  long_trend?: string | null;
  bias60_pct?: number | null;
  core_logic?: string | null;
  history_note?: string | null;
  risk_level: "none" | "watch" | "warning" | "severe" | string;
  primary_risk_code?: string | null;
  risk_summary?: string | null;
  trigger_status?: "touched" | "not_touched" | "n_a" | string | null;
  execution_status?: "executed" | "partial" | "not_executed" | string | null;
  executed_quantity?: number | null;
  base_price?: number | null;
  return_5d?: number | null;
  return_20d?: number | null;
  return_60d?: number | null;
  benchmark_return_20d?: number | null;
  verdict?: "correct" | "wrong" | "neutral" | string | null;
  risk_verdict?: "hit" | "miss" | string | null;
};

export type AdjustAdviceReport = {
  researcher_name?: string | null;
  portfolio_name?: string | null;
  id: number;
  portfolio_id: number | null;
  report_id?: number | null;
  researcher_code?: string | null;
  data_as_of_date: string;
  target_trade_date: string;
  has_opportunity?: boolean | null;
  continuity_note?: string | null;
  market_regime?: MarketRegime | null;
  market_risk?: string | null;
  target_stock_ratio_low?: number | null;
  target_stock_ratio_high?: number | null;
  position_direction?: PositionDirection | null;
  cash_ratio_before?: number | null;
  cash_ratio_after?: number | null;
  market_view?: Record<string, unknown> | null;
  items: AdjustAdviceItem[];
};

export type MarketRegime = "uptrend" | "range" | "downtrend";
export type PositionDirection = "add" | "reduce" | "hold";

/** 一份报告的大盘与整体仓位判断，按沪深300 自 T 起的收益事后评估；查询时现算 */
export type MarketReviewRow = {
  researcher_code?: string | null;
  researcher_name?: string | null;
  advice_id: number;
  portfolio_id?: number | null;
  target_trade_date: string;
  market_regime?: MarketRegime | null;
  market_risk?: string | null;
  value_zone?: string | null;
  target_stock_ratio_low?: number | null;
  target_stock_ratio_high?: number | null;
  stock_ratio_before?: number | null;
  stock_ratio_after?: number | null;
  position_direction?: PositionDirection | null;
  index_return_5d?: number | null;
  index_return_20d?: number | null;
  index_return_60d?: number | null;
  verdict?: string | null;
  /** 连续多份同方向只算第一份，未计入统计的为 false */
  counted: boolean;
};

export type MarketReviewStat = {
  market_regime: MarketRegime | "unknown";
  direction: "add" | "reduce";
  samples: number;
  correct: number;
  wrong: number;
  win_rate: number;
  avg_effect_20d: number;
};

export type AdjustAdviceWinRateRow = {
  action: string;
  signal_code?: string;
  category?: string;
  samples: number;
  correct: number;
  wrong: number;
  neutral: number;
  win_rate: number;
  avg_effect_20d: number;
};

export type AdjustAdviceReviews = {
  researcher_options?: { researcher_code: string; display_name: string }[];
  rules: string;
  summary: {
    report_count: number;
    advice_count: number;
    executed_count: number;
    tracked_count: number;
    pending_count: number;
    alert_count: number;
  };
  reports: AdjustAdviceReport[];
  signal_stats: {
    by_signal: AdjustAdviceWinRateRow[];
    by_category: AdjustAdviceWinRateRow[];
  };
  risk_stats: { risk_code: string; samples: number; hits: number; hit_rate: number }[];
  market_review: { rows: MarketReviewRow[]; stats: MarketReviewStat[] };
};

export type TrendEvaluationResearcherOption = {
  researcher_code: string;
  display_name: string;
  snapshot_count: number;
  updated_at?: string | null;
};

export type TrendEvaluationGroup = {
  level: string;
  count: number;
  mean_return?: number | null;
  median_return?: number | null;
  excess_mean?: number | null;
  excess_median?: number | null;
  up_count: number;
  beat_benchmark_count: number;
};

export type TrendEvaluationItem = {
  stock_id: number;
  stock_code: string;
  stock_name: string;
  pool_status?: string | null;
  suggested_group?: string | null;
  main_track?: string | null;
  trend_level: string;
  next_trend_level?: string | null;
  research_date: string;
  stock_stage?: string | null;
  company_position?: string | null;
  weekly_return: number;
  excess_return?: number | null;
  core_logic?: string | null;
  primary_risk?: string | null;
  report_id?: number | null;
};

export type TrendEvaluationWeek = {
  week_key: string;
  week_start: string;
  week_end: string;
  base_date: string;
  snapshot_cutoff: string;
  trading_days: number;
  benchmark_return?: number | null;
  total_stocks: number;
  excluded_missing_bar_count: number;
  high_mean_return?: number | null;
  low_mean_return?: number | null;
  spread_mean?: number | null;
  high_median_return?: number | null;
  low_median_return?: number | null;
  spread_median?: number | null;
  groups: TrendEvaluationGroup[];
  items: TrendEvaluationItem[];
};

export type TrendEvaluationLevelSummary = {
  level: string;
  weeks_with_data: number;
  total_samples: number;
  cumulative_mean?: number | null;
  cumulative_median?: number | null;
  excess_cumulative_mean?: number | null;
  excess_cumulative_median?: number | null;
  avg_weekly_excess_mean?: number | null;
  avg_weekly_excess_median?: number | null;
  up_rate?: number | null;
  beat_benchmark_rate?: number | null;
};

export type TrendEvaluationCumulativeSeries = {
  week_keys: string[];
  benchmark: (number | null)[];
  mean_by_level: Record<string, (number | null)[]>;
  median_by_level: Record<string, (number | null)[]>;
};

export type TrendEvaluationSummary = {
  weeks_count: number;
  avg_weekly_stocks: number;
  total_samples: number;
  benchmark_cumulative_return?: number | null;
  high_matched_benchmark_return?: number | null;
  high_weeks_count: number;
  high_cumulative_mean?: number | null;
  low_cumulative_mean?: number | null;
  spread_cumulative_mean?: number | null;
  excess_high_cumulative_mean?: number | null;
  high_cumulative_median?: number | null;
  low_cumulative_median?: number | null;
  spread_cumulative_median?: number | null;
  excess_high_cumulative_median?: number | null;
  positive_spread_weeks_mean: number;
  positive_spread_weeks_median: number;
  valid_spread_weeks: number;
  levels: TrendEvaluationLevelSummary[];
  cumulative_series: TrendEvaluationCumulativeSeries;
};

export type TrendEvaluationRead = {
  researcher_code?: string | null;
  researcher_name: string;
  researcher_updated_at?: string | null;
  benchmark_code: string;
  validity_days: number;
  requested_weeks: number;
  researcher_options: TrendEvaluationResearcherOption[];
  summary: TrendEvaluationSummary;
  weeks: TrendEvaluationWeek[];
};

export type AnyRecord = Record<string, unknown>;
