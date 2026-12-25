from datetime import date, datetime, timedelta, timezone

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker

from invest_assistant.bootstrap.database import Base
from invest_assistant.modules.basic.stock_master.models import Stock
from invest_assistant.modules.market_radar.models import Hotword, HotwordTagRelation, SourceItem, SourceTag, Tag, TagHeatSnapshot, TrackTagRelation
from invest_assistant.modules.market_radar import service as market_radar_service
from invest_assistant.modules.market_radar.service import WINDOWS, aggregate_heat, cached_latest_rankings, tag_trend_points
from invest_assistant.modules.stock_analysis.models import StockTrackRelation
from invest_assistant.modules.track_discovery.models import Track, TrackMaterial, TrackTrendSnapshot
from invest_assistant.modules.track_discovery.service import get_dashboard
from invest_assistant.shared.time_utils import beijing_now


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


def add_heat(db: Session, tag_id: int, window: str, stat_time: datetime, heat_score: float, rank_no: int = 1) -> None:
    db.add(
        TagHeatSnapshot(
            tag_id=tag_id,
            window_type=window,
            stat_time=stat_time,
            trigger_count=int(heat_score),
            source_count=1,
            heat_score=heat_score,
            avg_count=heat_score,
            rank_no=rank_no,
        )
    )


def test_track_dashboard_aggregates_heat_materials_relations_and_analysis():
    db = make_session()
    now = datetime(2026, 5, 31, 9, 30, tzinfo=timezone.utc)
    robot = Track(name="机器人", status="active", current_view="订单兑现预期提升", industry_phase="expansion", market_phase="accelerate", confidence_level="high")
    ai = Track(name="AI算力", status="active", current_view="需求侧持续验证", industry_phase="expansion", market_phase="ferment", confidence_level="medium")
    db.add_all([robot, ai])
    db.flush()
    robot_tag_a = Tag(name="机器人", status="active")
    robot_tag_b = Tag(name="执行器", status="active")
    ai_tag = Tag(name="AI算力", status="active")
    db.add_all([robot_tag_a, robot_tag_b, ai_tag])
    db.flush()
    db.add_all(
        [
            TrackTagRelation(track_id=robot.id, tag_id=robot_tag_a.id, status="active"),
            TrackTagRelation(track_id=robot.id, tag_id=robot_tag_b.id, status="active"),
            TrackTagRelation(track_id=ai.id, tag_id=ai_tag.id, status="active"),
        ]
    )
    add_heat(db, robot_tag_a.id, "24h", now, 60, 1)
    add_heat(db, robot_tag_b.id, "24h", now, 29, 2)
    add_heat(db, ai_tag.id, "24h", now, 84, 3)
    add_heat(db, robot_tag_a.id, "7d", now - timedelta(days=1), 62, 1)
    add_heat(db, robot_tag_b.id, "7d", now - timedelta(days=1), 10, 2)
    add_heat(db, robot_tag_a.id, "7d", now, 70, 1)
    add_heat(db, robot_tag_b.id, "7d", now, 14, 2)
    add_heat(db, robot_tag_a.id, "30d", now, 80, 1)
    add_heat(db, ai_tag.id, "7d", now, 77, 3)
    source = SourceItem(source_type="news", source_name="manual", title="机器人订单提升", content="机器人订单和执行器关注度提升", publish_time=now)
    ai_source = SourceItem(source_type="news", source_name="manual", title="AI算力复盘", content="算力需求仍需要持续跟踪", publish_time=now)
    stock = Stock(stock_code="000001", stock_name="测试标的")
    db.add_all([source, ai_source, stock])
    db.flush()
    db.add_all(
        [
            TrackMaterial(track_id=robot.id, material_type="source_item", material_id=source.id, direction="support", importance_level="high", status="pending"),
            TrackMaterial(track_id=ai.id, material_type="source_item", material_id=ai_source.id, direction="neutral", importance_level="medium", status="confirmed"),
            StockTrackRelation(stock_id=stock.id, track_id=robot.id, conviction=80, status="active"),
            TrackTrendSnapshot(
                track_id=robot.id,
                research_date=date(2026, 5, 31),
                headline_cycle="long",
                core_judgment="订单兑现进入验证期",
                market_heat_score=8.0,
                growth_speed_score=9.0,
                concentration_score=7.0,
                cycle_resilience_score=6.0,
                current_market_size_score=6.5,
                future_market_size_score=9.5,
                overall_score=7.67,
                track_grade="A",
                heat_tier="T1",
                key_contradiction="核心零部件国产替代节奏",
                next_verification="Q3 订单交付",
                industry_phase="expansion",
                market_phase="accelerate",
            ),
        ]
    )
    db.commit()

    dashboard = get_dashboard(db)

    assert dashboard["summary"]["warming_tracks_count"] == 0
    assert dashboard["summary"]["focus_tracks_count"] == 2
    assert dashboard["summary"]["pending_materials_count"] == 1
    assert dashboard["summary"]["top_heat_track"]["name"] == "机器人"
    # 赛道露出的热度走 7d：机器人两个标签 70 + 14 = 84，24h 那组 60 + 29 只进热度序列
    assert dashboard["summary"]["top_heat_track"]["heat_score"] == 84
    assert dashboard["heat_rankings"][0]["track_name"] == "机器人"
    assert dashboard["heat_rankings"][0]["status"] == "active"
    assert dashboard["heat_rankings"][0]["current_heat"] == 84
    assert dashboard["heat_rankings"][0]["rank_change_24h"] is None
    assert dashboard["heat_rankings"][0]["rank_change_7d"] == 0
    assert dashboard["heat_rankings"][0]["rank_change_30d"] is None
    assert dashboard["focus_tracks"][0]["bound_stock_count"] == 1
    assert dashboard["focus_tracks"][0]["recent_material_count"] == 1
    assert dashboard["latest_materials"][0]["track_name"] == "机器人"
    assert dashboard["latest_materials"][0]["material_type"] == "source_item"
    assert dashboard["analysis_summary"]["track_name"] == "机器人"
    assert dashboard["analysis_summary"]["track_grade"] == "A"
    assert dashboard["analysis_summary"]["heat_tier"] == "T1"
    assert dashboard["analysis_summary"]["overall_score"] == 7.67
    assert dashboard["analysis_summary"]["headline_cycle"] == "long"
    # 两个角标同时下发：评级和热度档位经常背离，看板不能只给一个
    assert dashboard["heat_rankings"][0]["track_grade"] == "A"
    assert dashboard["heat_rankings"][0]["heat_tier"] == "T1"
    assert "heat_trends" not in dashboard


def test_track_dashboard_excludes_heat_trends_payload():
    db = make_session()
    base_time = datetime(2026, 6, 1, 9, 0)
    target = Track(name="具身智能", status="active")
    noisy = Track(name="噪声赛道", status="active")
    db.add_all([target, noisy])
    db.flush()
    target_tag_a = Tag(name="具身智能", status="active")
    target_tag_b = Tag(name="机器人本体", status="active")
    noisy_tag = Tag(name="噪声标签", status="active")
    db.add_all([target_tag_a, target_tag_b, noisy_tag])
    db.flush()
    db.add_all(
        [
            TrackTagRelation(track_id=target.id, tag_id=target_tag_a.id, status="active"),
            TrackTagRelation(track_id=target.id, tag_id=target_tag_b.id, status="active"),
            TrackTagRelation(track_id=noisy.id, tag_id=noisy_tag.id, status="active"),
        ]
    )
    for offset, score in enumerate((10, 20, 30)):
        stat_time = base_time + timedelta(days=offset)
        add_heat(db, target_tag_a.id, "7d", stat_time, score)
        add_heat(db, target_tag_b.id, "7d", stat_time, score + 1)
    add_heat(db, target_tag_a.id, "24h", base_time + timedelta(days=2), 100)
    add_heat(db, target_tag_b.id, "24h", base_time + timedelta(days=2), 50)
    for offset in range(40):
        add_heat(db, noisy_tag.id, "7d", base_time + timedelta(days=10, minutes=offset), 1)
    add_heat(db, noisy_tag.id, "24h", base_time + timedelta(days=10), 1)
    db.commit()

    dashboard = get_dashboard(db)

    assert "heat_trends" not in dashboard
    assert dashboard["heat_rankings"]


def test_track_dashboard_ranking_includes_today_material_status_counts():
    db = make_session()
    today = beijing_now()
    yesterday = today - timedelta(days=1)
    track = Track(name="机器人", status="active")
    tag = Tag(name="机器人", status="active")
    db.add_all([track, tag])
    db.flush()
    db.add(TrackTagRelation(track_id=track.id, tag_id=tag.id, status="active"))
    add_heat(db, tag.id, "24h", today, 8, 1)
    db.add_all(
        [
            TrackMaterial(track_id=track.id, material_type="source_item", material_id=1, status="pending", created_at=today, updated_at=today),
            TrackMaterial(track_id=track.id, material_type="source_item", material_id=2, status="confirmed", created_at=today, updated_at=today),
            TrackMaterial(track_id=track.id, material_type="source_item", material_id=3, status="ignored", created_at=today, updated_at=today),
            TrackMaterial(track_id=track.id, material_type="source_item", material_id=4, status="confirmed", created_at=yesterday, updated_at=yesterday),
        ]
    )
    db.commit()

    dashboard = get_dashboard(db)
    ranking = dashboard["heat_rankings"][0]

    assert ranking["today_material_count"] == 3
    assert ranking["confirmed_material_count"] == 1
    assert ranking["processed_material_count"] == 2
    assert ranking["pending_material_count"] == 1


def test_track_dashboard_warming_summary_uses_7d_rank_change_by_default():
    db = make_session()
    now = datetime(2026, 6, 7, 12, 0, tzinfo=timezone.utc)
    track = Track(name="机器人", status="active")
    other_track = Track(name="AI算力", status="active")
    tag = Tag(name="机器人", status="active")
    other_tag = Tag(name="AI算力", status="active")
    db.add_all([track, other_track, tag, other_tag])
    db.flush()
    db.add_all(
        [
            TrackTagRelation(track_id=track.id, tag_id=tag.id, status="active"),
            TrackTagRelation(track_id=other_track.id, tag_id=other_tag.id, status="active"),
        ]
    )
    add_heat(db, tag.id, "24h", now - timedelta(days=1), 8, 2)
    add_heat(db, other_tag.id, "24h", now - timedelta(days=1), 12, 1)
    add_heat(db, tag.id, "24h", now, 10, 1)
    add_heat(db, other_tag.id, "24h", now, 6, 2)
    add_heat(db, tag.id, "7d", now - timedelta(days=1), 9, 1)
    add_heat(db, other_tag.id, "7d", now - timedelta(days=1), 5, 2)
    add_heat(db, tag.id, "7d", now, 10, 1)
    add_heat(db, other_tag.id, "7d", now, 4, 2)
    db.commit()

    dashboard = get_dashboard(db)

    assert dashboard["heat_rankings"][0]["rank_change_24h"] == 1
    assert dashboard["heat_rankings"][0]["rank_change_7d"] == 0
    assert dashboard["summary"]["warming_tracks_count"] == 0


def test_aggregate_heat_uses_time_decay_content_weight_and_supported_windows():
    db = make_session()
    old_time = datetime(2026, 5, 30, 9, 0, tzinfo=timezone.utc)
    new_time = datetime(2026, 5, 31, 9, 0, tzinfo=timezone.utc)
    tag = Tag(name="机器人", status="active")
    imp_tag = Tag(name="AI算力", status="active")
    db.add_all([tag, imp_tag])
    db.flush()
    db.add(TagHeatSnapshot(tag_id=tag.id, window_type="24h", stat_time=old_time, trigger_count=1, source_count=1, heat_score=1, avg_count=1, rank_no=1))
    old_source = SourceItem(source_type="news", source_name="manual", title="旧材料", content="机器人", publish_time=old_time)
    new_source = SourceItem(source_type="news", source_name="manual", title="新材料", content="机器人", publish_time=new_time)
    imp_source = SourceItem(source_type="announcement", source_name="cninfo", title="重要公告", content="AI算力", publish_time=new_time, is_important=True)
    db.add_all([old_source, new_source, imp_source])
    db.flush()
    db.add_all([
        SourceTag(source_item_id=old_source.id, tag_id=tag.id, confidence=1, extractor="test"),
        SourceTag(source_item_id=new_source.id, tag_id=tag.id, confidence=1, extractor="test"),
        SourceTag(source_item_id=imp_source.id, tag_id=imp_tag.id, confidence=1, extractor="test"),
    ])
    db.commit()

    result = aggregate_heat(db, now=new_time)

    windows = {row.window_type for row in db.scalars(select(TagHeatSnapshot))}
    stat_times = {row.stat_time for row in db.scalars(select(TagHeatSnapshot).where(TagHeatSnapshot.window_type == "24h"))}
    assert set(WINDOWS) == {"24h", "7d", "30d"}
    assert windows <= {"24h", "7d", "30d"}
    assert old_time.replace(tzinfo=None) in stat_times
    assert new_time.replace(tzinfo=None) in stat_times
    latest_normal = db.scalar(
        select(TagHeatSnapshot).where(
            TagHeatSnapshot.tag_id == tag.id,
            TagHeatSnapshot.window_type == "24h",
            TagHeatSnapshot.stat_time == new_time.replace(tzinfo=None),
        )
    )
    latest_imp = db.scalar(
        select(TagHeatSnapshot).where(
            TagHeatSnapshot.tag_id == imp_tag.id,
            TagHeatSnapshot.window_type == "24h",
            TagHeatSnapshot.stat_time == new_time.replace(tzinfo=None),
        )
    )
    assert latest_normal is not None and latest_imp is not None
    # 24h 半衰期 8h：1 条新新闻(1.0) + 1 条 24h 前旧新闻(0.125) = 1.125 -> 1.12/1.13，小于 2.0 且大于 1.0
    assert latest_normal.trigger_count == 2
    assert 1.1 <= latest_normal.heat_score <= 1.15
    # 公告/重要快讯 1.5x 权重：1 条即时重要公告(1.5) 高于 1 条新新闻 + 1 条 24h 前旧新闻(1.13)
    assert latest_imp.trigger_count == 1
    assert latest_imp.heat_score == 1.5
    assert latest_imp.rank_no < latest_normal.rank_no
    assert result.inserted_count >= 6


def add_ranked_tag(db, name, kind):
    tag = Tag(name=name, status="active")
    owner = Track(name=name) if kind == "track" else Hotword(name=name)
    db.add_all([tag, owner])
    db.flush()
    if kind == "track":
        db.add(TrackTagRelation(track_id=owner.id, tag_id=tag.id))
    else:
        db.add(HotwordTagRelation(hotword_id=owner.id, tag_id=tag.id))
    return tag


def test_latest_rankings_returns_rank_movement_and_filters_low_24h_hits():
    db = make_session()
    now = datetime(2026, 6, 7, 12, 0, tzinfo=timezone.utc)
    from invest_assistant.modules.market_radar.service import latest_rankings

    tag_up = add_ranked_tag(db, "升温", "hotword")
    tag_down = add_ranked_tag(db, "降温", "hotword")
    tag_new = add_ranked_tag(db, "新进", "hotword")
    tag_one = add_ranked_tag(db, "低基数", "hotword")
    db.add_all([tag_up, tag_down, tag_new, tag_one])
    db.flush()
    ignored_previous = now - timedelta(hours=2)
    previous = now - timedelta(days=1)
    add_heat(db, tag_up.id, "24h", ignored_previous, 6, 1)
    add_heat(db, tag_down.id, "24h", ignored_previous, 5, 2)
    add_heat(db, tag_down.id, "24h", previous, 5, 1)
    add_heat(db, tag_up.id, "24h", previous, 4, 2)
    add_heat(db, tag_one.id, "24h", previous, 1, 3)
    add_heat(db, tag_up.id, "24h", now, 6, 1)
    add_heat(db, tag_down.id, "24h", now, 5, 2)
    add_heat(db, tag_new.id, "24h", now, 3, 3)
    add_heat(db, tag_one.id, "24h", now, 1, 4)
    db.commit()

    rows = latest_rankings(db, "hotword", "24h")

    by_name = {row["tag"]["name"]: row for row in rows}
    assert list(by_name) == ["升温", "降温", "新进"]
    assert by_name["升温"]["previous_rank_no"] == 2
    assert by_name["升温"]["rank_change"] == 1
    assert by_name["升温"]["rank_movement"] == "up"
    assert by_name["降温"]["previous_rank_no"] == 1
    assert by_name["降温"]["rank_change"] == -1
    assert by_name["降温"]["rank_movement"] == "down"
    assert by_name["新进"]["previous_rank_no"] is None
    assert by_name["新进"]["rank_change"] is None
    assert by_name["新进"]["rank_movement"] == "new"
    assert "低基数" not in by_name


def test_latest_rankings_uses_rank_within_selected_tag_type():
    db = make_session()
    now = datetime(2026, 6, 7, 12, 0, tzinfo=timezone.utc)
    previous = now - timedelta(days=1)
    from invest_assistant.modules.market_radar.service import latest_rankings

    track = Tag(name="赛道词", status="active")
    stock = Tag(name="标的词", status="active")
    hotword_up = add_ranked_tag(db, "热词上升", "hotword")
    hotword_down = add_ranked_tag(db, "热词下降", "hotword")
    db.add_all([track, stock, hotword_up, hotword_down])
    db.flush()

    add_heat(db, track.id, "7d", previous, 100, 1)
    add_heat(db, hotword_down.id, "7d", previous, 80, 2)
    add_heat(db, stock.id, "7d", previous, 70, 3)
    add_heat(db, hotword_up.id, "7d", previous, 60, 4)
    add_heat(db, track.id, "7d", now, 100, 1)
    add_heat(db, hotword_up.id, "7d", now, 90, 2)
    add_heat(db, stock.id, "7d", now, 70, 3)
    add_heat(db, hotword_down.id, "7d", now, 50, 4)
    db.commit()

    rows = latest_rankings(db, "hotword", "7d")

    assert [row["tag"]["name"] for row in rows] == ["热词上升", "热词下降"]
    assert [row["rank_no"] for row in rows] == [1, 2]
    assert rows[0]["previous_rank_no"] == 2
    assert rows[0]["rank_change"] == 1
    assert rows[1]["previous_rank_no"] == 1
    assert rows[1]["rank_change"] == -1


def test_latest_rankings_uses_window_specific_rank_change_baselines():
    db = make_session()
    now = datetime(2026, 6, 7, 12, 0, tzinfo=timezone.utc)
    from invest_assistant.modules.market_radar.service import latest_rankings

    tag = add_ranked_tag(db, "机器人", "track")
    competitor_a = add_ranked_tag(db, "AI算力", "track")
    competitor_b = add_ranked_tag(db, "商业航天", "track")
    db.add_all([tag, competitor_a, competitor_b])
    db.flush()

    baselines = {
        "24h": now - timedelta(days=1),
        "7d": now - timedelta(days=1),
        "30d": now - timedelta(days=7),
    }
    for window, previous in baselines.items():
        add_heat(db, tag.id, window, now - timedelta(minutes=10), 7, 1)
        add_heat(db, competitor_a.id, window, now - timedelta(minutes=10), 5, 2)
        add_heat(db, competitor_b.id, window, now - timedelta(minutes=10), 4, 3)
        add_heat(db, competitor_a.id, window, previous, 9, 1)
        add_heat(db, competitor_b.id, window, previous, 8, 2)
        add_heat(db, tag.id, window, previous, 7, 3)
        add_heat(db, tag.id, window, now, 8, 1)
        add_heat(db, competitor_a.id, window, now, 5, 2)
        add_heat(db, competitor_b.id, window, now, 4, 3)
    db.commit()

    for window in baselines:
        rows = latest_rankings(db, "track", window)

        assert rows[0]["previous_rank_no"] == 3
        assert rows[0]["rank_change"] == 2
        assert rows[0]["rank_movement"] == "up"


def test_aggregate_heat_uses_created_at_when_publish_time_missing_or_in_future():
    db = make_session()
    now = datetime(2026, 6, 1, 12, 0)
    tag = Tag(name="机器人", status="active")
    db.add(tag)
    db.flush()
    items = [
        # 无发布时间、早已入库：旧逻辑会被每个窗口永久计入
        SourceItem(source_type="news", source_name="manual", title="无时间旧稿", content="机器人", publish_time=None, created_at=now - timedelta(days=60)),
        # 无发布时间、刚入库：按入库时间计入
        SourceItem(source_type="news", source_name="manual", title="无时间新稿", content="机器人", publish_time=None, created_at=now - timedelta(hours=1)),
        # 发布时间晚于统计时刻：按入库时间计入，且不能把统计时刻拖到未来
        SourceItem(source_type="news", source_name="manual", title="未来时间", content="机器人", publish_time=now + timedelta(days=3), created_at=now - timedelta(hours=2)),
        SourceItem(source_type="news", source_name="manual", title="正常", content="机器人", publish_time=now - timedelta(hours=3), created_at=now - timedelta(hours=3)),
    ]
    db.add_all(items)
    db.flush()
    db.add_all([SourceTag(source_item_id=item.id, tag_id=tag.id, confidence=1, extractor="test") for item in items])
    db.commit()

    aggregate_heat(db, now=now)

    snapshots = {row.window_type: row for row in db.scalars(select(TagHeatSnapshot).where(TagHeatSnapshot.tag_id == tag.id))}
    assert snapshots["24h"].trigger_count == 3
    assert snapshots["30d"].trigger_count == 3
    assert {row.stat_time for row in snapshots.values()} == {now}


def test_aggregate_heat_handles_beijing_tz_with_sqlite_naive_timestamps():
    db = make_session()
    now_bj = beijing_now().replace(microsecond=0)
    tag = Tag(name="算力中心", status="active")
    db.add(tag)
    db.flush()
    recent_item = SourceItem(
        source_type="news",
        source_name="富途牛牛",
        title="最新快讯",
        content="算力中心",
        publish_time=now_bj - timedelta(minutes=10),
        created_at=now_bj - timedelta(minutes=10),
    )
    db.add(recent_item)
    db.flush()
    db.add(SourceTag(source_item_id=recent_item.id, tag_id=tag.id, confidence=1, extractor="test"))
    db.commit()

    aggregate_heat(db, now=now_bj)

    snap = db.scalar(select(TagHeatSnapshot).where(TagHeatSnapshot.tag_id == tag.id, TagHeatSnapshot.window_type == "24h"))
    assert snap is not None
    assert snap.trigger_count == 1
    assert snap.heat_score >= 0.95


def test_tag_trend_points_limits_range_and_downsamples():
    db = make_session()
    tag = Tag(name="机器人", status="active")
    db.add(tag)
    db.flush()
    end = datetime(2026, 6, 30, 12, 0)
    # 30d 窗口每 10 分钟一个快照，共 120 天
    for step in range(0, 120 * 144, 6):
        add_heat(db, tag.id, "30d", end - timedelta(minutes=10 * step), float(step % 50), 1)
    add_heat(db, tag.id, "24h", end, 1.0, 1)
    db.commit()

    points = tag_trend_points(db, tag.id, "30d")

    assert 0 < len(points) <= market_radar_service.TREND_MAX_POINTS
    assert points[0]["stat_time"] >= end - market_radar_service.TREND_RANGES["30d"]
    assert points[-1]["stat_time"] == end
    assert [p["stat_time"] for p in points] == sorted(p["stat_time"] for p in points)
    assert set(points[0]) == {"stat_time", "heat_score", "trigger_count", "rank_no"}
    assert len(tag_trend_points(db, tag.id, "24h")) == 1
    assert tag_trend_points(db, tag.id + 999, "24h") == []


def test_cached_latest_rankings_reuses_result_until_new_snapshot():
    market_radar_service._RANKINGS_CACHE.clear()
    db = make_session()
    tag = add_ranked_tag(db, "机器人", "track")
    db.add(tag)
    db.flush()
    first = datetime(2026, 6, 1, 12, 0)
    add_heat(db, tag.id, "7d", first, 5, 1)
    db.commit()

    rows = cached_latest_rankings(db, "track", "7d")
    tag.name = "人形机器人"
    db.commit()
    cached = cached_latest_rankings(db, "track", "7d")
    add_heat(db, tag.id, "7d", first + timedelta(minutes=10), 6, 1)
    db.commit()
    refreshed = cached_latest_rankings(db, "track", "7d")

    assert cached is rows
    assert rows[0]["tag"]["name"] == "机器人"
    assert refreshed[0]["tag"]["name"] == "人形机器人"
    assert refreshed[0]["heat_score"] == 6
    market_radar_service._RANKINGS_CACHE.clear()
