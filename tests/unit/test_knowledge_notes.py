from pathlib import Path
from uuid import uuid4

from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import sessionmaker

import invest_assistant.modules.basic.stock_master.models  # noqa: F401
import invest_assistant.modules.track_discovery.models  # noqa: F401
from invest_assistant.bootstrap.database import Base
from invest_assistant.modules.basic.stock_master.models import Stock
from invest_assistant.modules.knowledge_base.entity_notes import list_stock_notes, list_track_notes
from invest_assistant.modules.knowledge_base.models import KnowledgeNote, KnowledgeNoteTagRelation
from invest_assistant.modules.knowledge_base.schemas import KnowledgeNoteCreate, KnowledgeNoteGroupCreate
from invest_assistant.modules.knowledge_base import service
from invest_assistant.modules.market_radar.models import (
    Hotword,
    HotwordTagRelation,
    StockTagRelation,
    Tag,
    TrackTagRelation,
)
from invest_assistant.modules.stock_analysis.models import StockTrackRelation
from invest_assistant.modules.track_discovery.models import Track


TEST_DB_ROOT = Path("var/cache/test-knowledge-notes")


def make_session(name: str):
    TEST_DB_ROOT.mkdir(parents=True, exist_ok=True)
    db_path = TEST_DB_ROOT / f"{name}-{uuid4()}.sqlite3"
    engine = create_engine(f"sqlite:///{db_path.as_posix()}", connect_args={"check_same_thread": False})
    Base.metadata.create_all(bind=engine)
    service.ensure_knowledge_base_schema(engine)
    return sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False), engine


def add_tag(db, name: str) -> Tag:
    tag = Tag(name=name, type="track", source="test", status="active")
    db.add(tag)
    db.commit()
    db.refresh(tag)
    return tag


def test_create_note_with_group_and_existing_tags():
    SessionLocal, _ = make_session("create")
    db = SessionLocal()
    try:
        group = service.create_note_group(db, KnowledgeNoteGroupCreate(name="复盘", sort_order=10))
        ai = add_tag(db, "AI")
        compute = add_tag(db, "算力")

        note = service.create_note(
            db,
            KnowledgeNoteCreate(
                title="算力订单复盘",
                content="订单还需要验证交付节奏",
                note_type="review",
                group_id=group.id,
                tag_ids=[ai.id, compute.id],
            ),
        )

        page = service.list_notes(db, limit=20, offset=0)

        assert note.group_id == group.id
        assert page.total == 1
        assert page.has_more is False
        assert page.items[0].group is not None
        assert page.items[0].group.name == "复盘"
        assert [tag.name for tag in page.items[0].tags] == ["AI", "算力"]
    finally:
        db.close()


def test_notes_page_supports_pagination_and_filters():
    SessionLocal, _ = make_session("filters")
    db = SessionLocal()
    try:
        review = service.create_note_group(db, KnowledgeNoteGroupCreate(name="复盘"))
        principle = service.create_note_group(db, KnowledgeNoteGroupCreate(name="原则"))
        ai = add_tag(db, "AI")
        pharma = add_tag(db, "创新药")

        service.create_note(db, KnowledgeNoteCreate(title="算力复盘", content="AI 订单验证", note_type="review", group_id=review.id, tag_ids=[ai.id]))
        service.create_note(db, KnowledgeNoteCreate(title="药企复盘", content="创新药 管线", note_type="review", group_id=review.id, tag_ids=[pharma.id]))
        service.create_note(db, KnowledgeNoteCreate(title="原则", content="先验证持续性", note_type="principle", group_id=principle.id, tag_ids=[ai.id]))

        first_page = service.list_notes(db, limit=2, offset=0)
        second_page = service.list_notes(db, limit=2, offset=2)
        ai_page = service.list_notes(db, tag_id=ai.id, limit=20, offset=0)
        review_page = service.list_notes(db, group_id=review.id, limit=20, offset=0)
        query_page = service.list_notes(db, q="管线", limit=20, offset=0)

        assert first_page.total == 3
        assert first_page.has_more is True
        assert len(first_page.items) == 2
        assert second_page.has_more is False
        assert [item.title for item in ai_page.items] == ["原则", "算力复盘"]
        assert [item.title for item in review_page.items] == ["药企复盘", "算力复盘"]
        assert [item.title for item in query_page.items] == ["药企复盘"]
    finally:
        db.close()


def test_update_note_replaces_tag_relations_and_status_actions_are_soft():
    SessionLocal, _ = make_session("update")
    db = SessionLocal()
    try:
        ai = add_tag(db, "AI")
        robot = add_tag(db, "机器人")
        note = service.create_note(db, KnowledgeNoteCreate(title="旧标题", content="旧正文", note_type="review", tag_ids=[ai.id]))

        updated = service.update_note(
            db,
            note,
            KnowledgeNoteCreate(title="新标题", content="新正文", note_type="principle", tag_ids=[robot.id]),
        )
        archived = service.archive_note(db, updated)
        assert archived.status == "archived"
        deleted = service.delete_note(db, archived)
        assert deleted.status == "deleted"
        restored = service.restore_note(db, deleted)
        relations = list(db.scalars(select(KnowledgeNoteTagRelation).where(KnowledgeNoteTagRelation.note_id == note.id)))

        assert updated.title == "新标题"
        assert updated.note_type == "principle"
        assert [relation.tag_id for relation in relations] == [robot.id]
        assert restored.status == "active"
        assert db.get(KnowledgeNote, note.id) is not None
    finally:
        db.close()


def test_create_note_rejects_missing_tag_without_creating_note():
    SessionLocal, _ = make_session("missing-tag")
    db = SessionLocal()
    try:
        try:
            service.create_note(db, KnowledgeNoteCreate(title="无效标签", content="不应保存", note_type="review", tag_ids=[999]))
        except ValueError as exc:
            assert "tag not found or inactive" in str(exc)
        else:
            raise AssertionError("missing tag should raise ValueError")

        assert db.scalar(select(KnowledgeNote)) is None
    finally:
        db.close()


def test_archiving_group_keeps_note_membership():
    """归档分组不再把成员笔记打回未分组。

    未分组现在是收件箱（笔记页未分组页签 + 待办笔记子模块），旧行为会让一次归档把整组
    历史笔记倒灌进待办；而且置 NULL 不可逆，分组恢复回来笔记也回不去。
    """
    SessionLocal, _ = make_session("archive-group")
    db = SessionLocal()
    try:
        group = service.create_note_group(db, KnowledgeNoteGroupCreate(name="错误案例"))
        note = service.create_note(db, KnowledgeNoteCreate(title="错误复盘", content="把事件当趋势", note_type="mistake", group_id=group.id))

        archived_group = service.archive_note_group(db, group)
        db.refresh(note)

        assert archived_group.status == "archived"
        assert note.group_id == group.id
        # 归档组的笔记不该出现在收件箱里
        assert [item.id for item in service.list_notes(db, ungrouped=True).items] == []
    finally:
        db.close()


def test_list_notes_ungrouped_is_separate_from_no_group_filter():
    """ungrouped 必须是独立参数：group_id=None 的语义是"不过滤"，表达不了"未分组"。"""
    SessionLocal, _ = make_session("ungrouped-filter")
    db = SessionLocal()
    try:
        group = service.create_note_group(db, KnowledgeNoteGroupCreate(name="投资"))
        grouped = service.create_note(db, KnowledgeNoteCreate(content="已归档到投资组", group_id=group.id))
        inbox_manual = service.create_note(db, KnowledgeNoteCreate(content="随手记的想法"))
        inbox_mcp = service.create_note(db, KnowledgeNoteCreate(content="模型写进来的观点", note_type="mcp"))

        every = service.list_notes(db)
        assert {item.id for item in every.items} == {grouped.id, inbox_manual.id, inbox_mcp.id}

        inbox = service.list_notes(db, ungrouped=True)
        assert {item.id for item in inbox.items} == {inbox_manual.id, inbox_mcp.id}
        assert inbox.total == 2

        # 待办只看 MCP 写进来的那部分，自己随手记的在笔记页整理
        todo = service.list_notes(db, ungrouped=True, note_type="mcp")
        assert [item.id for item in todo.items] == [inbox_mcp.id]
    finally:
        db.close()


def test_ensure_knowledge_base_schema_adds_missing_note_columns_to_existing_sqlite_table():
    TEST_DB_ROOT.mkdir(parents=True, exist_ok=True)
    db_path = TEST_DB_ROOT / f"ensure-{uuid4()}.sqlite3"
    engine = create_engine(f"sqlite:///{db_path.as_posix()}", connect_args={"check_same_thread": False})
    with engine.begin() as conn:
        conn.execute(text("CREATE TABLE knowledge_note (id INTEGER PRIMARY KEY, content TEXT NOT NULL, note_type VARCHAR(64) NOT NULL)"))

    service.ensure_knowledge_base_schema(engine)

    with engine.begin() as conn:
        columns = {row[1] for row in conn.execute(text("PRAGMA table_info(knowledge_note)")).all()}
        tables = {row[0] for row in conn.execute(text("SELECT name FROM sqlite_master WHERE type='table'")).all()}

    assert {
        "title",
        "content",
        "note_type",
        "group_id",
        "related_module",
        "related_id",
        "tags",
        "status",
        "created_at",
        "updated_at",
    }.issubset(columns)
    assert "knowledge_note_group" in tables
    assert "knowledge_note_tag_relation" in tables

    Tag.__table__.create(bind=engine, checkfirst=True)
    StockTagRelation.__table__.create(bind=engine, checkfirst=True)
    TrackTagRelation.__table__.create(bind=engine, checkfirst=True)
    SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)
    db = SessionLocal()
    try:
        note = service.create_note(db, KnowledgeNoteCreate(content="迁移后保存", note_type="review"))
        assert note.title == "迁移后保存"
    finally:
        db.close()


def test_create_note_auto_matches_bound_stock_and_track_tags_and_merges_manual_tags():
    SessionLocal, _ = make_session("auto-match")
    db = SessionLocal()
    try:
        stock = Stock(stock_code="688271", stock_name="联影医疗", exchange="SH", status="active")
        track = Track(name="算力电源", status="active")
        linked_track = Track(name="医疗器械", status="active")
        hotword = Hotword(name="招采", status="active")
        db.add_all([stock, track, linked_track, hotword])
        db.flush()

        stock_tag = Tag(name="联影医疗", type="stock", source="test", status="active")
        track_tag = Tag(name="算力电源", type="track", source="test", status="active")
        linked_track_tag = Tag(name="医疗器械", type="track", source="test", status="active")
        hotword_tag = Tag(name="招采", type="hotword", source="test", status="active")
        unbound_tag = Tag(name="回暖", type=None, source="test", status="active")
        inactive_tag = Tag(name="停用标的", type="stock", source="test", status="inactive")
        inactive_rel_tag = Tag(name="解绑标的", type="stock", source="test", status="active")
        manual_tag = Tag(name="复盘方法", type=None, source="test", status="active")
        db.add_all([stock_tag, track_tag, linked_track_tag, hotword_tag, unbound_tag, inactive_tag, inactive_rel_tag, manual_tag])
        db.flush()

        db.add_all([
            StockTagRelation(stock_id=stock.id, tag_id=stock_tag.id, status="active"),
            StockTagRelation(stock_id=stock.id, tag_id=inactive_tag.id, status="active"),
            StockTagRelation(stock_id=stock.id, tag_id=inactive_rel_tag.id, status="inactive"),
            TrackTagRelation(track_id=track.id, tag_id=track_tag.id, status="active"),
            TrackTagRelation(track_id=linked_track.id, tag_id=linked_track_tag.id, status="active"),
            HotwordTagRelation(hotword_id=hotword.id, tag_id=hotword_tag.id, status="active"),
            StockTrackRelation(stock_id=stock.id, track_id=linked_track.id, status="active"),
        ])
        db.commit()

        note = service.create_note(
            db,
            KnowledgeNoteCreate(
                title="联影医疗跟踪",
                content="招采回暖，同步看算力电源；停用标的与解绑标的不应命中",
                note_type="review",
                tag_ids=[manual_tag.id, stock_tag.id],
            ),
        )
        read = service.read_note(db, note)

        assert [tag.name for tag in read.tags] == ["复盘方法", "联影医疗", "算力电源"]
        assert read.tags_text == "#复盘方法 #联影医疗 #算力电源"
        assert [item.id for item in list_stock_notes(db, stock.id)] == [note.id]
        assert [item.id for item in list_track_notes(db, track.id)] == [note.id]
        # 只关联命中的标签本身，不经 stock_track_relation 级联到未提及的赛道
        assert list_track_notes(db, linked_track.id) == []
    finally:
        db.close()


def test_create_note_ascii_tag_uses_non_alnum_boundaries_and_is_case_insensitive():
    SessionLocal, _ = make_session("ascii-boundary")
    db = SessionLocal()
    try:
        track = Track(name="AIDC", status="active")
        db.add(track)
        db.flush()

        ai_tag = Tag(name="AI", type="track", source="test", status="active")
        aidc_tag = Tag(name="AIDC", type="track", source="test", status="active")
        db.add_all([ai_tag, aidc_tag])
        db.flush()

        db.add_all([
            TrackTagRelation(track_id=track.id, tag_id=ai_tag.id, status="active"),
            TrackTagRelation(track_id=track.id, tag_id=aidc_tag.id, status="active"),
        ])
        db.commit()

        no_match = service.create_note(db, KnowledgeNoteCreate(content="daily main trend review"))
        matched = service.create_note(db, KnowledgeNoteCreate(content="国内aidc需求共振，AI算力景气延续"))

        assert service.read_note(db, no_match).tags == []
        assert [tag.name for tag in service.read_note(db, matched).tags] == ["AI", "AIDC"]
    finally:
        db.close()


def test_update_note_does_not_re_add_removed_auto_matched_tags():
    SessionLocal, _ = make_session("update-no-rematch")
    db = SessionLocal()
    try:
        stock = Stock(stock_code="688271", stock_name="联影医疗", exchange="SH", status="active")
        db.add(stock)
        db.flush()
        stock_tag = Tag(name="联影医疗", type="stock", source="test", status="active")
        db.add(stock_tag)
        db.flush()
        db.add(StockTagRelation(stock_id=stock.id, tag_id=stock_tag.id, status="active"))
        db.commit()

        note = service.create_note(db, KnowledgeNoteCreate(content="联影医疗招采回暖"))
        assert [tag.name for tag in service.read_note(db, note).tags] == ["联影医疗"]

        updated = service.update_note(
            db,
            note,
            KnowledgeNoteCreate(content="联影医疗招采回暖，手工移除标签", tag_ids=[]),
        )
        assert service.read_note(db, updated).tags == []
    finally:
        db.close()
