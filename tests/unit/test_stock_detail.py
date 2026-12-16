from datetime import date, datetime, timedelta, timezone

import pytest
from sqlalchemy import create_engine, event, func, select
from sqlalchemy.orm import Session, sessionmaker

from invest_assistant.bootstrap.database import Base
from invest_assistant.modules.basic.disclosure_library.models import CompanyDisclosure
from invest_assistant.modules.basic.disclosure_library.service import disclosure_to_stock_analysis
from invest_assistant.modules.basic.stock_master.models import Stock
from invest_assistant.modules.knowledge_base.models import KnowledgeNote, KnowledgeNoteTagRelation
from invest_assistant.modules.market_radar.models import SourceItem, StockTagRelation, Tag
from invest_assistant.modules.stock_analysis.models import (
    StockMaterial,
    StockPoolItem,
    StockScoreSnapshot,
    StockTrackRelation,
    StockTrendSnapshot,
    StockValuationSnapshot,
)
from invest_assistant.modules.stock_analysis.service import (
    STOCK_DETAIL_DISCLOSURE_LIMIT,
    STOCK_DETAIL_MATERIAL_LIMIT,
    get_stock_detail,
    get_stock_material_detail,
)
from invest_assistant.modules.track_discovery.models import Track


def make_session() -> Session:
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
    return sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)()


def test_stock_detail_returns_none_for_missing_stock():
    db = make_session()

    assert get_stock_detail(db, 404) is None


def test_stock_detail_aggregates_current_stock_research_data():
    db = make_session()
    stock = Stock(stock_code="000333", stock_name="美的集团", symbol="000333.SZ", exchange="SZ")
    track = Track(name="智能家电", status="active")
    tag = Tag(name="白电龙头", type="stock", source="manual", status="active")
    db.add_all([stock, track, tag])
    db.flush()
    db.add_all(
        [
            StockPoolItem(stock_id=stock.id, status="focused", source="manual", reason="现金流稳定"),
            StockTrackRelation(stock_id=stock.id, track_id=track.id, relation_type="core", conviction=0.8, status="active"),
            StockTagRelation(stock_id=stock.id, tag_id=tag.id, source="manual", status="active"),
            StockScoreSnapshot(stock_id=stock.id, report_time=date(2026, 5, 1), total_score=7.0, growth_score=6.0),
            StockScoreSnapshot(stock_id=stock.id, report_time=date(2026, 5, 31), total_score=8.6, growth_score=8.0, investment_level="A"),
            StockValuationSnapshot(
                stock_id=stock.id,
                report_period="2025A",
                current_market_value=4200,
                expected_market_value_3y=5000,
                expectation_gap_rate=0.19,
                analysis_date=date(2026, 5, 20),
                primary_model="fcf",
                researcher="analyst",
            ),
            StockValuationSnapshot(
                stock_id=stock.id,
                report_period="2026Q1",
                current_market_value=4500,
                expected_market_value_3y=5400,
                expectation_gap_rate=0.2,
                analysis_date=date(2026, 5, 31),
                primary_model="profit",
                researcher="analyst",
            ),
        ]
    )
    other_tag = Tag(name="光伏", type="track", source="manual", status="active")
    tagged = KnowledgeNote(title="份额提升", content="空调和海外业务份额继续提升。", note_type="", status="active")
    archived = KnowledgeNote(title="旧判断", content="已归档的判断", note_type="", status="archived")
    unrelated = KnowledgeNote(title="光伏", content="与美的无关", note_type="", status="active")
    db.add_all([other_tag, tagged, archived, unrelated])
    db.flush()
    db.add_all(
        [
            KnowledgeNoteTagRelation(note_id=tagged.id, tag_id=tag.id),
            KnowledgeNoteTagRelation(note_id=archived.id, tag_id=tag.id),
            KnowledgeNoteTagRelation(note_id=unrelated.id, tag_id=other_tag.id),
        ]
    )
    source = SourceItem(
        source_type="news",
        source_name="manual",
        title="美的集团海外业务增长",
        content="海外业务增长，利润率改善。",
        publish_time=datetime(2026, 5, 31, 9, 30, tzinfo=timezone.utc),
    )
    db.add(source)
    db.flush()
    db.add(
        StockMaterial(
            stock_id=stock.id,
            material_type="source_item",
            material_id=source.id,
            impact_direction="positive",
            importance_level="high",
            status="confirmed",
            note="验证海外逻辑",
        )
    )
    db.commit()

    detail = get_stock_detail(db, stock.id)

    assert detail["stock"]["stock_name"] == "美的集团"
    assert detail["pool"]["status"] == "focused"
    assert detail["latest_score"]["total_score"] == 8.6
    assert detail["latest_score"]["investment_level"] == "A"
    assert [item["report_time"] for item in detail["score_history"]] == [date(2026, 5, 1), date(2026, 5, 31)]
    assert detail["latest_valuation"]["report_period"] == "2026Q1"
    assert [item["report_period"] for item in detail["valuation_history"]] == ["2025A", "2026Q1"]
    assert detail["tracks"][0]["track"]["name"] == "智能家电"
    assert detail["tags"][0]["tag"]["name"] == "白电龙头"
    # 笔记经标签归属：打了该股绑定标签的正常笔记才算，归档的和别的标签的不算
    assert [note.title for note in detail["notes"]] == ["份额提升"]
    assert detail["notes"][0].tags[0].name == "白电龙头"
    assert detail["summary"]["note_count"] == 1
    assert detail["materials"][0]["material_title"] == "美的集团海外业务增长"
    assert detail["summary"]["material_count"] == 1
    assert detail["summary"]["high_importance_material_count"] == 1


def test_stock_detail_reads_only_the_last_snapshot_of_each_research_day():
    """同一天重复导入的快照都留在库里，详情和曲线只读当天最后插入的一条。"""
    db = make_session()
    stock = Stock(stock_code="002594", stock_name="比亚迪", symbol="002594.SZ", exchange="SZ")
    db.add(stock)
    db.flush()
    same_day = date(2026, 11, 3)
    db.add_all(
        [
            StockScoreSnapshot(stock_id=stock.id, report_time=date(2026, 9, 15), total_score=7.2, investment_level="B"),
            StockScoreSnapshot(stock_id=stock.id, report_time=same_day, total_score=7.9, investment_level="B"),
            StockScoreSnapshot(stock_id=stock.id, report_time=same_day, total_score=7.96, investment_level="B"),
            StockValuationSnapshot(
                stock_id=stock.id,
                analysis_date=same_day,
                expected_market_value_3y=10000,
                current_market_value=8000,
            ),
            StockValuationSnapshot(
                stock_id=stock.id,
                analysis_date=same_day,
                expected_market_value_3y=10800,
                current_market_value=8000,
            ),
            StockTrendSnapshot(stock_id=stock.id, research_date=date(2026, 10, 24), trend_level="T2"),
            StockTrendSnapshot(stock_id=stock.id, research_date=same_day, trend_level="T4"),
            StockTrendSnapshot(stock_id=stock.id, research_date=same_day, trend_level="T3"),
        ]
    )
    db.commit()

    detail = get_stock_detail(db, stock.id)

    assert [(item["report_time"], item["total_score"]) for item in detail["score_history"]] == [
        (date(2026, 9, 15), 7.2),
        (same_day, 7.96),
    ]
    assert detail["latest_score"]["total_score"] == 7.96
    assert [item["expected_market_value_3y"] for item in detail["valuation_history"]] == [10800]
    assert detail["latest_valuation"]["expected_market_value_3y"] == 10800
    assert [(item["research_date"], item["trend_level"]) for item in detail["trend_history"]] == [
        (date(2026, 10, 24), "T2"),
        (same_day, "T3"),
    ]
    assert detail["latest_trend"]["trend_level"] == "T3"
    assert db.scalar(select(func.count()).select_from(StockScoreSnapshot)) == 3
    assert db.scalar(select(func.count()).select_from(StockValuationSnapshot)) == 2
    assert db.scalar(select(func.count()).select_from(StockTrendSnapshot)) == 3


def test_stock_detail_materials_resolve_company_disclosure_metadata():
    db = make_session()
    stock = Stock(stock_code="000333", stock_name="美的集团", symbol="000333.SZ")
    db.add(stock)
    db.flush()
    disclosure = CompanyDisclosure(
        stock_id=stock.id,
        source="cninfo",
        disclosure_type="annual_report",
        title="美的集团：2025年年度报告",
        publish_time=datetime(2026, 4, 30, 20, 0, tzinfo=timezone.utc),
        report_period="2025A",
        source_url="https://example.com/report.pdf",
        parse_status="parsed",
    )
    db.add(disclosure)
    db.flush()
    db.add(
        StockMaterial(
            stock_id=stock.id,
            material_type="company_disclosure",
            material_id=disclosure.id,
            impact_direction="neutral",
            importance_level="high",
            status="pending",
        )
    )
    db.commit()

    detail = get_stock_detail(db, stock.id)

    material = detail["materials"][0]
    assert material["material_type"] == "company_disclosure"
    assert material["material_title"] == "美的集团：2025年年度报告"
    assert material["material_source_name"] == "cninfo"
    assert material["material_url"] == "https://example.com/report.pdf"
    assert material["disclosure_type"] == "annual_report"
    assert material["report_period"] == "2025A"
    assert material["parse_status"] == "parsed"
    assert detail["disclosures"][0]["title"] == "美的集团：2025年年度报告"


def test_stock_detail_materials_are_sorted_by_material_time_desc():
    db = make_session()
    stock = Stock(stock_code="000333", stock_name="美的集团", symbol="000333.SZ")
    db.add(stock)
    db.flush()
    newer = SourceItem(
        source_type="news",
        source_name="manual",
        title="较新的材料",
        content="newer",
        publish_time=datetime(2026, 3, 26, tzinfo=timezone.utc),
    )
    older = SourceItem(
        source_type="news",
        source_name="manual",
        title="较旧的材料",
        content="older",
        publish_time=datetime(2026, 3, 10, tzinfo=timezone.utc),
    )
    db.add_all([newer, older])
    db.flush()
    db.add_all(
        [
            StockMaterial(stock_id=stock.id, material_type="source_item", material_id=newer.id, status="pending"),
            StockMaterial(stock_id=stock.id, material_type="source_item", material_id=older.id, status="pending"),
        ]
    )
    db.commit()

    detail = get_stock_detail(db, stock.id)

    assert [item["material_title"] for item in detail["materials"]] == ["较新的材料", "较旧的材料"]


def test_disclosure_to_stock_analysis_requires_stock_id():
    db = make_session()
    disclosure = CompanyDisclosure(
        source="cninfo",
        disclosure_type="announcement",
        title="未绑定标的公告",
        publish_time=datetime(2026, 5, 31, tzinfo=timezone.utc),
    )
    db.add(disclosure)
    db.commit()

    with pytest.raises(ValueError, match="stock_id is required"):
        disclosure_to_stock_analysis(db, disclosure)


def test_get_stock_material_detail_covers_three_material_types():
    """材料详情要给未截断的正文；公告正文没入库，这时只能靠标题和原文链接。"""
    db = make_session()
    stock = Stock(stock_code="000333", stock_name="美的集团", market="SZ")
    db.add(stock)
    db.flush()
    long_body = "海外业务增长，利润率改善。" * 40
    source = SourceItem(
        source_type="news",
        source_name="manual",
        title="美的集团海外业务增长",
        content=long_body,
        source_url="https://example.com/midea",
        publish_time=datetime(2026, 5, 31, 9, 30, tzinfo=timezone.utc),
    )
    disclosure = CompanyDisclosure(
        stock_id=stock.id,
        source="cninfo",
        disclosure_type="annual_report",
        title="2025年年度报告",
        report_period="2025A",
        source_url="https://example.com/annual",
        parsed_text_path="var/disclosures/000333-2025A.txt",
        parse_status="parsed",
    )
    db.add_all([source, disclosure])
    db.flush()
    from_source = StockMaterial(
        stock_id=stock.id,
        material_type="source_item",
        material_id=source.id,
        impact_direction="positive",
        importance_level="high",
        status="confirmed",
        note="验证海外逻辑",
    )
    from_disclosure = StockMaterial(
        stock_id=stock.id, material_type="company_disclosure", material_id=disclosure.id, status="pending"
    )
    db.add_all([from_source, from_disclosure])
    db.commit()

    detail = get_stock_material_detail(db, from_source.id)
    assert detail["stock_name"] == "美的集团"
    assert detail["stock_code"] == "000333"
    assert detail["note"] == "验证海外逻辑"
    # 列表字段仍然是截断过的，正文是完整的
    assert detail["material_summary"].endswith("...")
    assert detail["material_content"] == long_body

    disclosure_detail = get_stock_material_detail(db, from_disclosure.id)
    assert disclosure_detail["material_content"] is None
    assert disclosure_detail["material_url"] == "https://example.com/annual"
    assert disclosure_detail["report_period"] == "2025A"

    assert get_stock_material_detail(db, 9999) is None


def test_stock_detail_caps_materials_and_disclosures_without_n_plus_one():
    db = make_session()
    stock = Stock(stock_code="000333", stock_name="美的集团", symbol="000333.SZ")
    track_b = Track(name="海外制造", status="active")
    track_a = Track(name="智能家电", status="active")
    track_archived = Track(name="归档赛道", status="archived")
    db.add_all([stock, track_b, track_a, track_archived])
    db.flush()
    db.add_all(
        [
            StockPoolItem(stock_id=stock.id, status="focused", source="manual"),
            StockTrackRelation(stock_id=stock.id, track_id=track_b.id, status="active"),
            StockTrackRelation(stock_id=stock.id, track_id=track_a.id, status="active"),
            StockTrackRelation(stock_id=stock.id, track_id=track_archived.id, status="active"),
        ]
    )

    base_time = datetime(2026, 6, 1, 8, 0, tzinfo=timezone.utc)
    total_materials = STOCK_DETAIL_MATERIAL_LIMIT + 8
    total_disclosures = STOCK_DETAIL_DISCLOSURE_LIMIT + 5
    long_content = "海外订单持续放量，利润率保持稳健增长。" * 200

    sources = [
        SourceItem(
            source_type="news",
            source_name="manual",
            title=f"资讯材料 {idx}",
            content=long_content if idx == total_materials - 1 else f"摘要正文 {idx}",
            publish_time=base_time + timedelta(minutes=idx),
        )
        for idx in range(total_materials)
    ]
    disclosures = [
        CompanyDisclosure(
            stock_id=stock.id,
            source="cninfo",
            disclosure_type="announcement",
            title=f"公司公告 {idx}",
            publish_time=base_time + timedelta(hours=idx),
        )
        for idx in range(total_disclosures)
    ]
    db.add_all(sources)
    db.add_all(disclosures)
    db.flush()

    newest_updated_at = datetime(2099, 1, 1, 8, 0, tzinfo=timezone.utc)
    db.add_all(
        [
            StockMaterial(
                stock_id=stock.id,
                material_type="source_item",
                material_id=source.id,
                impact_direction="positive",
                # 最老的几条也标高重要，确保 summary 聚合不受截断影响
                importance_level="high" if idx < 3 or idx == total_materials - 1 else "medium",
                status="confirmed",
                updated_at=newest_updated_at if idx == 0 else base_time + timedelta(minutes=idx),
            )
            for idx, source in enumerate(sources)
        ]
    )
    db.commit()

    executed_sql: list[str] = []
    engine = db.get_bind()

    def record_sql(_conn, _cursor, statement, _parameters, _context, _executemany):
        executed_sql.append(statement)

    event.listen(engine, "before_cursor_execute", record_sql)
    try:
        detail = get_stock_detail(db, stock.id)
    finally:
        event.remove(engine, "before_cursor_execute", record_sql)

    assert detail is not None
    assert len(detail["materials"]) == STOCK_DETAIL_MATERIAL_LIMIT
    assert detail["materials"][0]["material_title"] == f"资讯材料 {total_materials - 1}"
    assert detail["materials"][-1]["material_title"] == "资讯材料 8"
    assert detail["materials"][0]["material_summary"] == f"{long_content[:240]}..."
    assert detail["summary"]["material_count"] == total_materials
    assert detail["summary"]["high_importance_material_count"] == 4
    assert detail["summary"]["last_updated_at"].replace(tzinfo=timezone.utc) == newest_updated_at

    assert len(detail["disclosures"]) == STOCK_DETAIL_DISCLOSURE_LIMIT
    assert detail["disclosures"][0]["title"] == f"公司公告 {total_disclosures - 1}"
    assert detail["disclosures"][-1]["title"] == "公司公告 5"

    assert [track["name"] for track in detail["pool"]["tracks"]] == ["智能家电", "海外制造"]
    # 消除 N+1 与重复赛道查询后，查询次数与材料数无关，保持常数级
    assert len(executed_sql) <= 15
