import json
from datetime import date, datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import invest_assistant.modules.basic.report_library.models  # noqa: F401
import invest_assistant.modules.basic.stock_master.models  # noqa: F401
import invest_assistant.modules.track_discovery.models  # noqa: F401
from invest_assistant.bootstrap.database import Base
from invest_assistant.modules.basic.system_config.models import SystemConfig


def make_session():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False})
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def add_config(db, key: str, value: str, config_type: str = "json", enabled: bool = True):
    db.add(
        SystemConfig(
            config_key=key,
            config_value=value,
            config_type=config_type,
            module_name="mcp",
            enabled=enabled,
        )
    )
    db.commit()


def test_mcp_client_config_authenticates_enabled_client_and_allowed_tools():
    from invest_assistant.modules.basic.mcp.auth import authenticate_token, is_tool_allowed

    SessionLocal = make_session()
    db = SessionLocal()
    add_config(
        db,
        "mcp.clients",
        json.dumps(
            {
                "codex": {
                    "enabled": True,
                    "token": "secret-token",
                    "allowed_tools": ["market_radar.search_source_items"],
                    "max_result_limit": 20,
                    "local_only": True,
                },
                "opencode": {
                    "enabled": False,
                    "token": "disabled-token",
                    "allowed_tools": ["portfolio.get_overview"],
                },
            }
        ),
    )

    client = authenticate_token(db, "secret-token")

    assert client is not None
    assert client.name == "codex"
    assert client.max_result_limit == 20
    assert is_tool_allowed(client, "market_radar.search_source_items")
    assert not is_tool_allowed(client, "portfolio.get_overview")
    assert authenticate_token(db, "disabled-token") is None
    assert authenticate_token(db, "unknown-token") is None


def test_mcp_client_config_ignores_entries_without_static_bearer_token():
    from invest_assistant.modules.basic.mcp.auth import authenticate_token, get_client_config

    SessionLocal = make_session()
    db = SessionLocal()
    add_config(
        db,
        "mcp.clients",
        json.dumps(
            {
                "codex": {
                    "enabled": True,
                    "token": "legacy",
                    "allowed_tools": ["portfolio.get_overview"],
                },
                "chatgpt": {
                    "enabled": True,
                    "auth_modes": ["oauth"],
                    "allowed_tools": ["portfolio.get_overview"],
                },
            }
        ),
    )

    codex = authenticate_token(db, "legacy")
    chatgpt = get_client_config(db, "chatgpt")

    assert codex is not None
    assert chatgpt is None
    assert authenticate_token(db, "") is None


def test_mcp_debug_logger_rotates_five_archives_and_masks_token(tmp_path):
    from invest_assistant.modules.basic.mcp import debug_logger

    log_path = tmp_path / "mcp_debug.log"
    debug_logger.write_mcp_debug_log(
        log_path=log_path,
        max_bytes=10,
        backup_count=5,
        entry={
            "client_name": "codex",
            "tool_name": "market_radar.search_source_items",
            "sanitized_arguments": {"authorization": "Bearer secret", "q": "AI"},
            "status": "success",
        },
    )
    for index in range(1, 6):
        log_path.with_name(f"mcp_debug.log.{index}").write_text(f"archive-{index}", encoding="utf-8")
    log_path.write_text("current-file-over-limit", encoding="utf-8")

    debug_logger.write_mcp_debug_log(
        log_path=log_path,
        max_bytes=10,
        backup_count=5,
        entry={
            "client_name": "codex",
            "tool_name": "portfolio.get_overview",
            "sanitized_arguments": {"token": "plain-token", "portfolio_id": 1},
            "status": "failed",
        },
    )

    content = log_path.read_text(encoding="utf-8")
    assert "plain-token" not in content
    assert "***" in content
    assert log_path.with_name("mcp_debug.log.1").read_text(encoding="utf-8") == "current-file-over-limit"
    assert log_path.with_name("mcp_debug.log.5").read_text(encoding="utf-8") == "archive-4"


def test_mcp_execute_read_tool_enforces_allowlist_and_limit(monkeypatch):
    from invest_assistant.modules.basic.mcp.auth import McpClientConfig
    from invest_assistant.modules.basic.mcp.registry import TOOL_REGISTRY
    from invest_assistant.modules.basic.mcp.service import execute_read_tool

    captured = {}

    def fake_tool(db, *, limit: int):
        captured["limit"] = limit
        return [{"id": index} for index in range(limit)]

    client = McpClientConfig(
        name="codex",
        enabled=True,
        token="secret-token",
        allowed_tools=["test.echo"],
        max_result_limit=3,
        local_only=True,
    )
    monkeypatch.setitem(
        TOOL_REGISTRY,
        "test.echo",
        {
            "read_only": True,
            "risk_level": "low",
            "service_name": "test.fake_tool",
        },
    )

    result = execute_read_tool(
        db=object(),
        client=client,
        tool_name="test.echo",
        arguments={"limit": 10},
        handler=fake_tool,
    )

    assert captured["limit"] == 3
    assert result["items"] == [{"id": 0}, {"id": 1}, {"id": 2}]
    assert result["truncated"] is True

    try:
        execute_read_tool(
            db=object(),
            client=client,
            tool_name="portfolio.get_overview",
            arguments={},
            handler=lambda db: {},
        )
    except PermissionError as exc:
        assert "not allowed" in str(exc)
    else:
        raise AssertionError("expected PermissionError")


def test_mcp_upload_markdown_report_writes_file_and_index(tmp_path, monkeypatch):
    from invest_assistant.modules.basic.mcp.auth import McpClientConfig
    from invest_assistant.modules.basic.mcp.tools.report_library import read_report_content, upload_markdown_report
    from invest_assistant.modules.basic.report_library.models import Report
    from invest_assistant.shared.time_utils import BEIJING_TZ

    monkeypatch.chdir(tmp_path)
    SessionLocal = make_session()
    db = SessionLocal()
    client = McpClientConfig(
        name="codex",
        enabled=True,
        token="secret-token",
        allowed_tools=["report_library.upload_markdown_report", "report_library.read_report_content"],
        max_result_limit=50,
        local_only=True,
    )

    result = upload_markdown_report(
        db=db,
        client=client,
        title="组合复盘",
        source_module="portfolio",
        markdown="# 组合复盘\n\n正文第一段。\n\n更多内容。",
        now=datetime(2026, 6, 28, 22, 0, 0, tzinfo=BEIJING_TZ),
    )

    data = result["data"]
    assert data["title"] == "组合复盘"
    assert data["source_module"] == "portfolio"
    assert data["status"] == "published"
    assert data["content_size"] > 0
    assert data["file_path"] == "reports/portfolio/2026-06/mcp-upload-20260628-220000.md"
    assert (tmp_path / "var" / data["file_path"]).read_text(encoding="utf-8").startswith("# 组合复盘")

    report = db.get(Report, data["report_id"])
    assert report is not None
    assert report.report_type == "mcp_upload"
    assert report.file_format == "md"
    assert report.generated_by == "mcp"
    assert report.summary == "正文第一段。"

    content = read_report_content(db=db, client=client, report_id=data["report_id"])
    assert content["data"]["content"].startswith("# 组合复盘")


def test_mcp_upload_markdown_report_requires_allowlist(tmp_path, monkeypatch):
    from invest_assistant.modules.basic.mcp.auth import McpClientConfig
    from invest_assistant.modules.basic.mcp.tools.report_library import upload_markdown_report

    monkeypatch.chdir(tmp_path)
    db = make_session()()
    client = McpClientConfig(
        name="codex",
        enabled=True,
        token="secret-token",
        allowed_tools=["report_library.read_report_content"],
        max_result_limit=50,
        local_only=True,
    )

    try:
        upload_markdown_report(db=db, client=client, title="报告", source_module="portfolio", markdown="# 报告")
    except PermissionError as exc:
        assert "not allowed" in str(exc)
    else:
        raise AssertionError("expected PermissionError")


def test_mcp_upload_markdown_report_rejects_invalid_payloads(tmp_path, monkeypatch):
    from invest_assistant.modules.basic.mcp.auth import McpClientConfig
    from invest_assistant.modules.basic.mcp.tools.report_library import upload_markdown_report

    monkeypatch.chdir(tmp_path)
    db = make_session()()
    client = McpClientConfig(
        name="codex",
        enabled=True,
        token="secret-token",
        allowed_tools=["report_library.upload_markdown_report"],
        max_result_limit=50,
        local_only=True,
    )

    cases = [
        {"title": "", "source_module": "portfolio", "markdown": "# 报告"},
        {"title": "报告", "source_module": "../portfolio", "markdown": "# 报告"},
        {"title": "报告", "source_module": "unknown", "markdown": "# 报告"},
        {"title": "报告", "source_module": "portfolio", "markdown": ""},
        {"title": "报告", "source_module": "portfolio", "markdown": "x" * (1024 * 1024 + 1)},
    ]
    for payload in cases:
        try:
            upload_markdown_report(db=db, client=client, **payload)
        except ValueError:
            continue
        raise AssertionError(f"expected ValueError for {payload}")


def test_mcp_upload_research_feedback_writes_report_and_feedback(tmp_path, monkeypatch):
    from invest_assistant.modules.basic.mcp.auth import McpClientConfig
    from invest_assistant.modules.basic.mcp.tools.knowledge_base import upload_research_feedback
    from invest_assistant.modules.basic.report_library.models import Report
    from invest_assistant.modules.knowledge_base.models import KnowledgeResearcher, KnowledgeResearchFeedback

    monkeypatch.chdir(tmp_path)
    SessionLocal = make_session()
    db = SessionLocal()
    db.add(KnowledgeResearcher(
        researcher_code="analyst_001", display_name="标的评级师", profile_path="external/researchers/analyst_001/profile.md",
    ))
    db.flush()
    client = McpClientConfig(
        name="codex",
        enabled=True,
        token="secret-token",
        allowed_tools=["knowledge_base.upload_research_feedback"],
        max_result_limit=50,
        local_only=True,
    )

    result = upload_research_feedback(
        db=db,
        client=client,
        title="标的评级回流",
        markdown="# 标的评级回流\n\n正文第一段。",
        researcher_code="analyst_001",
        skill_name="liuli-stock-rater",
        business_module="stock_analysis",
        source="mcp",
        status="received",
    )

    data = result["data"]
    assert data["title"] == "标的评级回流"
    assert data["report_id"] > 0
    assert data["report_path"].startswith("reports/stock_analysis/")
    assert data["researcher_code"] == "analyst_001"
    assert data["skill_name"] == "liuli-stock-rater"
    assert data["business_module"] == "stock_analysis"
    assert data["source"] == "mcp"
    assert data["status"] == "received"

    report = db.get(Report, data["report_id"])
    assert report is not None
    assert report.source_module == "stock_analysis"
    assert report.file_path == data["report_path"]
    assert (tmp_path / "var" / data["report_path"]).read_text(encoding="utf-8").startswith("# 标的评级回流")

    feedback = db.get(KnowledgeResearchFeedback, data["feedback_id"])
    assert feedback is not None
    assert feedback.report_id == report.id
    assert feedback.report_path == report.file_path
    assert feedback.researcher_code == "analyst_001"
    assert feedback.skill_name == "liuli-stock-rater"
    assert feedback.business_module == "stock_analysis"


def test_mcp_upload_research_feedback_requires_allowlist(tmp_path, monkeypatch):
    from invest_assistant.modules.basic.mcp.auth import McpClientConfig
    from invest_assistant.modules.basic.mcp.tools.knowledge_base import upload_research_feedback

    monkeypatch.chdir(tmp_path)
    db = make_session()()
    client = McpClientConfig(
        name="codex",
        enabled=True,
        token="secret-token",
        allowed_tools=["knowledge_base.get_researcher_profile"],
        max_result_limit=50,
        local_only=True,
    )

    try:
        upload_research_feedback(db=db, client=client, title="报告", markdown="# 报告")
    except PermissionError as exc:
        assert "not allowed" in str(exc)
    else:
        raise AssertionError("expected PermissionError")


def test_mcp_upload_research_feedback_rejects_invalid_payloads(tmp_path, monkeypatch):
    from invest_assistant.modules.basic.mcp.auth import McpClientConfig
    from invest_assistant.modules.basic.mcp.tools.knowledge_base import upload_research_feedback

    monkeypatch.chdir(tmp_path)
    db = make_session()()
    client = McpClientConfig(
        name="codex",
        enabled=True,
        token="secret-token",
        allowed_tools=["knowledge_base.upload_research_feedback"],
        max_result_limit=50,
        local_only=True,
    )

    cases = [
        {"title": "", "markdown": "# 报告"},
        {"title": "报告", "markdown": ""},
        {"title": "报告", "markdown": "# 报告", "business_module": "unknown"},
        {"title": "报告", "markdown": "x" * (1024 * 1024 + 1)},
    ]
    for payload in cases:
        try:
            upload_research_feedback(db=db, client=client, **payload)
        except ValueError:
            continue
        raise AssertionError(f"expected ValueError for {payload}")


def test_mcp_stock_daily_bars_wrapper_never_refreshes(monkeypatch):
    from invest_assistant.modules.basic.mcp.auth import McpClientConfig
    from invest_assistant.modules.basic.mcp.tools.stock_analysis import get_daily_bars

    calls = {}

    def fake_list_cached_stock_daily_bars(db, stock_id, *, start_date=None, end_date=None, limit=50):
        calls["limit"] = limit
        return [{"trade_date": "2026-06-26", "close": 10.0}]

    monkeypatch.setattr(
        "invest_assistant.modules.basic.mcp.tools.stock_analysis.stock_service.list_cached_stock_daily_bars",
        fake_list_cached_stock_daily_bars,
    )
    client = McpClientConfig(
        name="codex",
        enabled=True,
        token="secret-token",
        allowed_tools=["stock_analysis.get_daily_bars"],
        max_result_limit=50,
        local_only=True,
    )

    result = get_daily_bars(db=object(), client=client, stock_id=1, limit=300)

    # 客户端通用上限是 50，日线工具单独放宽，300 根应原样传到业务层
    assert calls["limit"] == 300
    assert result["items"] == [{"trade_date": "2026-06-26", "close": 10.0}]

    get_daily_bars(db=object(), client=client, stock_id=1, limit=5000)
    assert calls["limit"] == 800


def test_cached_daily_bars_service_allows_limit_above_generic_page_cap():
    from invest_assistant.modules.stock_analysis import service as stock_service

    class FakeDb:
        statement = None

        def get(self, model, ident):
            return object()

        def scalars(self, statement):
            self.statement = statement
            return []

    db = FakeDb()
    # 不连库：只看下发的 SQL 带的 LIMIT，确认业务层不再把日线压回通用上限 100
    stock_service.list_cached_stock_daily_bars(db, 1, limit=500)
    assert db.statement.compile(compile_kwargs={"literal_binds": True}).string.rstrip().endswith("LIMIT 500")

    stock_service.list_cached_stock_daily_bars(db, 1, limit=5000)
    assert db.statement.compile(compile_kwargs={"literal_binds": True}).string.rstrip().endswith(
        f"LIMIT {stock_service.DAILY_BAR_MAX_LIMIT}"
    )


def test_mcp_researcher_tool_returns_single_profile_file(tmp_path, monkeypatch):
    from invest_assistant.modules.basic.mcp.auth import McpClientConfig
    from invest_assistant.modules.basic.mcp.registry import registered_tool_names
    from invest_assistant.modules.basic.mcp.tools.knowledge_base import get_researcher_profile
    from invest_assistant.modules.knowledge_base import service as knowledge_service
    from invest_assistant.modules.knowledge_base.models import KnowledgeResearcher
    from invest_assistant.shared.time_utils import utc_now

    knowledge_root = tmp_path / "invest_assistant" / "modules" / "knowledge_base"
    external_root = knowledge_root / "external"
    researcher_root = external_root / "researchers"
    profile_file = researcher_root / "analyst_001" / "profile.md"
    profile_file.parent.mkdir(parents=True)
    profile_content = (
        "---\n"
        "researcher_code: analyst_001\n"
        "display_name: 标的评级师\n"
        "---\n\n"
        "## 简介 intro\n\n"
        "资深金融分析师。\n\n"
        "## 价值观 soul\n\n"
        "数据优先。\n\n"
        "## 方法论 method\n\n"
        "按六维评分。\n"
    )
    profile_file.write_text(profile_content, encoding="utf-8")
    monkeypatch.setattr(knowledge_service, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(knowledge_service, "KNOWLEDGE_BASE_ROOT", knowledge_root)
    monkeypatch.setattr(knowledge_service, "EXTERNAL_ROOT", external_root)
    monkeypatch.setattr(knowledge_service, "RESEARCHER_PROFILE_ROOT", researcher_root)

    SessionLocal = make_session()
    db = SessionLocal()
    now = utc_now()
    researcher = KnowledgeResearcher(
        id=1,
        researcher_code="analyst_001",
        display_name="标的评级师",
        profile_path="external/researchers/analyst_001/profile.md",
        profile_hash="hash",
        status="active",
        created_at=now,
        updated_at=now,
    )
    db.add(researcher)
    db.commit()
    client = McpClientConfig(
        name="codex",
        enabled=True,
        token="secret-token",
        allowed_tools=["knowledge_base.get_researcher_profile"],
        max_result_limit=50,
        local_only=True,
    )

    profile = get_researcher_profile(db=db, client=client, researcher="标的评级师")

    assert profile["data"]["researcher_code"] == "analyst_001"
    assert profile["data"]["display_name"] == "标的评级师"
    assert profile["data"]["profile_path"] == "external/researchers/analyst_001/profile.md"
    assert profile["data"]["profile_content"] == profile_content
    assert profile["data"]["intro"] == "资深金融分析师。"
    assert profile["data"]["soul"] == "数据优先。"
    assert profile["data"]["method"] == "按六维评分。"
    assert "knowledge_base.get_researcher_soul" not in registered_tool_names()
    assert "knowledge_base.get_researcher_method" not in registered_tool_names()


def test_mcp_researcher_tools_require_allowlist_and_raise_for_missing_records():
    from invest_assistant.modules.basic.mcp.auth import McpClientConfig
    from invest_assistant.modules.basic.mcp.tools.knowledge_base import get_researcher_profile

    db = make_session()()
    disallowed = McpClientConfig(
        name="codex",
        enabled=True,
        token="secret-token",
        allowed_tools=[],
        max_result_limit=50,
        local_only=True,
    )
    allowed = McpClientConfig(
        name="codex",
        enabled=True,
        token="secret-token",
        allowed_tools=["knowledge_base.get_researcher_profile"],
        max_result_limit=50,
        local_only=True,
    )

    try:
        get_researcher_profile(db=db, client=disallowed, researcher="标的评级师")
    except PermissionError as exc:
        assert "not allowed" in str(exc)
    else:
        raise AssertionError("expected PermissionError")

    try:
        get_researcher_profile(db=db, client=allowed, researcher="不存在")
    except FileNotFoundError as exc:
        assert "researcher not found" in str(exc)
    else:
        raise AssertionError("expected FileNotFoundError")


def test_mcp_asgi_app_rejects_missing_bearer_token():
    from fastapi.testclient import TestClient

    from invest_assistant.modules.basic.mcp.server import create_mcp_asgi_app

    client = TestClient(create_mcp_asgi_app())

    response = client.post("/", json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}})

    assert response.status_code in {401, 403}


def test_mcp_asgi_app_accepts_valid_system_config_token(monkeypatch):
    from fastapi.testclient import TestClient

    from invest_assistant.modules.basic.mcp import server

    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)
    db = SessionLocal()
    add_config(
        db,
        "mcp.clients",
        json.dumps({"codex": {"enabled": True, "token": "secret-token", "allowed_tools": ["portfolio.get_overview"]}}),
    )
    db.close()
    monkeypatch.setattr(server, "SessionLocal", SessionLocal)

    payload = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": {"name": "test", "version": "1"},
        },
    }
    with TestClient(server.create_mcp_asgi_app()) as client:
        response = client.post(
            "/",
            headers={"Authorization": "Bearer secret-token", "Accept": "application/json, text/event-stream"},
            json=payload,
        )

    assert response.status_code == 200
    assert response.json()["result"]["serverInfo"]["name"] == "liuli"


def test_mcp_tools_list_exposes_chinese_descriptions_and_encoding_instruction(monkeypatch):
    from fastapi.testclient import TestClient

    from invest_assistant.modules.basic.mcp import server

    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)
    db = SessionLocal()
    add_config(
        db,
        "mcp.clients",
        json.dumps({"codex": {"enabled": True, "token": "secret-token", "allowed_tools": ["portfolio.get_overview"]}}),
    )
    db.close()
    monkeypatch.setattr(server, "SessionLocal", SessionLocal)

    init_payload = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": {"name": "test", "version": "1"},
        },
    }
    with TestClient(server.create_mcp_asgi_app()) as client:
        init_response = client.post(
            "/",
            headers={"Authorization": "Bearer secret-token", "Accept": "application/json, text/event-stream"},
            json=init_payload,
        )
        session_id = init_response.headers["mcp-session-id"]
        client.post(
            "/",
            headers={"Authorization": "Bearer secret-token", "Accept": "application/json, text/event-stream", "mcp-session-id": session_id},
            json={"jsonrpc": "2.0", "method": "notifications/initialized"},
        )
        tools_response = client.post(
            "/",
            headers={"Authorization": "Bearer secret-token", "Accept": "application/json, text/event-stream", "mcp-session-id": session_id},
            json={"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
        )

    assert "UTF-8" in init_response.json()["result"]["instructions"]
    schemas = {item["name"]: item["inputSchema"]["properties"] for item in tools_response.json()["result"]["tools"]}
    assert {"researcher_code", "start_date", "end_date", "aggregate_only"} <= schemas["portfolio.list_adjust_advice_reviews"].keys()
    assert "researcher_code" in schemas["portfolio.list_position_changes"]
    assert {"group_name", "group_id", "start_date", "end_date", "limit", "offset"} <= schemas["knowledge_base.list_notes"].keys()
    assert "knowledge_base.list_researchers" not in schemas
    tools = {item["name"]: item["description"] for item in tools_response.json()["result"]["tools"]}
    assert "信息流" in tools["market_radar.search_source_items"]
    assert "大V观点" in tools["market_radar.import_sentiment_items"]
    assert "track_id" in tools["track_discovery.get_track_detail"]
    assert "股票代码" in tools["stock_analysis.get_stock_profile"]
    assert "研究员" in tools["knowledge_base.get_researcher_profile"]
    assert "完整研究员 profile" in tools["knowledge_base.get_researcher_profile"]
    assert "knowledge_base.get_researcher_soul" not in tools
    assert "knowledge_base.get_researcher_method" not in tools
    assert "研究回流" in tools["knowledge_base.upload_research_feedback"]
    assert "Markdown" in tools["knowledge_base.upload_research_feedback"]
    assert "report_id" in tools["report_library.read_report_content"]
    assert "Markdown" in tools["report_library.upload_markdown_report"]
    assert "组合总览" in tools["portfolio.get_overview"]
    assert "持股数量" in tools["portfolio.get_overview"]


def test_mount_mcp_app_uses_top_level_mcp_path():
    from fastapi import FastAPI
    from starlette.responses import PlainTextResponse

    from invest_assistant.bootstrap.app import mount_mcp_app

    app = FastAPI()

    async def dummy_app(scope, receive, send):
        response = PlainTextResponse("ok")
        await response(scope, receive, send)

    mount_mcp_app(app, dummy_app)

    assert any(getattr(route, "path", None) == "/mcp" for route in app.routes)


def test_mcp_transport_security_allows_public_base_url_host():
    from invest_assistant.modules.basic.mcp.server import _allowed_hosts_for_public_base_url

    hosts = _allowed_hosts_for_public_base_url("http://115.29.176.240:8000")

    assert "115.29.176.240" in hosts
    assert "115.29.176.240:*" in hosts
    assert "115.29.176.240:8000" in hosts
    assert "127.0.0.1" in hosts


def test_mcp_server_uses_bearer_token_client_id_instead_of_meta_client_id(monkeypatch):
    from types import SimpleNamespace

    from invest_assistant.modules.basic.mcp import server

    monkeypatch.setattr(server, "get_access_token", lambda: SimpleNamespace(client_id="codex"))

    assert server._client_name_from_auth_context(SimpleNamespace(client_id="meta-client")) == "codex"


def test_console_mcp_status_counts_enabled_clients_and_tools():
    from invest_assistant.modules.console.router import mcp_status

    SessionLocal = make_session()
    db = SessionLocal()
    add_config(
        db,
        "mcp.clients",
        json.dumps(
            {
                "codex": {"enabled": True, "token": "secret-token", "allowed_tools": ["portfolio.get_overview"]},
                "opencode": {"enabled": False, "token": "disabled-token", "allowed_tools": ["portfolio.get_overview"]},
            }
        ),
    )
    add_config(db, "mcp.debug_log.enabled", "false", config_type="boolean")

    status = mcp_status(db)

    assert status["status"] == "ok"
    assert status["clients"] == 2
    assert status["enabled_clients"] == 1
    assert status["tools"] >= 1
    assert status["debug_log"] == "disabled"


def test_mcp_registry_marks_upload_report_as_controlled_write_tool():
    from invest_assistant.modules.basic.mcp.registry import get_tool_metadata

    metadata = get_tool_metadata("report_library.upload_markdown_report")

    assert metadata is not None
    assert metadata["read_only"] is False
    assert metadata["risk_level"] == "medium"


def test_mcp_registry_marks_upload_research_feedback_as_controlled_write_tool():
    from invest_assistant.modules.basic.mcp.registry import get_tool_metadata

    metadata = get_tool_metadata("knowledge_base.upload_research_feedback")

    assert metadata is not None
    assert metadata["read_only"] is False
    assert metadata["risk_level"] == "medium"


def _note_client(allowed: list[str] | None = None):
    from invest_assistant.modules.basic.mcp.auth import McpClientConfig

    return McpClientConfig(
        name="codex",
        enabled=True,
        token="secret-token",
        allowed_tools=allowed if allowed is not None else ["knowledge_base.create_note"],
        max_result_limit=50,
        local_only=True,
    )


def test_mcp_list_notes_filters_before_pagination_and_includes_both_beijing_dates():
    from invest_assistant.modules.basic.mcp.tools.knowledge_base import list_notes
    from invest_assistant.modules.knowledge_base.models import KnowledgeNote, KnowledgeNoteGroup
    from invest_assistant.shared.time_utils import BEIJING_TZ

    db = make_session()()
    db.add_all([KnowledgeNoteGroup(id=1, name="投资"), KnowledgeNoteGroup(id=2, name="投资备忘")])
    start = datetime(2026, 12, 1, tzinfo=BEIJING_TZ)
    after = datetime(2026, 12, 3, tzinfo=BEIJING_TZ)
    tick = timedelta(microseconds=1)

    def note(key, when, group_id=1, status="active"):
        return KnowledgeNote(id=key, group_id=group_id, status=status, created_at=when,
                             title="判断", content=f"观点{key}", note_type="mcp")

    db.add_all([
        note(1, after - tick), note(2, after - tick), note(3, start),
        note(4, start - tick), note(5, after), note(6, start, 2), note(7, start, None),
        note(8, start, status="archived"),
    ])
    db.flush()
    args = dict(db=db, client=_note_client(["knowledge_base.list_notes"]),
                start_date=start.date(), end_date=date(2026, 12, 2), limit=1)
    first = list_notes(**args, group_name=" 投资 ")
    assert first["total"] == 3 and first["count"] == 1 and first["has_more"] and first["truncated"]
    assert first["items"][0]["group"]["id"] == 1
    assert first["items"][0]["content"] == "观点2"
    assert list_notes(**args, group_id=1, offset=1)["items"][0]["id"] == 1
    last = list_notes(**args, group_id=1, offset=2)
    assert last["items"][0]["id"] == 3 and not last["has_more"]


def test_mcp_list_notes_rejects_ambiguous_or_unauthorized_access():
    from invest_assistant.modules.basic.mcp.tools.knowledge_base import list_notes
    from invest_assistant.modules.knowledge_base.models import KnowledgeNoteGroup

    db = make_session()()
    db.add_all([KnowledgeNoteGroup(id=1, name="同名"), KnowledgeNoteGroup(id=2, name="同名"),
                KnowledgeNoteGroup(id=3, name="旧组", status="archived")])
    db.flush()
    day = date(2026, 12, 1)
    args = dict(db=db, start_date=day, end_date=day)
    with pytest.raises(PermissionError):
        list_notes(**args, client=_note_client(), group_id=1)
    args["client"] = _note_client(["knowledge_base.list_notes"])
    for selector in ({}, {"group_name": " "}, {"group_name": "同名"}, {"group_id": 1, "group_name": "同名"}):
        with pytest.raises(ValueError):
            list_notes(**args, **selector)
    for selector in ({"group_name": "不存在"}, {"group_id": 3}):
        with pytest.raises(FileNotFoundError):
            list_notes(**args, **selector)
    assert list_notes(**args, group_id=1)["total"] == 0
    with pytest.raises(ValueError):
        list_notes(**args, group_id=1, offset=-1)
    args["end_date"] = day - timedelta(days=1)
    with pytest.raises(ValueError):
        list_notes(**args, group_id=1)
    for bad in ("2026-13-01", "2026-12-01T00:00:00", "20261201", "2026-W01-1", ""):
        with pytest.raises(ValueError, match="YYYY-MM-DD"):
            list_notes(db=db, client=args["client"], group_id=1, start_date=bad, end_date="2026-12-01")


def test_mcp_http_list_notes_returns_paginated_envelope_and_structured_error_codes(monkeypatch):
    from fastapi.testclient import TestClient

    from invest_assistant.modules.basic.mcp import server
    from invest_assistant.modules.knowledge_base.models import KnowledgeNote, KnowledgeNoteGroup
    from invest_assistant.shared.time_utils import BEIJING_TZ

    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)
    db = SessionLocal()
    add_config(
        db,
        "mcp.clients",
        json.dumps(
            {
                "codex": {"enabled": True, "token": "ok-token", "allowed_tools": ["knowledge_base.list_notes"]},
                "guest": {"enabled": True, "token": "deny-token", "allowed_tools": ["portfolio.get_overview"]},
            }
        ),
    )
    add_config(db, "mcp.debug_log.enabled", "false", config_type="boolean")
    db.add(KnowledgeNoteGroup(id=1, name="投资"))
    db.add(KnowledgeNote(
        id=1, group_id=1, status="active",
        created_at=datetime(2026, 12, 1, 9, 30, tzinfo=BEIJING_TZ),
        title="主线判断", content="观察龙头承接", note_type="manual",
    ))
    db.commit()
    db.close()
    monkeypatch.setattr(server, "SessionLocal", SessionLocal)

    def call_tool(client: TestClient, token: str, arguments: dict) -> dict:
        headers = {"Authorization": f"Bearer {token}", "Accept": "application/json, text/event-stream"}
        init = client.post(
            "/",
            headers=headers,
            json={
                "jsonrpc": "2.0", "id": 1, "method": "initialize",
                "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}},
            },
        )
        headers["mcp-session-id"] = init.headers["mcp-session-id"]
        client.post("/", headers=headers, json={"jsonrpc": "2.0", "method": "notifications/initialized"})
        return client.post(
            "/",
            headers=headers,
            json={"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "knowledge_base.list_notes", "arguments": arguments}},
        ).json()["result"]

    with TestClient(server.create_mcp_asgi_app()) as client:
        ok = call_tool(client, "ok-token", {"group_name": "投资", "start_date": "2026-12-01", "end_date": "2026-12-01"})
        assert not ok.get("isError")
        payload = json.loads(ok["content"][0]["text"])
        assert payload["total"] == 1 and payload["count"] == 1 and payload["items"][0]["id"] == 1

        bad = call_tool(client, "ok-token", {"group_name": "投资", "start_date": "2026-13-01", "end_date": "2026-12-01"})
        assert bad["isError"] is True
        assert "[INVALID_ARGUMENT]" in bad["content"][0]["text"]

        denied = call_tool(client, "deny-token", {"group_name": "投资", "start_date": "2026-13-01", "end_date": "2026-12-01"})
        assert denied["isError"] is True
        assert "[FORBIDDEN]" in denied["content"][0]["text"]


def test_mcp_create_note_lands_ungrouped_with_source_marked(tmp_path, monkeypatch):
    """平台侧强制赋值：分组、来源、类型都不经参数，签名改了也守得住。"""
    from invest_assistant.modules.basic.mcp.tools.knowledge_base import create_note
    from invest_assistant.modules.knowledge_base.models import KnowledgeNote

    monkeypatch.chdir(tmp_path)
    db = make_session()()

    result = create_note(db=db, client=_note_client(), content="  光伏产能出清比预期慢，别急着抄底  ")

    data = result["data"]
    assert data["duplicated"] is False
    # 正文就是标题：<=80 字时 _derive_note_title 原样返回，两者必须相等
    assert data["title"] == data["content"] == "光伏产能出清比预期慢，别急着抄底"

    note = db.get(KnowledgeNote, data["note_id"])
    assert note.group_id is None
    assert note.note_type == "mcp"
    assert note.related_module == "codex"
    assert note.status == "active"


def test_mcp_create_note_is_idempotent_inside_the_dedupe_window(tmp_path, monkeypatch):
    """模型超时重发不该把同一个想法写进去两遍。"""
    from invest_assistant.modules.basic.mcp.tools.knowledge_base import create_note
    from invest_assistant.modules.knowledge_base.models import KnowledgeNote

    monkeypatch.chdir(tmp_path)
    db = make_session()()
    client = _note_client()

    first = create_note(db=db, client=client, content="算力需求从训练转向推理")["data"]
    again = create_note(db=db, client=client, content="算力需求从训练转向推理")["data"]

    assert again["note_id"] == first["note_id"]
    assert again["duplicated"] is True
    assert first["duplicated"] is False
    assert db.query(KnowledgeNote).count() == 1


def test_mcp_create_note_rejects_multiline_and_overlong_content(tmp_path, monkeypatch):
    from invest_assistant.modules.basic.mcp.tools.knowledge_base import create_note
    from invest_assistant.modules.knowledge_base.models import KnowledgeNote

    monkeypatch.chdir(tmp_path)
    db = make_session()()
    client = _note_client()

    for bad, expected in (
        ("", "must not be empty"),
        ("   ", "must not be empty"),
        ("第一个观点\n第二个观点", "single line"),
        ("观" * 81, "at most 80 characters"),
    ):
        try:
            create_note(db=db, client=client, content=bad)
        except ValueError as exc:
            assert expected in str(exc)
        else:
            raise AssertionError(f"expected ValueError for {bad!r}")

    # 正好 80 字是允许的，边界不能少一个
    ok = create_note(db=db, client=client, content="观" * 80)["data"]
    assert ok["note_id"] > 0
    assert db.query(KnowledgeNote).count() == 1


def test_mcp_create_note_requires_allowlist(tmp_path, monkeypatch):
    from invest_assistant.modules.basic.mcp.tools.knowledge_base import create_note

    monkeypatch.chdir(tmp_path)
    db = make_session()()

    try:
        create_note(db=db, client=_note_client(["knowledge_base.get_researcher_profile"]), content="一个观点")
    except PermissionError as exc:
        assert "not allowed" in str(exc)
    else:
        raise AssertionError("expected PermissionError")


def test_mcp_create_note_auto_matches_bound_entity_tags_while_staying_ungrouped(tmp_path, monkeypatch):
    from invest_assistant.modules.basic.mcp.tools.knowledge_base import create_note
    from invest_assistant.modules.basic.stock_master.models import Stock
    from invest_assistant.modules.knowledge_base import service as knowledge_service
    from invest_assistant.modules.knowledge_base.entity_notes import list_stock_notes, list_track_notes
    from invest_assistant.modules.knowledge_base.models import KnowledgeNote
    from invest_assistant.modules.market_radar.models import (
        Hotword,
        HotwordTagRelation,
        StockTagRelation,
        Tag,
        TrackTagRelation,
    )
    from invest_assistant.modules.stock_analysis.models import StockTrackRelation
    from invest_assistant.modules.track_discovery.models import Track

    monkeypatch.chdir(tmp_path)
    db = make_session()()

    stock = Stock(stock_code="688271", stock_name="联影医疗", exchange="SH", status="active")
    track = Track(name="医疗器械", status="active")
    hotword = Hotword(name="招采", status="active")
    db.add_all([stock, track, hotword])
    db.flush()

    stock_tag = Tag(name="联影医疗", source="test", status="active")
    track_tag = Tag(name="医疗器械", source="test", status="active")
    hotword_tag = Tag(name="招采", source="test", status="active")
    db.add_all([stock_tag, track_tag, hotword_tag])
    db.flush()

    db.add_all([
        StockTagRelation(stock_id=stock.id, tag_id=stock_tag.id, status="active"),
        TrackTagRelation(track_id=track.id, tag_id=track_tag.id, status="active"),
        HotwordTagRelation(hotword_id=hotword.id, tag_id=hotword_tag.id, status="active"),
        StockTrackRelation(stock_id=stock.id, track_id=track.id, status="active"),
    ])
    db.commit()

    result = create_note(db=db, client=_note_client(), content="联影医疗招采回暖，短期优先")
    note = db.get(KnowledgeNote, result["data"]["note_id"])
    read = knowledge_service.read_note(db, note)

    assert note.group_id is None
    assert note.note_type == "mcp"
    assert note.related_module == "codex"
    assert note.status == "active"
    assert [tag.name for tag in read.tags] == ["联影医疗"]
    assert read.tags_text == "#联影医疗"
    assert [item.id for item in list_stock_notes(db, stock.id)] == [note.id]
    assert list_track_notes(db, track.id) == []
