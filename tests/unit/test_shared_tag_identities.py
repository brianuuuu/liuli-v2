from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier

import pytest
from pydantic import ValidationError
from sqlalchemy import create_engine, event, insert, select, text
from sqlalchemy.orm import Session, sessionmaker

from invest_assistant.bootstrap.database import Base
from invest_assistant.modules.alert_center.models import AlertRule
from invest_assistant.modules.alert_center.service import _heat_events, evaluate_rules
from invest_assistant.modules.basic.job_center.models import JobRunRequest
from invest_assistant.modules.basic.mcp.auth import McpClientConfig
from invest_assistant.modules.basic.mcp.tools import market_radar as mcp_radar, stock_analysis as mcp_stock
from invest_assistant.modules.basic.stock_master.models import Stock
from invest_assistant.modules.basic.stock_master.schemas import StockImportItem, StockUpdate
from invest_assistant.modules.basic.stock_master.service import sync_a_stock_basics, update_stock
from invest_assistant.modules.knowledge_base.entity_notes import list_track_notes
from invest_assistant.modules.knowledge_base.models import KnowledgeNote, KnowledgeNoteTagRelation
from invest_assistant.modules.market_radar import service as radar
from invest_assistant.modules.market_radar.backfill_requests import restore_materials
from invest_assistant.modules.market_radar.daily_report import build_daily_report_payload
from invest_assistant.modules.market_radar.models import (
    AiTagSuggestion, SourceItem, SourceTag, Tag, TagEdgeSnapshot, TagHeatSnapshot, TrackTagRelation,
)
from invest_assistant.modules.market_radar.schemas import (
    AiTagSuggestionApprove, HotwordCreate, HotwordUpdate, SourceItemCreate, TagBindingCreate, TagUpdate,
)
from invest_assistant.modules.market_radar.tag_identities import TagError
from invest_assistant.modules.stock_analysis.models import StockMaterial, StockPoolItem, StockTrendSnapshot
from invest_assistant.modules.stock_analysis.schemas import StockPoolCreate
from invest_assistant.modules.stock_analysis.service import (
    create_pending_stock_materials_for_source_items, create_pool_item, get_stock_detail, update_pool_item,
)
from invest_assistant.modules.track_discovery import service as tracks
from invest_assistant.modules.track_discovery.material_generation import create_pending_track_materials_for_source_items
from invest_assistant.modules.track_discovery.models import Track, TrackMaterial
from invest_assistant.modules.track_discovery.schemas import TrackCreate, TrackStatusChange, TrackUpdate
from invest_assistant.shared.db_types import loads_json
from invest_assistant.shared.time_utils import utc_now


@pytest.fixture
def db(tmp_path):
    engine = create_engine(f"sqlite:///{(tmp_path / 'tags.sqlite3').as_posix()}")
    Base.metadata.create_all(engine)
    try:
        with sessionmaker(engine, expire_on_commit=False, autoflush=False)() as session:
            yield session
    finally:
        engine.dispose()


def news(db, title):
    return radar.create_source_item(db, SourceItemCreate(source_type="news", source_name="test", title=title, content=title))


@pytest.mark.parametrize("model,field", [(StockUpdate, "stock_code"), (StockUpdate, "status"), (TrackUpdate, "status")])
def test_partial_updates_allow_omission_but_reject_explicit_null(model, field):
    assert model().model_dump(exclude_unset=True) == {}
    with pytest.raises(ValidationError):
        model(**{field: None})


def test_stock_sync_locks_before_one_stock_query_and_first_revision(db):
    restored = Stock(stock_code="600001", stock_name="旧", exchange="SSE", status="disabled")
    missing = Stock(stock_code="000001", stock_name="缺失", exchange="SZSE")
    foreign = Stock(stock_code="09988", stock_name="港股", exchange="HK")
    db.add_all([restored, missing, foreign])
    db.commit()
    sql = []
    event.listen(db.get_bind(), "before_cursor_execute", lambda conn, cur, stmt, *args: sql.append(stmt))
    result = sync_a_stock_basics(db, [
        StockImportItem(stock_code="600001", stock_name="新"),
        StockImportItem(stock_code="430001", stock_name="新增"),
        StockImportItem(stock_code="430001", stock_name="末条"),
    ])
    assert sql[0] == "BEGIN IMMEDIATE"
    assert sum("FROM stock " in stmt for stmt in sql) == 1
    assert (result.total, result.inserted, result.updated, result.disabled) == (2, 1, 1, 1)
    assert (restored.stock_name, restored.status, missing.status, foreign.status) == ("新", "active", "disabled", "active")
    assert db.scalar(select(Stock.stock_name).where(Stock.stock_code == "430001")) == "末条"
    assert radar.tag_revision(db)


def test_rename_outside_pool_requires_an_active_binding(db):
    stock = Stock(stock_code="600001", stock_name="原名")
    db.add(stock)
    db.commit()
    row = radar.bind_stock_tag(db, stock.id, TagBindingCreate(name="别名"))
    released = radar.disable_stock_tag_binding(db, row["id"])
    assert released["tag"]["types"] == [] and not released["tag"]["owners"]
    revision = radar.tag_revision(db)
    update_stock(db, stock, StockUpdate(stock_name="别名"))
    assert radar.list_stock_tag_bindings(db, stock.id)[0]["status"] == "archived"
    assert radar.tag_revision(db) == revision
    radar.restore_tag_binding(db, "stock", stock.id, row["id"])
    update_stock(db, stock, StockUpdate(stock_name="新名"))
    assert {r["tag"]["name"] for r in radar.list_stock_tag_bindings(db, stock.id)} == {"新名", "别名"}


@pytest.mark.parametrize("kind", ["track", "hotword"])
def test_suggestion_names_and_source_are_resolved_before_first_binding(db, kind):
    suggestion = AiTagSuggestion(suggested_text="机器人")
    db.add(suggestion)
    db.commit()
    radar.approve_ai_tag_suggestion(db, suggestion, AiTagSuggestionApprove(
        final_tag_name="  ", target_type=kind, target_name="  ",
    ))
    owner = db.scalars(select(radar.OWNERS[kind][2])).one()
    bindings = radar.bindings_by_owner(db, kind, [owner.id])[owner.id]
    assert len(bindings) == 1 and bindings[0]["source"] == bindings[0]["tag"]["source"] == "ai"
    assert owner.name == suggestion.final_tag_name == "机器人"
    assert db.query(JobRunRequest).count() == 1
    with pytest.raises(TagError) as exc:
        radar.reject_ai_tag_suggestion(db, suggestion)
    assert exc.value.status == 409


def test_stock_and_hotword_mcp_filter_before_limiting_but_management_keeps_history(db):
    stock = Stock(stock_code="000001", stock_name="标的")
    db.add_all([stock, Tag(name="B", status="disabled")])
    db.commit()
    hot = radar.create_hotword(db, HotwordCreate(name="Z"))
    radar.bind_stock_tag(db, stock.id, TagBindingCreate(name="Z"))
    for owner_id, bind, disable in [
        (stock.id, radar.bind_stock_tag, radar.disable_stock_tag_binding),
        (hot["id"], radar.bind_hotword_tag, radar.disable_hotword_tag_binding),
    ]:
        row = bind(db, owner_id, TagBindingCreate(name="A"))
        disable(db, row["id"])
        bind(db, owner_id, TagBindingCreate(name="B"))
    client = McpClientConfig(name="test", enabled=True, token="test",
                             allowed_tools=["stock_analysis.get_stock_profile", "market_radar.get_hotwords"])
    profile = mcp_stock.get_stock_profile(db=db, client=client, stock_id=stock.id, sections=["tags"], history_limit=1)
    hotwords = mcp_radar.get_hotwords(db=db, client=client)
    for rows in (profile["data"]["tags"], hotwords["items"][0]["tags"]):
        assert [r["tag"]["name"] for r in rows] == ["Z"]
    assert not profile["truncated"]
    assert len(get_stock_detail(db, stock.id, include_inactive_tags=True)["tags"]) == 3
    assert len(radar.list_hotwords_page(db, include_inactive_tags=True).items[0]["tags"]) == 3


def test_rankings_reject_unknown_windows_and_invalidate_on_archived_first_entry(db):
    stock = Stock(stock_code="600001", stock_name="甲公司")
    db.add(stock)
    db.commit()
    radar.bind_stock_tag(db, stock.id, TagBindingCreate(name=stock.stock_name))
    news(db, "甲公司动态")
    radar.aggregate_heat(db)
    with pytest.raises(TagError):
        radar.cached_latest_rankings(db, "stock", "invalid")
    assert ("stock", "invalid") not in radar._RANKINGS_CACHE
    assert len(radar.cached_latest_rankings(db, "stock", "7d")) == 1
    create_pool_item(db, StockPoolCreate(stock_id=stock.id, status="archived"))
    assert radar.cached_latest_rankings(db, "stock", "7d") == []
    assert len(radar.cached_latest_rankings(db, "all", "7d")) == 1


@pytest.mark.parametrize("kind,material,generate", [
    ("stock", StockMaterial, create_pending_stock_materials_for_source_items),
    ("track", TrackMaterial, create_pending_track_materials_for_source_items),
])
def test_material_worker_counts_only_new_rows_when_restore_commits_first(db, kind, material, generate):
    item_id = news(db, "两条归属")["id"]
    owners = []
    for name in ["甲", "乙"]:
        if kind == "stock":
            stock = Stock(stock_code=f"60000{len(owners)}", stock_name=name)
            db.add(stock)
            db.commit()
            create_pool_item(db, StockPoolCreate(stock_id=stock.id))
            owners.append(stock.id)
        else:
            owners.append(tracks.create_track(db, TrackCreate(name=name))["id"])
        tag_id = db.scalar(select(Tag.id).where(Tag.name == name))
        db.add(SourceTag(source_item_id=item_id, tag_id=tag_id))
        db.commit()

    # Worker 已选好同一批候选，在实际 INSERT 之前让另一连接先补齐第一条并审核。
    def restore_first(conn, cur, stmt, *args):
        if stmt.startswith(f"INSERT INTO {kind}_material"):
            with Session(db.get_bind()) as other:
                restore_materials(other, kind, owners[:1])
                other.scalars(select(material)).one().status = "confirmed"
                other.commit()

    event.listen(db.connection(), "before_cursor_execute", restore_first)
    assert generate(db, [item_id]) == 1
    db.commit()
    assert generate(db, [item_id]) == 0
    assert sorted(db.scalars(select(material.status))) == ["confirmed", "pending"]


def test_shared_name_is_idempotent_and_does_not_overwrite_research(db):
    stock = Stock(stock_code="000001", stock_name="机器人")
    db.add(stock)
    db.commit()
    pool = create_pool_item(db, StockPoolCreate(stock_id=stock.id, reason="原始研究"))
    assert radar.list_tags(db)[0]["types"] == ["stock"]
    track = tracks.create_track(db, TrackCreate(name="机器人", status="active", description="行业"))
    assert track["tag"]["types"] == ["stock", "track"]
    hotword = radar.create_hotword(db, HotwordCreate(name=" 机器人 ", description="事件"))
    tag = hotword["tags"][0]["tag"]
    assert tag["types"] == ["stock", "track", "hotword"]
    for kind in tag["types"]:
        assert radar.list_tags(db, kind) == [tag]
        assert radar.count_tags(db, kind) == 1
    assert "type" not in tag and "type" not in Tag.__table__.c
    assert not any(item["reused"] for item in (track, hotword, pool))
    repeated = [
        tracks.create_track(db, TrackCreate(name="机器人")),
        radar.create_hotword(db, HotwordCreate(name="机器人")),
        create_pool_item(db, StockPoolCreate(stock_id=stock.id)),
    ]
    assert all(item["reused"] for item in repeated)
    assert [item["id"] for item in repeated] == [track["id"], hotword["id"], pool["id"]]
    assert [item["description"] for item in repeated[:2]] == ["行业", "事件"]
    assert repeated[2]["reason"] == "原始研究"
    bound = radar.bind_track_tag(db, track["id"], TagBindingCreate(name="机器人"))
    assert bound["source"] == "system"
    assert db.query(JobRunRequest).count() == 1
    for payload in [TagUpdate(name="别名"), TagUpdate(status="archived")]:
        with pytest.raises(TagError, match="标的"):
            radar.update_tag(db, db.get(Tag, tag["id"]), payload)
    radar.disable_stock_tag_binding(db, radar.list_stock_tag_bindings(db, stock.id)[0]["id"])
    update_pool_item(db, pool["id"], StockPoolCreate(stock_id=stock.id, status="archived"))
    assert radar.list_tags(db)[0]["types"] == ["track", "hotword"]


def test_release_rename_restore_and_notes_follow_active_relations(db):
    first = tracks.create_track(db, TrackCreate(name="AI"))
    track_id = first["id"]
    alias = radar.bind_track_tag(db, track_id, TagBindingCreate(name="算力"))
    original = next(item for item in radar.list_track_tag_bindings(db, track_id) if item["tag"]["name"] == "AI")
    note = KnowledgeNote(title="记录", content="AI", note_type="manual")
    db.add(note)
    db.flush()
    for row in [original, alias]:
        db.add(KnowledgeNoteTagRelation(note_id=note.id, tag_id=row["tag"]["id"]))
    db.commit()
    assert radar.disable_track_tag_binding(db, original["id"])["tag"]["types"] == []
    assert len(list_track_notes(db, track_id)) == 1
    tracks.update_track(db, track_id, TrackUpdate(description="更新"))
    for state in ["archived", "active"]:
        tracks.change_track_status(db, track_id, TrackStatusChange(new_status=state))
    assert radar.list_track_tag_bindings(db, track_id)[0]["status"] == "archived"
    assert radar.bind_track_tag(db, track_id, TagBindingCreate(name=" ai "))["id"] == original["id"]
    renamed = tracks.update_track(db, track_id, TrackUpdate(name="新赛道"))
    assert renamed["tag"]["name"] == "新赛道"
    assert len(radar.list_tags(db, "track")) == 3
    radar.disable_track_tag_binding(db, original["id"])
    radar.disable_track_tag_binding(db, alias["id"])
    assert list_track_notes(db, track_id) == []
    second = tracks.create_track(db, TrackCreate(name="AI", status="archived"))
    with pytest.raises(TagError) as error:
        radar.bind_track_tag(db, track_id, TagBindingCreate(name="AI"))
    assert error.value.status == 409
    assert error.value.detail["owner"] == {"kind": "track", "id": second["id"], "name": "AI"}


@pytest.mark.parametrize("existing", [False, True])
def test_concurrent_cross_kind_identity(db, existing):
    if existing:
        db.add(Tag(name="AI", source="original"))
        db.commit()
    barrier = Barrier(2)
    session = sessionmaker(db.get_bind(), autoflush=False)
    def create(kind):
        with session() as writer:
            barrier.wait(timeout=10)
            if kind == "track":
                return tracks.create_track(writer, TrackCreate(name="AI"))["tag"]["id"]
            return radar.create_hotword(writer, HotwordCreate(name=" ai "))["tags"][0]["tag"]["id"]
    with ThreadPoolExecutor(max_workers=2) as pool:
        ids = list(pool.map(create, ["track", "hotword"]))
    tag, = radar.list_tags(db, "track")
    assert ids == [tag["id"], tag["id"]]
    assert tag["types"] == ["track", "hotword"]
    assert tag["source"] == ("original" if existing else "system")
    assert db.query(Tag).count() == 1


def test_concurrent_same_kind_claim_has_one_winner(db):
    ids = [tracks.create_track(db, TrackCreate(name=name))["id"] for name in ("甲", "乙")]
    session = sessionmaker(db.get_bind(), autoflush=False)
    barrier = Barrier(2)
    def claim(key):
        with session() as writer:
            barrier.wait(timeout=10)
            try:
                return radar.bind_track_tag(writer, key, TagBindingCreate(name="共享词"))["tag"]["owners"][0]["id"]
            except TagError as exc:
                assert exc.status == 409
                return exc.detail
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(claim, ids))
    winner, = [value for value in results if isinstance(value, int)]
    error, = [value for value in results if isinstance(value, dict)]
    assert error["owner"]["id"] == winner
    assert db.query(TrackTagRelation).filter_by(tag_id=error["tag_id"]).count() == 1


def test_conflict_rolls_back_pool_or_suggestion_including_requests(db):
    stocks = [Stock(stock_code=str(i), stock_name="同名") for i in (1, 2)]
    suggestion = AiTagSuggestion(suggested_text="同名")
    db.add_all([*stocks, suggestion])
    db.commit()
    create_pool_item(db, StockPoolCreate(stock_id=stocks[0].id))
    with pytest.raises(TagError):
        create_pool_item(db, StockPoolCreate(stock_id=stocks[1].id))
    assert db.query(StockPoolItem).count() == 1
    tracks.create_track(db, TrackCreate(name="同名"))
    before = [row.params_json for row in db.scalars(select(JobRunRequest))]
    with pytest.raises(TagError):
        radar.approve_ai_tag_suggestion(db, suggestion, AiTagSuggestionApprove(target_type="track", target_name="新建"))
    assert suggestion.status == "pending" and suggestion.final_tag_id is None
    assert db.query(Track).count() == db.query(Tag).count() == 1
    assert before == [row.params_json for row in db.scalars(select(JobRunRequest))]


def test_reuse_does_not_enable_global_tag(db):
    track = tracks.create_track(db, TrackCreate(name="AI"))
    tag = db.get(Tag, track["tag"]["id"])
    radar.update_tag(db, tag, TagUpdate(status="archived"))
    hotword = radar.create_hotword(db, HotwordCreate(name="ai"))
    assert hotword["tags"][0]["tag"]["status"] == "archived"
    assert news(db, "AI 1")["source_tags"] == []
    assert radar.list_tags(db)[0]["types"] == ["track", "hotword"]
    radar.update_tag(db, tag, TagUpdate(status="active"))
    assert len(news(db, "AI 2")["source_tags"]) == 1


def test_shared_tag_heat_graph_and_candidate_deletion(db):
    track = tracks.create_track(db, TrackCreate(name="AI"))
    tag_id = track["tag"]["id"]
    radar.create_hotword(db, HotwordCreate(name="AI"))
    radar.create_hotword(db, HotwordCreate(name="机器人"))
    note = KnowledgeNote(title="研究", content="AI", note_type="manual")
    db.add(note)
    db.flush()
    db.add(KnowledgeNoteTagRelation(note_id=note.id, tag_id=tag_id))
    db.commit()
    news(db, "机器人 AI")
    radar.aggregate_heat(db)
    radar.aggregate_edges(db)
    assert db.query(SourceTag).filter_by(tag_id=tag_id).count() == 1
    for kind in ("all", "track", "hotword"):
        row, = [item for item in radar.cached_latest_rankings(db, kind, "7d") if item["tag_id"] == tag_id]
        assert row["trigger_count"] == row["heat_score"] == 1
    assert radar.latest_rankings(db, "track", "24h") == []
    edge, = radar.graph_edges(db, "track_hotword", "7d")["edges"]
    assert edge["stock_tag"]["role"] == "track" and edge["related_tag"]["role"] == "hotword"
    assert edge["source_count"] == 1 and edge["stock_tag"]["id"] != edge["related_tag"]["id"]
    assert tracks.delete_candidate_track(db, track["id"])
    assert radar.cached_latest_rankings(db, "track", "7d") == []
    assert radar.graph_edges(db, "track_hotword", "7d")["edges"] == []
    assert db.query(TagEdgeSnapshot).count() == 3
    assert db.query(TagHeatSnapshot).filter_by(tag_id=tag_id).count() == 3
    assert db.query(KnowledgeNoteTagRelation).one().tag_id == tag_id
    assert db.query(SourceTag).filter_by(tag_id=tag_id).count() == 1
    assert news(db, "AI 进展")["source_tags"][0]["tag"]["types"] == ["hotword"]


def test_alerts_use_current_category_rank_and_reference_snapshot(db):
    a = tracks.create_track(db, TrackCreate(name="A"))
    b = tracks.create_track(db, TrackCreate(name="B"))
    radar.create_hotword(db, HotwordCreate(name="A"))
    c = radar.create_hotword(db, HotwordCreate(name="C"))
    keys = [a["tag"]["id"], b["tag"]["id"], c["tags"][0]["tag"]["id"]]
    now = utc_now()
    for days, order in [(1, [1, 0, 2]), (0, [2, 0, 1])]:
        for rank, idx in enumerate(order, 1):
            db.add(TagHeatSnapshot(tag_id=keys[idx], window_type="7d", stat_time=now - timedelta(days=days),
                                   trigger_count=4, source_count=4, heat_score=4, avg_count=4, rank_no=rank))
    db.commit()
    rule = AlertRule(name="赛道", rule_type="heat", target_type="track", target_id=keys[0],
                     condition_json='{"window":"7d", "min_rank_change":1}')
    assert radar.cached_latest_rankings(db, "all", "7d")[1]["rank_change"] == 0
    assert radar.cached_latest_rankings(db, "track", "7d")[0]["rank_change"] == 1
    assert "排名变化 +1" in _heat_events(db, [rule])[0].message
    tracks.change_track_status(db, a["id"], TrackStatusChange(new_status="archived"))
    assert _heat_events(db, [rule]) == []
    assert radar.list_tags(db, "track")[0]["types"] == ["track", "hotword"]
    radar.disable_track_tag_binding(db, radar.list_track_tag_bindings(db, a["id"])[0]["id"])
    rule.target_type = "hotword"
    rule.condition_json = '{"window":"7d"}'
    assert "排名变化 -1" in _heat_events(db, [rule])[0].message
    radar.update_tag(db, db.get(Tag, keys[0]), TagUpdate(status="disabled"))
    assert _heat_events(db, [rule]) == []


def test_pending_backfill_expands_and_existing_hits_supply_missing_materials(db):
    stock = Stock(stock_name="AI", stock_code="000001")
    db.add(stock)
    db.commit()
    radar.create_hotword(db, HotwordCreate(name="AI"))
    news(db, "AI 发布")
    def params():
        return loads_json(db.query(JobRunRequest).one().params_json)
    assert params()["tag_type"] == "hotword"
    start = params()["start_time"]
    tracks.create_track(db, TrackCreate(name="AI"))
    assert params()["tag_type"] == "track" and params()["start_time"] < start
    create_pool_item(db, StockPoolCreate(stock_id=stock.id))
    assert params()["tag_type"] == "stock" and "start_time" not in params()
    ids = params()["tag_ids"]
    assert radar.backfill_source_tags(db, tag_ids=ids).inserted_count == 0
    db.query(TrackMaterial).one().status = "confirmed"
    db.query(StockMaterial).one().status = "ignored"
    db.commit()
    radar.backfill_source_tags(db, tag_ids=ids)
    assert db.query(TrackMaterial).one().status == "confirmed"
    assert db.query(StockMaterial).one().status == "ignored"
    assert db.query(SourceTag).count() == 1


def test_shared_pair_produces_each_distinct_edge_and_a_single_report_body(db):
    stock = Stock(stock_name="AI", stock_code="000001")
    db.add(stock)
    db.commit()
    create_pool_item(db, StockPoolCreate(stock_id=stock.id))
    a = tracks.create_track(db, TrackCreate(name="AI"))
    b = tracks.create_track(db, TrackCreate(name="机器人"))
    radar.create_hotword(db, HotwordCreate(name="机器人"))
    news(db, "AI 机器人")
    radar.aggregate_edges(db)
    first, second = a["tag"]["id"], b["tag"]["id"]
    for kind in ["track", "hotword", "track_hotword"]:
        edge, = radar.graph_edges(db, kind, "7d")["edges"]
        assert (edge["stock_tag"]["id"], edge["related_tag"]["id"]) == (first, second)
        assert edge["source_count"] == 1
    report_date = db.scalar(select(SourceItem.created_at)).date()
    report = build_daily_report_payload(db, report_date)
    assert len(report["source_items"]) == 1
    assert {(row["tag_id"], row["tag_type"]) for row in report["hot_tags"]} == {
        (first, "stock"), (first, "track"), (second, "track"), (second, "hotword"),
    }
    tracks.change_track_status(db, a["id"], TrackStatusChange(new_status="archived"))
    radar.disable_track_tag_binding(db, radar.list_track_tag_bindings(db, b["id"])[0]["id"])
    assert [row["tag_type"] for row in build_daily_report_payload(db, report_date)["hot_tags"]] == ["stock", "hotword"]
    queries = []

    def record(_conn, _cursor, statement, *_):
        queries.append(statement)

    event.listen(db.get_bind(), "before_cursor_execute", record)
    try:
        edge, = radar.graph_edges(db, "hotword", "7d")["edges"]
    finally:
        event.remove(db.get_bind(), "before_cursor_execute", record)
    assert sum("UNION ALL" in sql for sql in queries) == 1
    assert edge["stock_tag"]["types"] == ["stock", "track"]
    assert "owners" not in edge["stock_tag"]
    assert radar.graph_edges(db, "track_hotword", "7d")["edges"] == []


def test_backfill_rechecks_before_next_batch_when_tag_is_disabled(db, monkeypatch):
    db.add_all([SourceItem(source_type="news", source_name="test", title="AI", content=str(i)) for i in range(2)])
    db.commit()
    tag_id = tracks.create_track(db, TrackCreate(name="AI"))["tag"]["id"]
    batches = radar._iter_source_item_batches

    def disable_between_batches(*args, **kwargs):
        iterator = batches(*args, **kwargs)
        yield next(iterator)
        radar.update_tag(db, db.get(Tag, tag_id), TagUpdate(status="archived"))
        yield from iterator

    monkeypatch.setattr(radar, "_iter_source_item_batches", disable_between_batches)
    radar.backfill_source_tags(db, tag_ids=[tag_id], batch_size=1)
    assert db.query(SourceTag).one().source_item_id == 1
    assert db.query(TrackMaterial).count() == 1


def test_tag_list_reads_all_roles_in_two_queries_and_keeps_unowned_matches(db):
    db.execute(insert(Tag), [{"name": f"未归属{i}"} for i in range(10920)])
    db.commit()
    tracks.create_track(db, TrackCreate(name="AI"))
    radar.create_hotword(db, HotwordCreate(name="AI"))
    queries = []

    def record(_conn, _cursor, statement, *_):
        queries.append(statement)

    event.listen(db.get_bind(), "before_cursor_execute", record)
    try:
        rows = radar.list_tags(db)
    finally:
        event.remove(db.get_bind(), "before_cursor_execute", record)
    assert len(rows) == 10921 and len(queries) == 2
    assert queries[1].count("UNION ALL") == 2 and " IN (" not in queries[1]
    queries.clear()
    event.listen(db.get_bind(), "before_cursor_execute", record)
    try:
        roles = radar.identities_by_tag(db, range(1, 10922))
    finally:
        event.remove(db.get_bind(), "before_cursor_execute", record)
    assert set(roles[10921]) == {"track", "hotword"}
    assert len(queries) > 1 and all(stmt.count("?") < 999 and " JOIN " not in stmt for stmt in queries)
    hit, = news(db, "未归属3")["source_tags"]
    assert hit["tag"]["types"] == []
    assert "owners" not in hit["tag"]
    radar.aggregate_heat(db)
    assert radar.latest_rankings(db, "all", "7d")[0]["tag_id"] == hit["tag_id"]
    assert radar.latest_rankings(db, "track", "7d") == []
    assert db.query(TrackMaterial).count() == 0


def test_first_pool_entry_backfills_already_bound_name_and_aliases_once(db):
    stock = Stock(stock_code="000001", stock_name="甲公司")
    suggestion = AiTagSuggestion(suggested_text="甲公司")
    db.add_all([stock, suggestion])
    db.commit()
    radar.approve_ai_tag_suggestion(db, suggestion, AiTagSuggestionApprove(target_type="stock", target_id=stock.id))
    alias = radar.bind_stock_tag(db, stock.id, TagBindingCreate(name="甲别名"))
    removed = radar.bind_stock_tag(db, stock.id, TagBindingCreate(name="已解除"))
    radar.disable_stock_tag_binding(db, removed["id"])
    items = [news(db, title) for title in ("甲公司动态", "甲别名消息", "已解除新闻")]
    old = db.query(JobRunRequest).one()
    with Session(db.get_bind(), autoflush=False) as worker:
        radar.backfill_source_tags(worker, tag_ids=loads_json(old.params_json)["tag_ids"])
    assert db.query(StockMaterial).count() == 0
    old.status = "success"
    db.commit()

    create_pool_item(db, StockPoolCreate(stock_id=stock.id))
    request = db.query(JobRunRequest).filter_by(status="pending").one()
    params = loads_json(request.params_json)
    assert params["tag_type"] == "stock" and "start_time" not in params
    assert set(params["tag_ids"]) == {suggestion.final_tag_id, alias["tag"]["id"]}
    with Session(db.get_bind(), autoflush=False) as worker:
        assert radar.backfill_source_tags(worker, tag_ids=params["tag_ids"]).inserted_count == 0
    assert set(db.scalars(select(StockMaterial.material_id))) == {item["id"] for item in items[:2]}
    request.status = "success"
    db.commit()
    create_pool_item(db, StockPoolCreate(stock_id=stock.id))
    assert not db.query(JobRunRequest).filter_by(status="pending").count()


def test_restore_uses_original_relation_after_name_reuse_and_checks_owner(db):
    a = tracks.create_track(db, TrackCreate(name="赛道甲"))["id"]
    b = tracks.create_track(db, TrackCreate(name="赛道乙"))["id"]
    row = radar.bind_track_tag(db, a, TagBindingCreate(name="AI", source="ai"))
    radar.disable_track_tag_binding(db, row["id"])
    tag_id = row["tag"]["id"]
    radar.update_tag(db, db.get(Tag, tag_id), TagUpdate(name="人工智能"))
    replacement = radar.create_hotword(db, HotwordCreate(name="AI"))
    assert replacement["tags"][0]["tag"]["id"] != tag_id
    with pytest.raises(TagError) as missing:
        radar.restore_tag_binding(db, "track", b, row["id"])
    assert missing.value.status == 404
    taken = radar.bind_track_tag(db, b, TagBindingCreate(name="人工智能"))
    with pytest.raises(TagError) as conflict:
        radar.restore_tag_binding(db, "track", a, row["id"])
    assert conflict.value.status == 409 and conflict.value.detail["owner"]["id"] == b
    radar.disable_track_tag_binding(db, taken["id"])
    restored = radar.restore_tag_binding(db, "track", a, row["id"])
    assert restored["id"] == row["id"] and restored["source"] == "ai"
    assert restored["tag"]["id"] == tag_id and restored["tag"]["name"] == "人工智能"
    assert len(radar.list_track_tag_bindings(db, a)) == 2


def test_single_hit_heat_alert_and_trend_rank_use_distinct_thresholds(db):
    a, b, c = [tracks.create_track(db, TrackCreate(name=name))["tag"]["id"] for name in ("甲", "乙", "丙")]
    radar.create_hotword(db, HotwordCreate(name="丙"))
    now = utc_now()
    for rank, tag_id in enumerate([a, b, c], 1):
        db.add(TagHeatSnapshot(tag_id=tag_id, stat_time=now, window_type="24h", trigger_count=1 if rank == 1 else 2,
                               heat_score=1.5 - 0.1 * rank, rank_no=rank))
    db.commit()
    rule = AlertRule(name="一次即报", target_type="track", target_id=a, rule_type="heat",
                     condition_json='{"window":"24h","min_heat":1,"min_trigger_count":1}')
    alert, = _heat_events(db, [rule])
    assert "命中 1 次" in alert.message and "排名" not in alert.message
    db.add(AlertRule(name=rule.name, target_type="track", target_id=a, rule_type="heat", condition_json=rule.condition_json))
    db.commit()
    assert evaluate_rules(db).inserted_count == 1
    assert evaluate_rules(db).inserted_count == 0
    for condition in ['{"min_heat":2}', '{"min_trigger_count":2}', '{"min_rank_change":0}']:
        rule.condition_json = condition
        assert _heat_events(db, [rule]) == []
    assert radar.tag_trend_points(db, a, "24h")[-1]["rank_no"] is None
    for kind, rank in [("all", 2), ("track", 2), ("hotword", 1)]:
        rows = radar.cached_latest_rankings(db, kind, "24h")
        assert rows[-1]["rank_no"] == radar.tag_trend_points(db, c, "24h", kind)[-1]["rank_no"] == rank
        assert "owners" not in rows[-1]["tag"]
    radar.update_tag(db, db.get(Tag, b), TagUpdate(status="disabled"))
    assert radar.tag_trend_points(db, c, "24h", "track")[-1]["rank_no"] == 1
    assert db.scalar(select(TagHeatSnapshot.rank_no).where(TagHeatSnapshot.tag_id == c)) == 3
    db.add(TagHeatSnapshot(tag_id=c, stat_time=now + timedelta(minutes=10), window_type="24h", trigger_count=3, rank_no=1))
    db.commit()
    rule.condition_json = "{}"
    assert _heat_events(db, [rule]) == []
    radar.update_tag(db, db.get(Tag, b), TagUpdate(status="active"))
    assert radar.tag_trend_points(db, b, "24h")[-1]["rank_no"] is None


def test_hotword_edit_restore_and_conflict_do_not_overwrite_bindings(db):
    hot = radar.create_hotword(db, HotwordCreate(name="旧词", status="archived", description="说明"))
    other = radar.create_hotword(db, HotwordCreate(name="其他"))
    assert radar.create_hotword(db, HotwordCreate(name="旧词"))["status"] == "archived"
    news(db, "旧词新闻")
    radar.aggregate_heat(db)
    assert radar.cached_latest_rankings(db, "hotword", "7d") == []
    radar.update_hotword(db, hot["id"], HotwordUpdate(status="active"))
    assert len(radar.cached_latest_rankings(db, "hotword", "7d")) == 1
    radar.bind_hotword_tag(db, other["id"], TagBindingCreate(name="占用"))
    with pytest.raises(TagError) as conflict:
        radar.update_hotword(db, hot["id"], HotwordUpdate(name="占用", status="archived"))
    assert conflict.value.status == 409
    edited = radar.update_hotword(db, hot["id"], HotwordUpdate(name="新词"))
    assert edited["status"] == "active" and edited["description"] == "说明"
    assert {item["tag"]["name"] for item in edited["tags"]} == {"旧词", "新词"}
    for item in edited["tags"]:
        radar.disable_hotword_tag_binding(db, item["id"])
    for status in ["archived", "active"]:
        edited = radar.update_hotword(db, hot["id"], HotwordUpdate(status=status))
        assert all(item["status"] == "archived" for item in edited["tags"])


def test_ranking_revision_ignores_metadata_edits_and_unchanged_stock_sync(db):
    stock = Stock(stock_name="测试", stock_code="600001", exchange="SSE")
    db.add(stock)
    db.commit()
    create_pool_item(db, StockPoolCreate(stock_id=stock.id))
    track = tracks.create_track(db, TrackCreate(name="测试", current_view="判断", confidence_level="high",
                                                market_phase="start", industry_phase="expansion"))
    hot = radar.create_hotword(db, HotwordCreate(name="测试"))
    revision = radar.tag_revision(db)
    edited = tracks.update_track(db, track["id"], TrackUpdate(name="测试", description="仅修改说明", status="active"))
    for field in ("current_view", "confidence_level", "market_phase", "industry_phase"):
        assert edited[field] == track[field]
    radar.update_hotword(db, hot["id"], HotwordUpdate(description="说明"))
    update_stock(db, stock, StockUpdate(name_pinyin="ceshi"))
    sync_a_stock_basics(db, [StockImportItem(stock_name="测试", stock_code="600001", exchange="SSE")])
    assert radar.tag_revision(db) == revision
    update_stock(db, stock, StockUpdate(status="disabled"))
    assert radar.tag_revision(db) != revision


def test_empty_heat_cycle_replaces_current_rankings_and_alerts_without_losing_history(db):
    track = tracks.create_track(db, TrackCreate(name="创新药"))
    tag_id = track["tag"]["id"]
    news(db, "创新药新闻")
    news(db, "创新药公告")
    now = utc_now()
    radar.aggregate_heat(db, now=now)
    rules = [AlertRule(id=i, name=w, target_type="track", target_id=tag_id, rule_type="heat",
                       condition_json='{"window":"' + w + '"}') for i, w in enumerate(radar.WINDOWS, 1)]
    assert len(_heat_events(db, rules)) == 3
    assert radar.cached_latest_rankings(db, "track", "24h")[0]["tag_id"] == tag_id
    radar.aggregate_heat(db, now=now + timedelta(hours=36))
    assert radar.cached_latest_rankings(db, "track", "24h") == []
    assert [e.rule_id for e in _heat_events(db, rules)] == [2, 3]
    assert radar.tag_trend_points(db, tag_id, "24h", "track")[-1]["rank_no"] is None
    dashboard = tracks.get_dashboard(db)
    assert dashboard["focus_tracks"][0]["current_heat"] == 0  # 24h
    assert dashboard["heat_rankings"][0]["current_heat"] == 2  # 7d
    radar.aggregate_heat(db, now=now + timedelta(days=31))
    assert _heat_events(db, rules) == []
    assert all(not radar.latest_rankings(db, "all", w) for w in radar.WINDOWS)
    assert tracks.get_dashboard(db)["heat_rankings"][0]["current_heat"] == 0
    assert tracks.get_track_detail(db, track["id"])["summary"]["latest_heat_score"] is None
    assert db.query(TagHeatSnapshot).count() == 5


def test_heat_alerts_batch_only_target_ranks_and_skip_open_events(db, monkeypatch):
    ids = [tracks.create_track(db, TrackCreate(name=label))["tag"]["id"] for label in ("甲", "乙", "丙")]
    now = utc_now()
    for days, order in [(1, ids[::-1]), (0, ids)]:
        for rank, tag_id in enumerate(order, 1):
            db.add(TagHeatSnapshot(tag_id=tag_id, stat_time=now - timedelta(days=days), window_type="7d",
                                   trigger_count=2, heat_score=3, rank_no=rank))
    db.commit()
    rules = [AlertRule(id=i, name="热度", rule_type="heat", target_type="track", target_id=tag_id,
                       condition_json='{"window":"7d"}') for i, tag_id in enumerate(ids[1:], 1)]
    monkeypatch.setattr(radar, "tag_payloads", lambda *_args, **_kwargs: pytest.fail("预警不应装配整榜标签"))
    events = _heat_events(db, rules)
    assert "赛道排名 2，排名变化 +0" in events[0].message
    assert "赛道排名 3，排名变化 -2" in events[1].message
    db.add_all(rules)
    db.flush()
    db.add(events[0])
    db.commit()
    assert [e.rule_id for e in _heat_events(db, rules)] == [2]


@pytest.mark.parametrize("edit", [True, False])
def test_restore_uses_existing_hits_only_for_active_bindings_and_preserves_decisions(db, edit):
    stock = Stock(stock_code="000009", stock_name="甲公司")
    db.add(stock)
    db.commit()
    pool = create_pool_item(db, StockPoolCreate(stock_id=stock.id))
    track = tracks.create_track(db, TrackCreate(name=stock.stock_name))
    original = news(db, "甲公司旧闻")["id"]
    db.query(TrackMaterial).one().status = "confirmed"
    db.query(StockMaterial).one().status = "ignored"
    db.commit()
    update_pool_item(db, pool["id"], StockPoolCreate(stock_id=stock.id, status="archived"))
    tracks.change_track_status(db, track["id"], TrackStatusChange(new_status="archived"))
    for name in ("甲别名", "解除词"):
        stock_binding = radar.bind_stock_tag(db, stock.id, TagBindingCreate(name=name))
        track_binding = radar.bind_track_tag(db, track["id"], TagBindingCreate(name=name))
    recent = news(db, "甲公司甲别名")["id"]
    old = news(db, "甲别名旧闻")["id"]
    db.get(SourceItem, old).publish_time = utc_now() - timedelta(days=370)
    db.commit()
    news(db, "解除词资讯")
    radar.backfill_source_tags(db)
    radar.disable_stock_tag_binding(db, stock_binding["id"])
    radar.disable_track_tag_binding(db, track_binding["id"])
    assert db.query(TrackMaterial).count() == db.query(StockMaterial).count() == 1
    requests = db.query(JobRunRequest).count()
    if edit:
        tracks.update_track(db, track["id"], TrackUpdate(status="active"))
    else:
        tracks.change_track_status(db, track["id"], TrackStatusChange(new_status="active"))
    update_pool_item(db, pool["id"], StockPoolCreate(stock_id=stock.id))
    assert dict(db.execute(select(TrackMaterial.material_id, TrackMaterial.status)).all()) == {
        original: "confirmed", recent: "pending"}
    assert dict(db.execute(select(StockMaterial.material_id, StockMaterial.status)).all()) == {
        original: "ignored", recent: "pending", old: "pending"}
    assert db.query(JobRunRequest).count() == requests


def test_track_detail_prefers_normalized_name_and_returns_full_bindings_on_request(db):
    radar.create_hotword(db, HotwordCreate(name="ai"))
    track = tracks.create_track(db, TrackCreate(name="AI"))
    alias = radar.bind_track_tag(db, track["id"], TagBindingCreate(name="A"))
    assert tracks.get_track_detail(db, track["id"])["track"]["tag"]["name"] == "ai"
    radar.disable_track_tag_binding(db, alias["id"])
    tracks.update_track(db, track["id"], TrackUpdate(name="大模型"))
    full = tracks.get_track_detail(db, track["id"], include_inactive_tags=True)
    assert [(row["tag"]["name"], row["status"]) for row in full["tags"]] == [
        ("A", "archived"), ("ai", "active"), ("大模型", "active")]
    assert full["summary"]["tag_count"] == 2
    assert len(tracks.get_track_detail(db, track["id"])["tags"]) == 2


def test_delete_candidate_keeps_referencing_stock_trend_and_research(db):
    db.execute(text("PRAGMA foreign_keys=ON"))
    assert db.scalar(text("PRAGMA foreign_keys")) == 1
    stock = Stock(stock_name="甲", stock_code="000001")
    db.add(stock)
    db.commit()
    track = tracks.create_track(db, TrackCreate(name="AI"))
    trend = StockTrendSnapshot(stock_id=stock.id, track_id=track["id"], main_track="AI", trend_level="A",
                               research_date=utc_now().date(), core_logic="研究结论")
    db.add(trend)
    db.commit()
    assert tracks.delete_candidate_track(db, track["id"])
    db.refresh(trend)
    assert trend.track_id is None and trend.main_track == "AI" and trend.core_logic == "研究结论"
