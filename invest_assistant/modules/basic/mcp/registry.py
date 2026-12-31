TOOL_REGISTRY: dict[str, dict[str, object]] = {
    "market_radar.search_source_items": {
        "read_only": True,
        "risk_level": "low",
        "service_name": "market_radar.service.list_source_items_page",
    },
    "market_radar.import_sentiment_items": {
        "read_only": False,
        "risk_level": "medium",
        "service_name": "market_radar.service.import_sentiment_items",
    },
    "market_radar.get_hotwords": {
        "read_only": True,
        "risk_level": "low",
        "service_name": "market_radar.service.list_hotwords_page",
    },
    "market_radar.get_tag_trend": {
        "read_only": True,
        "risk_level": "low",
        "service_name": "market_radar.service.tag_trend",
    },
    "track_discovery.list_tracks": {
        "read_only": True,
        "risk_level": "low",
        "service_name": "track_discovery.service.list_tracks",
    },
    "track_discovery.get_track_detail": {
        "read_only": True,
        "risk_level": "low",
        "service_name": "track_discovery.service.get_track_detail",
    },
    "stock_analysis.list_pool": {
        "read_only": True,
        "risk_level": "low",
        "service_name": "stock_analysis.service.list_pool",
    },
    "stock_analysis.get_stock_profile": {
        "read_only": True,
        "risk_level": "low",
        "service_name": "stock_analysis.service.get_stock_detail",
    },
    "stock_analysis.get_daily_bars": {
        "read_only": True,
        "risk_level": "low",
        "service_name": "stock_analysis.service.list_cached_stock_daily_bars",
        # 日线要按年拉长周期，客户端 50/100 的通用上限不够用，这里单独放宽到约三年交易日。
        # 业务层 stock_analysis.service.DAILY_BAR_MAX_LIMIT 也要同步放宽，否则会被压回 100。
        "max_result_limit": 800,
    },
    "stock_analysis.get_index_daily_bars": {
        "read_only": True,
        "risk_level": "low",
        "service_name": "stock_analysis.service.list_cached_market_index_daily_bars",
        # 与个股日线同一上限：算 MA250 和 500 日乖离分位要约三年日K
        "max_result_limit": 800,
    },
    "knowledge_base.get_researcher_profile": {
        "read_only": True,
        "risk_level": "low",
        "service_name": "knowledge_base.service.get_researcher_profile_bundle",
    },
    "knowledge_base.list_notes": {
        "read_only": True,
        "risk_level": "medium",
        "service_name": "knowledge_base.service.list_group_notes",
    },
    "knowledge_base.create_note": {
        "read_only": False,
        "risk_level": "medium",
        "service_name": "knowledge_base.service.create_note_from_mcp",
    },
    "knowledge_base.upload_research_feedback": {
        "read_only": False,
        "risk_level": "medium",
        "service_name": "knowledge_base.service.upload_research_feedback",
    },
    "report_library.list_reports": {
        "read_only": True,
        "risk_level": "low",
        "service_name": "report_library.service.list_reports_page",
    },
    "report_library.read_report_content": {
        "read_only": True,
        "risk_level": "medium",
        "service_name": "report_library.service.resolve_report_path",
    },
    "report_library.upload_markdown_report": {
        "read_only": False,
        "risk_level": "medium",
        "service_name": "report_library.service.create_markdown_report_file_and_index",
    },
    "portfolio.list_position_changes": {
        "read_only": True,
        "risk_level": "low",
        "service_name": "portfolio.service.list_position_changes",
        # 复盘常按季度或年度回看，通用 50 条不够。
        "max_result_limit": 200,
    },
    "portfolio.get_overview": {
        "read_only": True,
        "risk_level": "low",
        "service_name": "portfolio.service.get_overview",
    },
    "portfolio.list_adjust_advice_reviews": {
        "read_only": True,
        "risk_level": "low",
        "service_name": "portfolio.adjust_advice.list_adjust_advice_reviews",
    },
}


def get_tool_metadata(tool_name: str) -> dict[str, object] | None:
    return TOOL_REGISTRY.get(tool_name)


def is_read_only_tool(tool_name: str) -> bool:
    metadata = get_tool_metadata(tool_name)
    return bool(metadata and metadata.get("read_only") is True)


def registered_tool_names() -> list[str]:
    return sorted(TOOL_REGISTRY)
