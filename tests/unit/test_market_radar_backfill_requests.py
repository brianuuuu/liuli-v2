from datetime import datetime, timezone

from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import sessionmaker

from invest_assistant.bootstrap.database import Base
from invest_assistant.modules.basic.job_center.models import JobRunRequest
from invest_assistant.modules.basic.stock_master.models import Stock
from invest_assistant.modules.market_radar.backfill_requests import BACKFILL_JOB_NAME, enqueue_tag_backfill
from invest_assistant.modules.market_radar.models import (
    AiTagSuggestion,
    Hotword,
    HotwordTagRelation,
    SourceItem,
    SourceTag,
    StockTagRelation,
    Tag,
    TrackTagRelation,
)
from invest_assistant.modules.market_radar.schemas import AiTagSuggestionApprove, HotwordCreate
from invest_assistant.modules.market_radar.service import (
    approve_ai_tag_suggestion,
    backfill_source_tags,
    create_hotword,
)
from invest_assistant.modules.stock_analysis.models import StockMaterial, StockPoolItem
from invest_assistant.modules.track_discovery.models import Track, TrackMaterial
from invest_assistant.shared.db_types import loads_json


def make_session():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False})

    import invest_assistant.modules.basic.auth.models  # noqa: F401
    import invest_assistant.modules.basic.ai_audit.models  # noqa: F401
    import invest_assistant.modules.basic.disclosure_library.models  # noqa: F401
    import invest_assistant.modules.basic.job_center.models  # noqa: F401
    import invest_assistant.modules.basic.report_library.models  # noqa: F401
    import invest_assistant.modules.basic.stock_master.models  # noqa: F401
    import invest_assistant.modules.basic.system_config.models  # noqa: F401
    import invest_assistant.modules.alert_center.models  # noqa: F401
    import invest_assistant.modules.knowledge_base.models  # noqa: F401
    import invest_assistant.modules.market_radar.models  # noqa: F401
    import invest_assistant.modules.portfolio.models  # noqa: F401
    import invest_assistant.modules.stock_analysis.models  # noqa: F401
    import invest_assistant.modules.track_discovery.models  # noqa: F401

    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def add_tag(db, name: str, tag_type: str | None = None) -> Tag:
    tag = Tag(name=name, source="ai", status="active")
    db.add(tag)
    if tag_type == "hotword":
        owner = Hotword(name=name)
        db.add(owner)
        db.flush()
        db.add(HotwordTagRelation(hotword_id=owner.id, tag_id=tag.id))
    elif tag_type == "stock":
        owner = Stock(stock_name=name, stock_code="300750")
        db.add(owner)
        db.flush()
        db.add(StockTagRelation(stock_id=owner.id, tag_id=tag.id))
    elif tag_type == "track":
        owner = Track(name=name)
        db.add(owner)
        db.flush()
        db.add(TrackTagRelation(track_id=owner.id, tag_id=tag.id))
    db.commit()
    db.refresh(tag)
    return tag


def run_request_params(db) -> list[dict]:
    requests = list(db.scalars(select(JobRunRequest).order_by(JobRunRequest.id.asc())))
    return [loads_json(item.params_json) for item in requests]


def test_enqueue_tag_backfill_merges_pending_requests_by_backfill_scope():
    SessionLocal = make_session()
    db = SessionLocal()
    try:
        tags = [add_tag(db, f"hotword-{index}", "hotword") for index in range(100)]

        for tag in tags:
            enqueue_tag_backfill(db, tag)
        enqueue_tag_backfill(db, tags[0])
        db.commit()

        requests = list(db.scalars(select(JobRunRequest)))
        params = loads_json(requests[0].params_json)
        assert len(requests) == 1
        assert requests[0].job_name == BACKFILL_JOB_NAME
        assert params["tag_type"] == "hotword"
        assert params["overwrite"] is False
        assert sorted(params["tag_ids"]) == sorted(tag.id for tag in tags)
        assert "tag_id" not in params
    finally:
        db.close()


def test_enqueue_tag_backfill_keeps_different_default_windows_separate():
    SessionLocal = make_session()
    db = SessionLocal()
    try:
        stock_tag = add_tag(db, "宁德时代", "stock")
        track_tag = add_tag(db, "AI算力", "track")
        hotword_tag = add_tag(db, "商业航天", "hotword")

        enqueue_tag_backfill(db, stock_tag)
        enqueue_tag_backfill(db, track_tag)
        enqueue_tag_backfill(db, hotword_tag)
        db.commit()

        params = run_request_params(db)
        assert len(params) == 3
        assert {item["tag_type"] for item in params} == {"stock", "track", "hotword"}
        assert all(item["tag_ids"] for item in params)
    finally:
        db.close()


def test_backfill_source_tags_limits_matching_to_tag_ids_and_keeps_tag_id_compatibility():
    SessionLocal = make_session()
    db = SessionLocal()
    try:
        gpu = add_tag(db, "GPU")
        robot = add_tag(db, "机器人")
        db.add(SourceItem(source_type="news", source_name="manual", title="GPU订单增长", content="GPU需求上升"))
        db.add(SourceItem(source_type="news", source_name="manual", title="机器人订单增长", content="机器人需求上升"))
        db.commit()

        tag_ids_result = backfill_source_tags(db, tag_ids=[gpu.id])
        matched_after_tag_ids = list(db.scalars(select(SourceTag.tag_id).order_by(SourceTag.tag_id.asc())))
        tag_id_result = backfill_source_tags(db, tag_id=robot.id)
        matched_after_tag_id = list(db.scalars(select(SourceTag.tag_id).order_by(SourceTag.tag_id.asc())))

        assert tag_ids_result.inserted_count == 1
        assert matched_after_tag_ids == [gpu.id]
        assert tag_id_result.inserted_count == 1
        assert matched_after_tag_id == [gpu.id, robot.id]
    finally:
        db.close()


def test_approve_ai_suggestion_new_hotword_enqueues_one_backfill_request():
    SessionLocal = make_session()
    db = SessionLocal()
    try:
        suggestion = AiTagSuggestion(suggested_text="商业航天", status="pending")
        db.add(suggestion)
        db.commit()
        db.refresh(suggestion)

        approve_ai_tag_suggestion(
            db,
            suggestion,
            AiTagSuggestionApprove(final_tag_name="商业航天", target_type="hotword", target_name="商业航天"),
        )

        requests = list(db.scalars(select(JobRunRequest)))
        params = loads_json(requests[0].params_json)
        assert len(requests) == 1
        assert params["tag_type"] == "hotword"
        assert len(params["tag_ids"]) == 1
    finally:
        db.close()


def test_approve_ai_suggestion_new_track_enqueues_one_backfill_request():
    SessionLocal = make_session()
    db = SessionLocal()
    try:
        suggestion = AiTagSuggestion(suggested_text="AI算力", status="pending")
        db.add(suggestion)
        db.commit()
        db.refresh(suggestion)

        approve_ai_tag_suggestion(
            db,
            suggestion,
            AiTagSuggestionApprove(final_tag_name="AI算力", target_type="track", target_name="AI算力"),
        )

        requests = list(db.scalars(select(JobRunRequest)))
        params = loads_json(requests[0].params_json)
        assert len(requests) == 1
        assert params["tag_type"] == "track"
        assert len(params["tag_ids"]) == 1
    finally:
        db.close()


def test_approve_ai_suggestion_existing_hotword_merges_backfill_request():
    SessionLocal = make_session()
    db = SessionLocal()
    try:
        hotword = create_hotword(db, HotwordCreate(name="商业航天", status="active"))
        suggestion = AiTagSuggestion(suggested_text="商业航天", status="pending")
        db.add(suggestion)
        db.commit()
        db.refresh(suggestion)

        approve_ai_tag_suggestion(
            db,
            suggestion,
            AiTagSuggestionApprove(final_tag_name="商业航天", target_type="hotword", target_id=int(hotword["id"])),
        )

        requests = list(db.scalars(select(JobRunRequest)))
        params = loads_json(requests[0].params_json)
        assert len(requests) == 1
        assert params["tag_type"] == "hotword"
        assert len(params["tag_ids"]) == 1
    finally:
        db.close()


def test_backfill_source_tags_batches_commits_clears_session_and_creates_materials():
    SessionLocal = make_session()
    db = SessionLocal()
    try:
        gpu = add_tag(db, "GPU")
        nvda = add_tag(db, "宁德时代")
        track = Track(name="AI算力", status="active")
        stock = Stock(symbol="300750.SZ", stock_code="300750", stock_name="宁德时代", market="SZ", status="active")
        db.add_all([track, stock])
        db.flush()
        db.add(StockPoolItem(stock_id=stock.id, status="core", source="manual"))
        db.add(TrackTagRelation(track_id=track.id, tag_id=gpu.id, source="manual", status="active"))
        db.add(StockTagRelation(stock_id=stock.id, tag_id=nvda.id, source="manual", status="active"))

        items = [
            SourceItem(source_type="news", source_name="manual", title=f"GPU需求上升-{idx}", content="宁德时代扩产")
            if idx % 2 == 0
            else SourceItem(source_type="news", source_name="manual", title=f"无关资讯-{idx}", content="常规播报")
            for idx in range(10)
        ]
        db.add_all(items)
        db.commit()

        select_count = 0

        def _count_select(_conn, _cursor, statement, *_args, **_kwargs):
            nonlocal select_count
            if statement.lstrip().upper().startswith("SELECT"):
                select_count += 1

        event.listen(db.bind, "before_cursor_execute", _count_select)
        try:
            result = backfill_source_tags(db, batch_size=4)
        finally:
            event.remove(db.bind, "before_cursor_execute", _count_select)

        assert result.processed_count == 10
        assert result.inserted_count == 10
        assert result.extra == {"track_material_inserted_count": 5}
        assert len(db.identity_map) == 0
        # 4 次初始化查询，每批至多 6 次查询和 1 次归属版本检查，不随条数线性放大。
        assert select_count <= 4 + 3 * 7

        source_tags = list(db.scalars(select(SourceTag)))
        track_materials = list(db.scalars(select(TrackMaterial)))
        stock_materials = list(db.scalars(select(StockMaterial)))
        assert len(source_tags) == 10
        assert len(track_materials) == 5
        assert len(stock_materials) == 5

        # 幂等重跑不应重复插入
        repeat = backfill_source_tags(db, batch_size=4)
        assert repeat.processed_count == 10
        assert repeat.inserted_count == 0
        assert repeat.extra == {"track_material_inserted_count": 0}
    finally:
        db.close()


def test_backfill_source_tags_overwrite_filters_and_existing_tag_material_backfill():
    SessionLocal = make_session()
    db = SessionLocal()
    try:
        gpu = add_tag(db, "GPU")
        t1 = datetime(2026, 1, 1, tzinfo=timezone.utc)
        t2 = datetime(2026, 2, 1, tzinfo=timezone.utc)
        old_item = SourceItem(
            source_type="news",
            source_name="manual",
            title="GPU旧新闻",
            content="GPU",
            publish_time=t1,
        )
        target_item = SourceItem(
            source_type="announcement",
            source_name="manual",
            title="GPU新公告",
            content="GPU",
            publish_time=t2,
        )
        db.add_all([old_item, target_item])
        db.flush()
        db.add(
            SourceTag(
                source_item_id=target_item.id,
                tag_id=gpu.id,
                trigger_text="old_trigger",
                confidence=0.6,
                extractor="ai",
            )
        )
        track = Track(name="算力芯片", status="active")
        db.add(track)
        db.flush()
        db.add(TrackTagRelation(track_id=track.id, tag_id=gpu.id, source="manual", status="active"))
        db.commit()

        # 已有 SourceTag 但尚无 TrackMaterial；overwrite=False 保持原打标并补齐赛道材料
        res_no_overwrite = backfill_source_tags(
            db,
            tag_ids=[gpu.id],
            source_type="announcement",
            start_time=datetime(2026, 1, 15, tzinfo=timezone.utc),
            overwrite=False,
            batch_size=1,
        )
        assert res_no_overwrite.processed_count == 1
        assert res_no_overwrite.inserted_count == 0
        assert res_no_overwrite.extra == {"track_material_inserted_count": 1}
        tag_row = db.scalar(select(SourceTag).where(SourceTag.source_item_id == target_item.id))
        assert tag_row is not None
        assert tag_row.extractor == "ai"
        assert tag_row.trigger_text == "old_trigger"

        # overwrite=True 覆盖已有打标属性，但不重复计入 inserted_count
        res_overwrite = backfill_source_tags(
            db,
            tag_ids=[gpu.id],
            source_type="announcement",
            overwrite=True,
            batch_size=1,
        )
        assert res_overwrite.processed_count == 1
        assert res_overwrite.inserted_count == 0
        tag_row_after = db.scalar(select(SourceTag).where(SourceTag.source_item_id == target_item.id))
        assert tag_row_after is not None
        assert tag_row_after.extractor == "rule"
        assert tag_row_after.trigger_text == "GPU"
        assert tag_row_after.confidence == 1.0

        # 无有效标签命中范围时快速返回准确处理条数
        empty_scope = backfill_source_tags(db, tag_ids=[999999], batch_size=1)
        assert empty_scope.processed_count == 2
        assert empty_scope.inserted_count == 0
        assert empty_scope.extra == {"track_material_inserted_count": 0}
    finally:
        db.close()


def test_backfill_source_tags_filtered_batches_include_null_publish_time_and_respect_batch_size():
    SessionLocal = make_session()
    db = SessionLocal()
    try:
        gpu = add_tag(db, "GPU", "hotword")
        recent_dt = datetime(2026, 2, 10, tzinfo=timezone.utc)
        old_dt = datetime(2025, 1, 1, tzinfo=timezone.utc)
        db.add_all(
            [
                SourceItem(source_type="news", source_name="manual", title="GPU-old", content="GPU", publish_time=old_dt),
                SourceItem(source_type="news", source_name="manual", title="GPU-1", content="GPU", publish_time=recent_dt),
                SourceItem(
                    source_type="news",
                    source_name="manual",
                    title="GPU-null-pub",
                    content="GPU",
                    publish_time=None,
                    created_at=recent_dt,
                ),
                SourceItem(source_type="announcement", source_name="manual", title="GPU-ann", content="GPU", publish_time=recent_dt),
                SourceItem(source_type="news", source_name="manual", title="GPU-2", content="GPU", publish_time=recent_dt),
            ]
        )
        db.commit()

        result = backfill_source_tags(
            db,
            tag_ids=[gpu.id],
            source_type="news",
            start_time=datetime(2026, 2, 1, tzinfo=timezone.utc),
            batch_size=2,
        )

        assert result.processed_count == 3
        assert result.inserted_count == 3
    finally:
        db.close()


def test_extract_tags_subbatches_large_limit(monkeypatch):
    from invest_assistant.modules.basic.system_config.service import set_runtime_state
    from invest_assistant.modules.market_radar import service as radar_service

    monkeypatch.setattr(radar_service, "DEFAULT_BACKFILL_SOURCE_TAGS_BATCH_SIZE", 2)
    SessionLocal = make_session()
    db = SessionLocal()
    try:
        add_tag(db, "GPU", "hotword")
        items = [
            SourceItem(source_type="news", source_name="manual", title=f"GPU-{idx}", content="GPU")
            for idx in range(5)
        ]
        db.add_all(items)
        db.commit()
        set_runtime_state(db, "job.market_radar.extract_tags", "source_item_last_id", "0", value_type="int")

        result = radar_service.extract_tags(db, batch_limit=5)

        assert result.processed_count == 5
        assert result.inserted_count == 5
        assert result.extra["new_cursor"] == items[-1].id
        assert result.extra["remaining_count"] == 0
    finally:
        db.close()
