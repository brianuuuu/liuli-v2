from datetime import date, datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from invest_assistant.modules.knowledge_base.schemas import KnowledgeNoteRead
from invest_assistant.modules.stock_analysis.score_continuity import NUMERIC_FIELDS, ScoreContinuity, score_number


class StockPoolCreate(BaseModel):
    stock_id: int
    status: str = "candidate"
    source: str = "manual"
    reason: str | None = None
    track_ids: list[int] = Field(default_factory=list)


class StockEarningsFollowUpRead(BaseModel):
    """新财报出来后还没跟上的研究项：missing 取 valuation / score / trend。"""

    report_period: str
    publish_date: date
    missing: list[str]


class StockPoolRead(StockPoolCreate):
    id: int
    symbol: str | None = None
    stock_code: str | None = None
    stock_name: str | None = None
    investment_level: str | None = None
    expectation_gap_rate: float | None = None
    trend_level: str | None = None
    earnings_follow_up: StockEarningsFollowUpRead | None = None
    tracks: list[dict] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime
    model_config = ConfigDict(from_attributes=True)


class StockPoolCreateResult(StockPoolRead):
    reused: bool


class StockScoreValues(BaseModel):
    report_time: date
    researcher_code: str | None = None
    business_moat_score: float
    management_score: float
    governance_score: float
    strategy_score: float
    certainty_score: float
    growth_score: float
    total_score: float
    investment_level: str | None = None
    core_logic: str | None = None
    primary_risk: str | None = None


class StockScoreSnapshotCreate(StockScoreValues):
    model_config = ConfigDict(extra="forbid")
    continuity: ScoreContinuity | None = None

    @field_validator(*NUMERIC_FIELDS, mode="before")
    @classmethod
    def validate_score(cls, value):
        return score_number(value)

    @field_validator("researcher_code")
    @classmethod
    def normalize_researcher(cls, value):
        return value.strip() if value is not None else None

    @model_validator(mode="after")
    def valid_continuity(self):
        if "continuity" in self.model_fields_set:
            if self.continuity is None:
                raise ValueError("continuity 不能为 null")
            if not self.researcher_code or not self.researcher_code.strip():
                raise ValueError("新格式须提供 researcher_code")
        return self


class StockScoreSnapshotRead(StockScoreValues):
    id: int
    stock_id: int
    created_at: datetime
    report_id: int | None = None
    previous_snapshot_id: int | None = None
    continuity: ScoreContinuity | None = None
    comparison: dict | None = None
    check_sources: list[dict] = Field(default_factory=list)
    report_available: bool | None = None
    model_config = ConfigDict(from_attributes=True)


class StockValuationSnapshotCreate(BaseModel):
    company: str | None = None
    company_code: str | None = None
    report_period: str | None = None
    report_release_date: date | None = None
    current_market_value: float | None = None
    financial_performance_json: str | None = None
    trend_reference_json: str | None = None
    guidance_check_json: str | None = None
    quarter_performance: str | None = None
    quarter_main_reason: str | None = None
    profit_model_json: str | None = None
    fcf_model_json: str | None = None
    revenue_model_json: str | None = None
    valuation_assumptions_json: str | None = None
    primary_model: str | None = None
    expected_market_value_3y: float | None = None
    expectation_gap_rate: float | None = None
    analysis_date: date | None = None
    researcher: str | None = None


class StockTrendSnapshotCreate(BaseModel):
    research_date: date
    trend_level: str
    market_data_date: date | None = None
    researcher_code: str | None = None
    track_id: int | None = None
    main_track: str | None = None
    track_short: str | None = None
    track_mid: str | None = None
    track_long: str | None = None
    company_position: str | None = None
    market_recognition: str | None = None
    capital_recognition: str | None = None
    stock_stage: str | None = None
    mainline_cycle: str | None = None
    remaining_upside: str | None = None
    trend_duration: str | None = None
    suggested_group: str | None = None
    priority_rank: int | None = None
    core_logic: str | None = None
    primary_risk: str | None = None
    next_verification: str | None = None
    data_gaps: str | None = None
    report_id: int | None = None


class StockTrendSnapshotRead(StockTrendSnapshotCreate):
    id: int
    stock_id: int
    created_at: datetime
    model_config = ConfigDict(from_attributes=True)


class StockDailyBarRead(BaseModel):
    id: int
    stock_id: int
    ts_code: str
    trade_date: date
    open: float
    high: float
    low: float
    close: float
    pre_close: float | None = None
    change: float | None = None
    pct_chg: float | None = None
    vol: float | None = None
    amount: float | None = None
    ma5: float | None = None
    ma20: float | None = None
    ma60: float | None = None
    ma250: float | None = None
    source: str
    adj: str
    created_at: datetime
    updated_at: datetime
    model_config = ConfigDict(from_attributes=True)


class StockScoreComparisonRead(BaseModel):
    stock_id: int
    symbol: str | None = None
    stock_code: str | None = None
    stock_name: str | None = None
    status: str | None = None
    tracks: list[dict] = Field(default_factory=list)
    score_id: int | None = None
    report_time: date | None = None
    researcher_code: str | None = None
    business_moat_score: float | None = None
    management_score: float | None = None
    governance_score: float | None = None
    strategy_score: float | None = None
    certainty_score: float | None = None
    growth_score: float | None = None
    total_score: float | None = None
    investment_level: str | None = None
    core_logic: str | None = None
    primary_risk: str | None = None
    created_at: datetime | None = None


class StockValuationComparisonRead(BaseModel):
    stock_id: int
    symbol: str | None = None
    stock_code: str | None = None
    stock_name: str | None = None
    status: str | None = None
    tracks: list[dict] = Field(default_factory=list)
    valuation_id: int | None = None
    company: str | None = None
    company_code: str | None = None
    report_period: str | None = None
    report_release_date: date | None = None
    current_market_value: float | None = None
    financial_performance_json: str | None = None
    trend_reference_json: str | None = None
    guidance_check_json: str | None = None
    quarter_performance: str | None = None
    quarter_main_reason: str | None = None
    profit_model_json: str | None = None
    fcf_model_json: str | None = None
    revenue_model_json: str | None = None
    primary_model: str | None = None
    expected_market_value_3y: float | None = None
    expectation_gap_rate: float | None = None
    analysis_date: date | None = None
    researcher: str | None = None
    created_at: datetime | None = None


class StockTrendComparisonRead(BaseModel):
    stock_id: int
    symbol: str | None = None
    stock_code: str | None = None
    stock_name: str | None = None
    status: str | None = None
    tracks: list[dict] = Field(default_factory=list)
    trend_id: int | None = None
    research_date: date | None = None
    market_data_date: date | None = None
    researcher_code: str | None = None
    trend_level: str | None = None
    suggested_group: str | None = None
    priority_rank: int | None = None
    main_track: str | None = None
    company_position: str | None = None
    stock_stage: str | None = None
    remaining_upside: str | None = None
    trend_duration: str | None = None
    core_logic: str | None = None
    primary_risk: str | None = None
    next_verification: str | None = None
    data_gaps: str | None = None


class StockCompareGroupCreate(BaseModel):
    name: str
    track_id: int | None = None
    stock_ids: str
    description: str | None = None


class StockCompareGroupRead(StockCompareGroupCreate):
    id: int
    created_at: datetime
    updated_at: datetime
    model_config = ConfigDict(from_attributes=True)


class StockTrackRelationCreate(BaseModel):
    track_id: int
    relation_type: str | None = None
    conviction: float = 0
    reason: str | None = None
    status: str = "active"


class TrackStockRelationCreate(BaseModel):
    stock_id: int
    relation_type: str | None = None
    conviction: float = 0
    reason: str | None = None
    status: str = "active"


class StockTrackRelationUpdate(BaseModel):
    relation_type: str | None = None
    conviction: float | None = None
    reason: str | None = None
    status: str | None = None


class StockTrackRelationRead(StockTrackRelationCreate):
    id: int
    stock_id: int
    track: dict | None = None
    created_at: datetime
    updated_at: datetime
    model_config = ConfigDict(from_attributes=True)


StockTrackTagBindingCreate = StockTrackRelationCreate
TrackTagStockBindingCreate = TrackStockRelationCreate
StockTrackTagBindingUpdate = StockTrackRelationUpdate
StockTrackTagBindingRead = StockTrackRelationRead


# 笔记与材料并列，经标签归属到标的，不作为材料引用。
STOCK_MATERIAL_TYPES = {"source_item", "company_disclosure"}


class StockMaterialCreate(BaseModel):
    material_type: str
    material_id: int
    impact_direction: str | None = None
    importance_level: str | None = None
    status: str = "pending"
    note: str | None = None

    @field_validator("material_type")
    @classmethod
    def validate_material_type(cls, value: str) -> str:
        if value not in STOCK_MATERIAL_TYPES:
            raise ValueError("material_type must be source_item or company_disclosure")
        return value


class StockMaterialUpdate(BaseModel):
    impact_direction: str | None = None
    importance_level: str | None = None
    status: str | None = None
    note: str | None = None


class StockMaterialRead(StockMaterialCreate):
    id: int
    stock_id: int
    stock_name: str | None = None
    stock_code: str | None = None
    material_title: str | None = None
    material_summary: str | None = None
    material_source_name: str | None = None
    material_url: str | None = None
    material_time: datetime | str | None = None
    disclosure_type: str | None = None
    report_period: str | None = None
    parse_status: str | None = None
    created_at: datetime
    updated_at: datetime
    model_config = ConfigDict(from_attributes=True)


class StockMaterialDetailRead(StockMaterialRead):
    # 详情页专用：material_content 是未截断的正文，列表接口不带，避免把全文塞进信息流。
    # 公告类材料正文不入库，这里恒为 None。
    material_content: str | None = None


class StockDetailStock(BaseModel):
    id: int
    symbol: str | None = None
    stock_code: str | None = None
    stock_name: str | None = None
    market: str | None = None
    exchange: str | None = None
    status: str | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None


class StockDetailSummary(BaseModel):
    track_count: int = 0
    material_count: int = 0
    high_importance_material_count: int = 0
    note_count: int = 0
    last_updated_at: datetime | None = None


class StockDetailValuationSnapshot(BaseModel):
    id: int
    stock_id: int
    company: str | None = None
    company_code: str | None = None
    report_period: str | None = None
    report_release_date: date | None = None
    current_market_value: float | None = None
    financial_performance_json: str | None = None
    trend_reference_json: str | None = None
    guidance_check_json: str | None = None
    quarter_performance: str | None = None
    quarter_main_reason: str | None = None
    profit_model_json: str | None = None
    fcf_model_json: str | None = None
    revenue_model_json: str | None = None
    valuation_assumptions_json: str | None = None
    primary_model: str | None = None
    expected_market_value_3y: float | None = None
    expectation_gap_rate: float | None = None
    analysis_date: date | None = None
    researcher: str | None = None
    created_at: datetime | None = None


class StockDetailDisclosure(BaseModel):
    id: int
    stock_id: int | None = None
    source: str
    disclosure_type: str
    title: str
    publish_time: datetime | None = None
    report_period: str | None = None
    source_url: str | None = None
    file_path: str | None = None
    parsed_text_path: str | None = None
    parsed_markdown_path: str | None = None
    parse_status: str | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None


class StockDetailRead(BaseModel):
    stock: StockDetailStock
    pool: StockPoolRead | None = None
    summary: StockDetailSummary
    latest_score: StockScoreSnapshotRead | None = None
    score_history: list[StockScoreSnapshotRead] = Field(default_factory=list)
    latest_valuation: StockDetailValuationSnapshot | None = None
    valuation_history: list[StockDetailValuationSnapshot] = Field(default_factory=list)
    latest_trend: StockTrendSnapshotRead | None = None
    trend_history: list[StockTrendSnapshotRead] = Field(default_factory=list)
    materials: list[StockMaterialRead] = Field(default_factory=list)
    disclosures: list[StockDetailDisclosure] = Field(default_factory=list)
    tracks: list[StockTrackRelationRead] = Field(default_factory=list)
    notes: list[KnowledgeNoteRead] = Field(default_factory=list)
    tags: list[dict] = Field(default_factory=list)


class StockDashboardTopScoreStock(BaseModel):
    stock_id: int
    stock_name: str | None = None
    stock_code: str | None = None
    total_score: float | None = None


class StockDashboardSummary(BaseModel):
    pool_count: int
    focused_count: int
    pending_materials_count: int
    top_score_stock: StockDashboardTopScoreStock | None = None


class StockDashboardScorePoint(BaseModel):
    report_time: date
    total_score: float
    business_moat_score: float | None = None
    management_score: float | None = None
    governance_score: float | None = None
    strategy_score: float | None = None
    certainty_score: float | None = None
    growth_score: float | None = None


class StockDashboardScoreTrend(BaseModel):
    stock_id: int
    stock_name: str | None = None
    stock_code: str | None = None
    points: list[StockDashboardScorePoint] = Field(default_factory=list)


class StockDashboardValuationPoint(BaseModel):
    analysis_date: date
    report_period: str | None = None
    current_market_value: float | None = None
    expected_market_value_3y: float | None = None
    expectation_gap_rate: float | None = None


class StockDashboardValuationTrend(BaseModel):
    stock_id: int
    stock_name: str | None = None
    stock_code: str | None = None
    points: list[StockDashboardValuationPoint] = Field(default_factory=list)


class StockDashboardLatestValuation(BaseModel):
    stock_id: int
    stock_name: str | None = None
    stock_code: str | None = None
    report_period: str | None = None
    current_market_value: float | None = None
    quarter_performance: str | None = None
    primary_model: str | None = None
    expected_market_value_3y: float | None = None
    expectation_gap_rate: float | None = None
    analysis_date: date | None = None
    researcher: str | None = None


class StockDashboardValuationGapRanking(StockDashboardLatestValuation):
    rank: int


class StockDashboardStrongestTrend(BaseModel):
    rank: int
    stock_id: int
    stock_name: str | None = None
    stock_code: str | None = None
    status: str | None = None
    trend_level: str | None = None
    stock_stage: str | None = None
    company_position: str | None = None
    main_track: str | None = None
    priority_rank: int | None = None
    research_date: date | None = None


class StockDashboardScoreRanking(BaseModel):
    rank: int
    stock_id: int
    stock_name: str | None = None
    stock_code: str | None = None
    status: str | None = None
    tracks: list[dict] = Field(default_factory=list)
    report_time: date | None = None
    researcher_code: str | None = None
    investment_level: str | None = None
    business_moat_score: float | None = None
    management_score: float | None = None
    governance_score: float | None = None
    strategy_score: float | None = None
    certainty_score: float | None = None
    growth_score: float | None = None
    total_score: float | None = None


class StockDashboardFocusStock(BaseModel):
    stock_id: int
    stock_name: str | None = None
    stock_code: str | None = None
    status: str
    reason: str | None = None
    tracks: list[dict] = Field(default_factory=list)
    latest_score: float | None = None
    bound_track_count: int
    recent_material_count: int


class StockDashboardHotStock(BaseModel):
    rank: int
    stock_id: int
    stock_name: str | None = None
    stock_code: str | None = None
    status: str | None = None
    source_item_count: int
    material_count: int
    high_importance_material_count: int
    latest_material_time: datetime | None = None


class StockDashboardMaterial(StockMaterialRead):
    stock_name: str | None = None
    stock_code: str | None = None


class StockDashboardValuationSummary(BaseModel):
    report_period: str | None = None
    current_market_value: float | None = None
    quarter_performance: str | None = None
    primary_model: str | None = None
    expected_market_value_3y: float | None = None
    expectation_gap_rate: float | None = None
    analysis_date: date | None = None
    researcher: str | None = None


class StockDashboardNoteSummary(BaseModel):
    id: int
    note_type: str
    title: str
    content: str
    updated_at: datetime | None = None


class StockDashboardSelectedStockSummary(BaseModel):
    stock_id: int
    stock_name: str | None = None
    stock_code: str | None = None
    status: str | None = None
    reason: str | None = None
    tracks: list[dict] = Field(default_factory=list)
    latest_score: StockDashboardScorePoint | None = None
    latest_valuation: StockDashboardValuationSummary | None = None
    latest_note: StockDashboardNoteSummary | None = None
    recent_materials: list[StockDashboardMaterial] = Field(default_factory=list)


class StockDashboardRead(BaseModel):
    summary: StockDashboardSummary
    score_trends: list[StockDashboardScoreTrend] = Field(default_factory=list)
    valuation_trends: list[StockDashboardValuationTrend] = Field(default_factory=list)
    score_rankings: list[StockDashboardScoreRanking] = Field(default_factory=list)
    latest_valuations: list[StockDashboardLatestValuation] = Field(default_factory=list)
    top_valuation_gaps: list[StockDashboardValuationGapRanking] = Field(default_factory=list)
    strongest_trends: list[StockDashboardStrongestTrend] = Field(default_factory=list)
    hot_stocks: list[StockDashboardHotStock] = Field(default_factory=list)
    focus_stocks: list[StockDashboardFocusStock] = Field(default_factory=list)
    latest_materials: list[StockDashboardMaterial] = Field(default_factory=list)
    pending_materials: list[StockDashboardMaterial] = Field(default_factory=list)
    default_stock_id: int | None = None
    selected_stock_summary: StockDashboardSelectedStockSummary | None = None


class TrendEvaluationResearcherOption(BaseModel):
    researcher_code: str
    display_name: str
    snapshot_count: int = 0
    updated_at: datetime | None = None


class TrendEvaluationGroupRead(BaseModel):
    level: str
    count: int
    mean_return: float | None = None
    median_return: float | None = None
    excess_mean: float | None = None
    excess_median: float | None = None
    up_count: int = 0
    beat_benchmark_count: int = 0


class TrendEvaluationItemRead(BaseModel):
    stock_id: int
    stock_code: str
    stock_name: str
    pool_status: str | None = None
    suggested_group: str | None = None
    main_track: str | None = None
    trend_level: str
    next_trend_level: str | None = None
    research_date: date
    stock_stage: str | None = None
    company_position: str | None = None
    weekly_return: float
    excess_return: float | None = None
    core_logic: str | None = None
    primary_risk: str | None = None
    report_id: int | None = None


class TrendEvaluationWeekRead(BaseModel):
    week_key: str
    week_start: date
    week_end: date
    base_date: date
    snapshot_cutoff: date
    trading_days: int
    benchmark_return: float | None = None
    total_stocks: int
    excluded_missing_bar_count: int = 0
    high_mean_return: float | None = None
    low_mean_return: float | None = None
    spread_mean: float | None = None
    high_median_return: float | None = None
    low_median_return: float | None = None
    spread_median: float | None = None
    groups: list[TrendEvaluationGroupRead] = Field(default_factory=list)
    items: list[TrendEvaluationItemRead] = Field(default_factory=list)


class TrendEvaluationLevelSummaryRead(BaseModel):
    level: str
    weeks_with_data: int = 0
    total_samples: int = 0
    cumulative_mean: float | None = None
    cumulative_median: float | None = None
    excess_cumulative_mean: float | None = None
    excess_cumulative_median: float | None = None
    avg_weekly_excess_mean: float | None = None
    avg_weekly_excess_median: float | None = None
    up_rate: float | None = None
    beat_benchmark_rate: float | None = None


class TrendEvaluationCumulativeSeriesRead(BaseModel):
    week_keys: list[str] = Field(default_factory=list)
    benchmark: list[float | None] = Field(default_factory=list)
    mean_by_level: dict[str, list[float | None]] = Field(default_factory=dict)
    median_by_level: dict[str, list[float | None]] = Field(default_factory=dict)


class TrendEvaluationSummaryRead(BaseModel):
    weeks_count: int = 0
    avg_weekly_stocks: float = 0.0
    total_samples: int = 0
    benchmark_cumulative_return: float | None = None
    high_matched_benchmark_return: float | None = None
    high_weeks_count: int = 0
    high_cumulative_mean: float | None = None
    low_cumulative_mean: float | None = None
    spread_cumulative_mean: float | None = None
    excess_high_cumulative_mean: float | None = None
    high_cumulative_median: float | None = None
    low_cumulative_median: float | None = None
    spread_cumulative_median: float | None = None
    excess_high_cumulative_median: float | None = None
    positive_spread_weeks_mean: int = 0
    positive_spread_weeks_median: int = 0
    valid_spread_weeks: int = 0
    levels: list[TrendEvaluationLevelSummaryRead] = Field(default_factory=list)
    cumulative_series: TrendEvaluationCumulativeSeriesRead


class TrendEvaluationRead(BaseModel):
    researcher_code: str | None = None
    researcher_name: str
    researcher_updated_at: datetime | None = None
    benchmark_code: str
    validity_days: int
    requested_weeks: int
    researcher_options: list[TrendEvaluationResearcherOption] = Field(default_factory=list)
    summary: TrendEvaluationSummaryRead
    weeks: list[TrendEvaluationWeekRead] = Field(default_factory=list)
