import json
from collections.abc import Callable
from datetime import date, datetime, time
from time import perf_counter
from urllib.parse import urlparse

from mcp.server.auth.provider import AccessToken
from mcp.server.auth.settings import AuthSettings
from mcp.server.auth.middleware.auth_context import get_access_token
from mcp.server.fastmcp import Context, FastMCP
from mcp.server.transport_security import TransportSecuritySettings
from pydantic_core import PydanticSerializationError

from invest_assistant.bootstrap.database import SessionLocal
from invest_assistant.bootstrap.config import get_settings
from invest_assistant.modules.basic.mcp.auth import McpClientConfig, authenticate_token, get_client_config
from invest_assistant.modules.basic.mcp.debug_logger import stack_trace_from_exception, write_mcp_call_log
from invest_assistant.modules.basic.mcp.registry import get_tool_metadata
from invest_assistant.modules.basic.mcp.tools import knowledge_base, market_radar, portfolio, report_library, stock_analysis, track_discovery
from invest_assistant.modules.market_radar.schemas import SENTIMENT_PLATFORMS, SentimentImportItem

MCP_SCOPE = "mcp"


class McpToolError(RuntimeError):
    """回给客户端的错误，消息以机器可读的错误码前缀开头。"""


_ERROR_CODES: tuple[tuple[type[Exception], str], ...] = (
    (PydanticSerializationError, "INTERNAL"),
    (PermissionError, "FORBIDDEN"),
    (FileNotFoundError, "NOT_FOUND"),
    (ValueError, "INVALID_ARGUMENT"),
)
MCP_INSTRUCTIONS = (
    "本 MCP 服务只暴露 liuli 的受控投资研究数据查询能力。默认工具均为只读，禁止下单建议、"
    "禁止绕过业务模块直接写库、禁止读取任意文件。优先使用 market_radar、track_discovery、"
    "stock_analysis、knowledge_base、report_library、portfolio 的查询工具，并在回答中区分事实数据、系统推断和外部参考。"
    "返回内容以中文为主，客户端应按 UTF-8 解码；如终端显示乱码，优先检查客户端或终端编码。"
    "调用失败时错误消息以机器可读前缀开头：[FORBIDDEN] 无权限、[NOT_FOUND] 对象不存在、"
    "[INVALID_ARGUMENT] 参数非法、[INTERNAL] 服务端异常；请据此决定是换工具还是换参数。"
)
MCP_TOOL_DESCRIPTIONS = {
    "market_radar.search_source_items": (
        "搜索 liuli 已入库的信息流条目，适合查询新闻、公告、快讯、研报摘要等市场信息。"
        "支持关键词 q、来源 source_name、类型 source_type、重要标记 important_only、tag_id、舆情作者 author、"
        "时间范围 start_time/end_time（YYYY-MM-DD 或完整 ISO 时间）、limit、offset 过滤。"
        "正文默认截断到 content_chars 个字符并标记 content_truncated，需要全文时把 content_chars 设为 0。"
    ),
    "market_radar.import_sentiment_items": (
        "批量导入社交平台的大V观点到市场雷达信息流，每次最多 200 条。"
        f"每条填 platform（{'/'.join(SENTIMENT_PLATFORMS)}）、author、date（YYYY-MM-DD）、content（最长 2000 字）。"
        "important 可选，标记值得重点关注的观点。"
        "同平台同作者同正文的重复导入会被跳过，可以整批重导。"
        "受控写入工具，需加入 allowed_tools。"
    ),
    "market_radar.get_hotwords": (
        "查询市场雷达热词列表，适合按状态或关键词了解当前已沉淀的热点词。"
        "支持 status、q、limit、offset 过滤。"
    ),
    "market_radar.get_tag_trend": (
        "按已知 tag_id 查询标签热度趋势，用于观察某个标签在信息流中的热度变化。"
        "同一标签在 24h/7d/30d 三个窗口各有一条序列，必须用 window_type 指定，默认 7d，混窗口比较没有意义。"
        "不要猜测 tag_id；缺少 ID 时先通过信息流或热词查询确认。"
    ),
    "track_discovery.list_tracks": (
        "查询赛道列表，适合按状态或关键词查找赛道候选项，并获取后续 get_track_detail 所需的 track_id。"
        "支持 status、q、limit、offset 过滤。归档赛道等同已删除，不会返回，status 也不接受 archived。"
    ),
    "track_discovery.get_track_detail": (
        "按已知 track_id 获取赛道详情。默认只返回赛道基础信息、汇总、最新快照、相关标的、用户笔记和标签；"
        "同时提供 cycle_views 三周期判断及各自来源、score_source 和 score_snapshot 评分来源；"
        "latest_snapshot 是最新报告原始结论，未评分时为空分数，不代表历史评分失效或刚被复核。"
        "用户笔记是用户本人的重大判断，分量高于材料，分析时优先参考。"
        "需要研究材料、历史快照或热度趋势时用 sections 显式指定（materials/snapshots/stocks/notes/tags/heat），"
        "列表字段按 list_limit 截断并给出 {字段}_total。仅在已知 track_id 时调用，不要猜测 ID。"
    ),
    "stock_analysis.list_pool": (
        "查询标的池，支持按证券代码、名称、拼音或简称模糊匹配。"
        "这是获取 stock_id 的入口：缺少 stock_id 时先调用本工具，再用返回的 stock_id 调 "
        "get_stock_profile 或 get_daily_bars；返回里的 track_ids 可直接用于 track_discovery.get_track_detail。"
        "支持 q、limit 过滤。归档标的等同已删除，不会返回。"
    ),
    "stock_analysis.get_stock_profile": (
        "按已知 stock_id 获取本地股票画像和分析信息。仅在已知 stock_id 时调用；"
        "不要把股票代码或证券代码直接当 stock_id，缺少 ID 时先用 stock_analysis.list_pool 查询。"
        "默认只返回基础信息、汇总、最新评分、最新估值、赛道绑定和用户笔记；"
        "用户笔记是用户本人的重大判断，分量高于材料，分析时优先参考。需要材料、公告、标签或历史序列时"
        "用 sections 显式指定（score_history/valuation_history/materials/disclosures/notes/tags），"
        "列表字段按 history_limit 截断并给出 {字段}_total，history_limit 取值为 1 到 100。"
    ),
    "stock_analysis.get_daily_bars": (
        "按已知 stock_id 查询本地缓存的股票日 K 数据，可指定 start_date、end_date 和 limit。"
        "该工具只读本地缓存，不触发行情刷新；不要把股票代码直接当 stock_id，"
        "缺少 ID 时先用 stock_analysis.list_pool 查询。limit 最多 800 根，更长周期请按日期分段取。"
    ),
    "stock_analysis.get_index_daily_bars": (
        "按指数代码查询本地缓存的大盘指数日 K，用于研判大盘中枢、年线方向和整体仓位。"
        "index_code 默认 000300.SH（沪深300），支持 000001.SH、399001.SZ、399006.SZ、000688.SH、000905.SH；"
        "沪深300、中证500、创业板指每个工作日收盘后同步约三年，其余指数只有按需缓存的数据。"
        "只读本地缓存，不触发行情刷新；limit 最多 800 根，按日期正序返回。"
    ),
    "knowledge_base.get_researcher_profile": (
        "读取完整研究员 profile，包括简介、价值观和方法论三段正文。"
        "支持 researcher 按展示名称、researcher_code 或 ID 精确匹配。"
    ),
    "knowledge_base.list_notes": (
        "按有效分组精确查询笔记，group_name（如投资）和 group_id 二选一，重名用 ID。"
        "start_date、end_date 必填（YYYY-MM-DD），按北京时间创建日筛选，含首尾两日。"
        "按创建时间、ID 倒序分页，has_more 为真时将 offset 增加 count 继续查询。"
    ),
    "knowledge_base.create_note": (
        "写一条短笔记到知识库。一条笔记只放一个观点，尽量 30 字以内，说不完说明是两个观点，分两次写。"
        "参数只有 content，正文就是标题；不接受分组和标签参数，笔记统一落到未分组，"
        "平台会自动按正文匹配已绑定的标的/赛道标签，其余归组和标签由用户在笔记页或待办里调整。正文必须是单行，最长 80 字，更长的内容走 "
        "knowledge_base.upload_research_feedback。同一 client 五分钟内写入相同正文视为重复，"
        "返回已有笔记而不新建。该工具是受控写入工具，必须显式加入 MCP client allowed_tools。"
    ),
    "knowledge_base.upload_research_feedback": (
        "上传外部研究回流和 Markdown 报告。参数为 title、markdown、researcher_code、skill_name、"
        "business_module、source、status；business_module 必须落在允许的业务模块白名单内，"
        "researcher_code 必须是已存在的研究员，source 目前只允许 mcp，status 只允许 received/parsed/imported。"
        "工具会先写入报告库，再创建 knowledge_research_feedback 索引记录。"
        "该工具是受控写入工具，必须显式加入 MCP client allowed_tools。"
    ),
    "report_library.list_reports": (
        "查询报告库列表，适合查找 report_library.read_report_content 所需的 report_id。"
        "支持标题关键词 q、报告口径 report_kind（market/track/stock 等）和 limit、offset 分页。"
    ),
    "report_library.read_report_content": (
        "按已知 report_id 读取报告正文内容。仅在已知 report_id 时调用，不要猜测 ID；"
        "缺少 ID 时先使用 report_library.list_reports 查询。"
    ),
    "report_library.upload_markdown_report": (
        "上传 Markdown 报告并写入报告库索引。参数为 title、source_module、markdown；"
        "保存到 var/reports/{source_module}/YYYY-MM/，仅用于显式 allowlist 放开的受控报告入库。"
    ),
    "portfolio.list_position_changes": (
        "查询调仓记录，用于组合复盘：按时间段回看某个组合或全部组合的持仓变动。"
        "本系统不记录买卖成交流水，调仓是个股数量的变动，返回调整前数量、调整后数量、增减量、调仓价格、"
        "理由来源（ai_advice/personal/fund_allocation/corporate_action/other）、关联的微操建议和调仓理由；"
        "price_source 为 estimated 的价格是按调仓日收盘价估算的，不是实际成交价；不记费用。"
        "现金变化由现金校准单独维护，不要用调仓记录去推算现金。"
        "支持 portfolio_id（留空为全部组合）、stock_id、researcher_code、start_date、end_date、limit 过滤，按调仓日期倒序返回。"
        "researcher_code 只筛选明确关联该研究员建议的调仓；返回 researcher_code/researcher_name。"
    ),
    "portfolio.list_adjust_advice_reviews": (
        "读取最近 limit 份微操报告（默认 10）及系统事后评估：每只持仓的建议、是否触及价格区间、执行情况、"
        "5/20/60 日收益与对错、风险警示是否命中；另附筛选范围内按方向+主信号、方向+信号大类的胜率，"
        "以及按风险代码的警示命中率；每份报告带研究员编号、名称及大盘判断，market_review 按沪深300 20 日收益评估整体仓位方向。"
        "支持 researcher_code、start_date/end_date（适用交易日）过滤，统计与报告使用同一范围。"
        "portfolio_id 留空返回全部报告，指定时仅返回该组合报告；aggregate_only=true 仅取全部组合合计口径，不能同时指定 portfolio_id。"
        "连续判断按组合和研究员隔离去重；执行/采纳仅计明确关联调仓。limit 只限制明细，不限制统计。只读。"
    ),
    "portfolio.get_overview": (
        "获取组合总览，可查看全部组合或指定 portfolio_id 的现金、持股数量、持仓市值、总资产、当日盈亏和持仓分布。"
        "portfolio_id 为空时返回全组合汇总。"
    ),
}


class SystemConfigTokenVerifier:
    def __init__(self, session_factory=SessionLocal):
        self._session_factory = session_factory

    async def verify_token(self, token: str) -> AccessToken | None:
        db = self._session_factory()
        try:
            client = authenticate_token(db, token)
            if client is None:
                return None
            return AccessToken(token=token, client_id=client.name, scopes=[MCP_SCOPE])
        finally:
            db.close()


def create_liuli_mcp_server(*, session_factory=None) -> FastMCP:
    public_base_url = _normalized_public_base_url()
    resolved_session_factory = session_factory or SessionLocal
    server = FastMCP(
        name="liuli",
        instructions=MCP_INSTRUCTIONS,
        token_verifier=SystemConfigTokenVerifier(resolved_session_factory),
        auth=AuthSettings(
            issuer_url=public_base_url,
            resource_server_url=f"{public_base_url}/mcp",
            required_scopes=[MCP_SCOPE],
        ),
        streamable_http_path="/",
        stateless_http=False,
        json_response=True,
        transport_security=TransportSecuritySettings(
            allowed_hosts=_allowed_hosts_for_public_base_url(public_base_url),
            allowed_origins=_allowed_origins_for_public_base_url(public_base_url),
        ),
    )
    _register_tools(server)
    return server


def create_mcp_asgi_app():
    return create_liuli_mcp_server().streamable_http_app()


def _normalized_public_base_url() -> str:
    return get_settings().mcp_public_base_url.rstrip("/")


def _allowed_hosts_for_public_base_url(public_base_url: str) -> list[str]:
    parsed = urlparse(public_base_url)
    hosts = ["127.0.0.1", "127.0.0.1:*", "localhost", "localhost:*", "testserver"]
    if parsed.hostname:
        hosts.extend([parsed.hostname, f"{parsed.hostname}:*"])
    if parsed.netloc:
        hosts.append(parsed.netloc)
    return list(dict.fromkeys(hosts))


def _allowed_origins_for_public_base_url(public_base_url: str) -> list[str]:
    parsed = urlparse(public_base_url)
    origins = ["http://127.0.0.1:*", "http://localhost:*", "http://testserver"]
    if parsed.scheme and parsed.hostname:
        origins.append(f"{parsed.scheme}://{parsed.hostname}:*")
    if parsed.scheme and parsed.netloc:
        origins.append(f"{parsed.scheme}://{parsed.netloc}")
    return list(dict.fromkeys(origins))


def _register_tools(server: FastMCP) -> None:
    @server.tool(name="market_radar.search_source_items", description=MCP_TOOL_DESCRIPTIONS["market_radar.search_source_items"])
    def mcp_market_radar_search_source_items(
        ctx: Context,
        q: str | None = None,
        source_name: str | None = None,
        source_type: str | None = None,
        important_only: bool = False,
        tag_id: int | None = None,
        start_time: str | None = None,
        end_time: str | None = None,
        author: str | None = None,
        content_chars: int = market_radar.DEFAULT_SOURCE_ITEM_CONTENT_CHARS,
        limit: int = 50,
        offset: int = 0,
    ) -> dict:
        return _run_tool(
            ctx,
            "market_radar.search_source_items",
            {
                "q": q,
                "source_name": source_name,
                "source_type": source_type,
                "important_only": important_only,
                "tag_id": tag_id,
                "start_time": _parse_optional_datetime(start_time),
                "end_time": _parse_optional_datetime(end_time),
                "author": author,
                "content_chars": content_chars,
                "limit": limit,
                "offset": offset,
            },
            market_radar.search_source_items,
        )

    @server.tool(name="market_radar.import_sentiment_items", description=MCP_TOOL_DESCRIPTIONS["market_radar.import_sentiment_items"])
    def mcp_market_radar_import_sentiment_items(ctx: Context, items: list[SentimentImportItem]) -> dict:
        # 签名只暴露 items：source_type 由平台侧写死为 sentiment，客户端传不进来。
        return _run_tool(
            ctx,
            "market_radar.import_sentiment_items",
            {"items": items},
            market_radar.import_sentiment_items,
        )

    @server.tool(name="market_radar.get_hotwords", description=MCP_TOOL_DESCRIPTIONS["market_radar.get_hotwords"])
    def mcp_market_radar_get_hotwords(
        ctx: Context,
        status: str | None = None,
        q: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> dict:
        return _run_tool(
            ctx,
            "market_radar.get_hotwords",
            {"status": status, "q": q, "limit": limit, "offset": offset},
            market_radar.get_hotwords,
        )

    @server.tool(name="market_radar.get_tag_trend", description=MCP_TOOL_DESCRIPTIONS["market_radar.get_tag_trend"])
    def mcp_market_radar_get_tag_trend(ctx: Context, tag_id: int, window_type: str = "7d", limit: int = 50) -> dict:
        return _run_tool(
            ctx,
            "market_radar.get_tag_trend",
            {"tag_id": tag_id, "window_type": window_type, "limit": limit},
            market_radar.get_tag_trend,
        )

    @server.tool(name="track_discovery.list_tracks", description=MCP_TOOL_DESCRIPTIONS["track_discovery.list_tracks"])
    def mcp_track_discovery_list_tracks(
        ctx: Context,
        status: str | None = None,
        q: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> dict:
        return _run_tool(
            ctx,
            "track_discovery.list_tracks",
            {"status": status, "q": q, "limit": limit, "offset": offset},
            track_discovery.list_tracks,
        )

    @server.tool(name="track_discovery.get_track_detail", description=MCP_TOOL_DESCRIPTIONS["track_discovery.get_track_detail"])
    def mcp_track_discovery_get_track_detail(
        ctx: Context,
        track_id: int,
        sections: list[str] | None = None,
        list_limit: int = track_discovery.DEFAULT_TRACK_DETAIL_LIST_LIMIT,
    ) -> dict:
        return _run_tool(
            ctx,
            "track_discovery.get_track_detail",
            {"track_id": track_id, "sections": sections, "list_limit": list_limit},
            track_discovery.get_track_detail,
        )

    @server.tool(name="stock_analysis.list_pool", description=MCP_TOOL_DESCRIPTIONS["stock_analysis.list_pool"])
    def mcp_stock_analysis_list_pool(ctx: Context, q: str | None = None, limit: int = 50) -> dict:
        return _run_tool(
            ctx,
            "stock_analysis.list_pool",
            {"q": q, "limit": limit},
            stock_analysis.list_pool,
        )

    @server.tool(name="stock_analysis.get_stock_profile", description=MCP_TOOL_DESCRIPTIONS["stock_analysis.get_stock_profile"])
    def mcp_stock_analysis_get_stock_profile(
        ctx: Context,
        stock_id: int,
        sections: list[str] | None = None,
        history_limit: int = stock_analysis.DEFAULT_STOCK_PROFILE_HISTORY_LIMIT,
    ) -> dict:
        return _run_tool(
            ctx,
            "stock_analysis.get_stock_profile",
            {"stock_id": stock_id, "sections": sections, "history_limit": history_limit},
            stock_analysis.get_stock_profile,
        )

    @server.tool(name="stock_analysis.get_daily_bars", description=MCP_TOOL_DESCRIPTIONS["stock_analysis.get_daily_bars"])
    def mcp_stock_analysis_get_daily_bars(
        ctx: Context,
        stock_id: int,
        start_date: str | None = None,
        end_date: str | None = None,
        limit: int = 50,
    ) -> dict:
        return _run_tool(
            ctx,
            "stock_analysis.get_daily_bars",
            {"stock_id": stock_id, "start_date": _parse_optional_date(start_date), "end_date": _parse_optional_date(end_date), "limit": limit},
            stock_analysis.get_daily_bars,
        )

    @server.tool(name="stock_analysis.get_index_daily_bars", description=MCP_TOOL_DESCRIPTIONS["stock_analysis.get_index_daily_bars"])
    def mcp_stock_analysis_get_index_daily_bars(
        ctx: Context,
        index_code: str = "000300.SH",
        start_date: str | None = None,
        end_date: str | None = None,
        limit: int = 50,
    ) -> dict:
        return _run_tool(
            ctx,
            "stock_analysis.get_index_daily_bars",
            {"index_code": index_code, "start_date": _parse_optional_date(start_date), "end_date": _parse_optional_date(end_date), "limit": limit},
            stock_analysis.get_index_daily_bars,
        )

    @server.tool(name="knowledge_base.get_researcher_profile", description=MCP_TOOL_DESCRIPTIONS["knowledge_base.get_researcher_profile"])
    def mcp_knowledge_base_get_researcher_profile(ctx: Context, researcher: str = "标的评级师") -> dict:
        return _run_tool(
            ctx,
            "knowledge_base.get_researcher_profile",
            {"researcher": researcher},
            knowledge_base.get_researcher_profile,
        )

    @server.tool(name="knowledge_base.list_notes", description=MCP_TOOL_DESCRIPTIONS["knowledge_base.list_notes"])
    def mcp_knowledge_base_list_notes(
        ctx: Context, start_date: date, end_date: date,
        group_name: str | None = None, group_id: int | None = None,
        limit: int = 50, offset: int = 0,
    ) -> dict:
        return _run_tool(
            ctx,
            "knowledge_base.list_notes",
            {
                "group_name": group_name, "group_id": group_id,
                "start_date": start_date, "end_date": end_date,
                "limit": limit, "offset": offset,
            },
            knowledge_base.list_notes,
        )

    @server.tool(name="knowledge_base.create_note", description=MCP_TOOL_DESCRIPTIONS["knowledge_base.create_note"])
    def mcp_knowledge_base_create_note(ctx: Context, content: str) -> dict:
        # 签名只暴露 content：分组、标签、状态由平台侧写死，客户端传不进来。
        return _run_tool(
            ctx,
            "knowledge_base.create_note",
            {"content": content},
            knowledge_base.create_note,
        )

    @server.tool(name="knowledge_base.upload_research_feedback", description=MCP_TOOL_DESCRIPTIONS["knowledge_base.upload_research_feedback"])
    def mcp_knowledge_base_upload_research_feedback(
        ctx: Context,
        title: str,
        markdown: str,
        researcher_code: str | None = None,
        skill_name: str | None = None,
        business_module: str | None = None,
        source: str = "mcp",
        status: str = "received",
    ) -> dict:
        return _run_tool(
            ctx,
            "knowledge_base.upload_research_feedback",
            {
                "title": title,
                "markdown": markdown,
                "researcher_code": researcher_code,
                "skill_name": skill_name,
                "business_module": business_module,
                "source": source,
                "status": status,
            },
            knowledge_base.upload_research_feedback,
        )

    @server.tool(name="report_library.list_reports", description=MCP_TOOL_DESCRIPTIONS["report_library.list_reports"])
    def mcp_report_library_list_reports(
        ctx: Context,
        q: str | None = None,
        report_kind: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> dict:
        return _run_tool(
            ctx,
            "report_library.list_reports",
            {"q": q, "report_kind": report_kind, "limit": limit, "offset": offset},
            report_library.list_reports,
        )

    @server.tool(name="report_library.read_report_content", description=MCP_TOOL_DESCRIPTIONS["report_library.read_report_content"])
    def mcp_report_library_read_report_content(ctx: Context, report_id: int) -> dict:
        return _run_tool(
            ctx,
            "report_library.read_report_content",
            {"report_id": report_id},
            report_library.read_report_content,
        )

    @server.tool(name="report_library.upload_markdown_report", description=MCP_TOOL_DESCRIPTIONS["report_library.upload_markdown_report"])
    def mcp_report_library_upload_markdown_report(ctx: Context, title: str, source_module: str, markdown: str) -> dict:
        return _run_tool(
            ctx,
            "report_library.upload_markdown_report",
            {"title": title, "source_module": source_module, "markdown": markdown},
            report_library.upload_markdown_report,
        )

    @server.tool(name="portfolio.list_position_changes", description=MCP_TOOL_DESCRIPTIONS["portfolio.list_position_changes"])
    def mcp_portfolio_list_position_changes(
        ctx: Context,
        portfolio_id: int | None = None,
        stock_id: int | None = None,
        start_date: str | None = None,
        end_date: str | None = None,
        limit: int = 100,
        researcher_code: str | None = None,
    ) -> dict:
        return _run_tool(
            ctx,
            "portfolio.list_position_changes",
            {
                "portfolio_id": portfolio_id,
                "stock_id": stock_id,
                "start_date": _parse_optional_date(start_date),
                "end_date": _parse_optional_date(end_date),
                "limit": limit,
                "researcher_code": researcher_code,
            },
            portfolio.list_position_changes,
        )

    @server.tool(
        name="portfolio.list_adjust_advice_reviews",
        description=MCP_TOOL_DESCRIPTIONS["portfolio.list_adjust_advice_reviews"],
    )
    def mcp_portfolio_list_adjust_advice_reviews(
        ctx: Context, portfolio_id: int | None = None, limit: int = 10, researcher_code: str | None = None,
        start_date: str | None = None, end_date: str | None = None, aggregate_only: bool = False,
    ) -> dict:
        return _run_tool(
            ctx,
            "portfolio.list_adjust_advice_reviews",
            {"portfolio_id": portfolio_id, "limit": limit, "researcher_code": researcher_code,
             "start_date": _parse_optional_date(start_date), "end_date": _parse_optional_date(end_date), "aggregate_only": aggregate_only},
            portfolio.list_adjust_advice_reviews,
        )

    @server.tool(name="portfolio.get_overview", description=MCP_TOOL_DESCRIPTIONS["portfolio.get_overview"])
    def mcp_portfolio_get_overview(ctx: Context, portfolio_id: int | None = None) -> dict:
        return _run_tool(
            ctx,
            "portfolio.get_overview",
            {"portfolio_id": portfolio_id},
            portfolio.get_overview,
        )


def _run_tool(ctx: Context, tool_name: str, arguments: dict, handler: Callable) -> dict:
    db = SessionLocal()
    started_at = perf_counter()
    client: McpClientConfig | None = None
    client_name = _client_name_from_auth_context(ctx)
    try:
        client = get_client_config(db, client_name)
        if client is None:
            raise PermissionError("MCP client is not authorized")
        result = handler(db=db, client=client, **arguments)
        write_mcp_call_log(
            db,
            {
                "client_name": client.name,
                "tool_name": tool_name,
                "read_only": bool((get_tool_metadata(tool_name) or {}).get("read_only")),
                "risk_level": (get_tool_metadata(tool_name) or {}).get("risk_level"),
                "sanitized_arguments": _sanitize_arguments_for_log(arguments),
                "allowed_tools": client.allowed_tools,
                "service_name": (get_tool_metadata(tool_name) or {}).get("service_name"),
                "duration_ms": int((perf_counter() - started_at) * 1000),
                "status": "success",
                "result_count": result.get("count"),
                "result_size": len(json.dumps(result, ensure_ascii=False, default=str)),
                "truncated": result.get("truncated"),
            },
        )
        return result
    except Exception as exc:
        write_mcp_call_log(
            db,
            {
                "client_name": client.name if client else client_name,
                "tool_name": tool_name,
                "sanitized_arguments": _sanitize_arguments_for_log(arguments),
                "duration_ms": int((perf_counter() - started_at) * 1000),
                "status": "failed",
                "error_type": type(exc).__name__,
                "error_message": str(exc),
                "stack_trace": stack_trace_from_exception(exc),
            },
        )
        raise _tool_error(exc) from exc
    finally:
        db.close()


def _parse_optional_date(value: str | None) -> date | None:
    if value is None or value == "":
        return None
    return date.fromisoformat(value)


def _parse_optional_datetime(value: str | None) -> datetime | None:
    """接受 YYYY-MM-DD 或完整 ISO 时间，前者按当天零点处理。"""
    text = str(value or "").strip()
    if not text:
        return None
    try:
        return datetime.fromisoformat(text)
    except ValueError:
        return datetime.combine(date.fromisoformat(text), time.min)


def _tool_error(exc: Exception) -> McpToolError:
    for exc_type, code in _ERROR_CODES:
        if isinstance(exc, exc_type):
            return McpToolError(f"[{code}] {exc}")
    return McpToolError(f"[INTERNAL] {type(exc).__name__}: {exc}")


def _sanitize_arguments_for_log(arguments: dict) -> dict:
    sanitized = {}
    for key, value in arguments.items():
        if key in {"markdown", "content"} and isinstance(value, str):
            sanitized[key] = {"content_length": len(value), "content_bytes": len(value.encode("utf-8"))}
            continue
        if key == "items" and isinstance(value, list):
            # 批量导入只记条数，正文不进日志
            sanitized[key] = {"item_count": len(value)}
            continue
        sanitized[key] = value
    return sanitized


def _client_name_from_auth_context(ctx: Context) -> str | None:
    token = get_access_token()
    if token is not None and token.client_id:
        return token.client_id
    return ctx.client_id
