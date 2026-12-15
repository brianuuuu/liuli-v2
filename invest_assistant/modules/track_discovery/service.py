from collections import defaultdict
from datetime import datetime, timedelta

from sqlalchemy import and_, case, delete, func, or_, select, update
from sqlalchemy.orm import Session, load_only

from invest_assistant.modules.basic.stock_master.models import Stock
from invest_assistant.modules.knowledge_base.entity_notes import list_track_notes
from invest_assistant.modules.knowledge_base.models import KnowledgeNoteTagRelation
from invest_assistant.modules.market_radar.models import SourceItem, SourceTag, Tag, TagHeatSnapshot, TrackTagRelation
from invest_assistant.modules.market_radar.schemas import TagBindingCreate
from invest_assistant.modules.market_radar.service import bind_track_tag, list_track_tag_bindings, rank_change_reference_stat_time
from invest_assistant.modules.stock_analysis.models import StockCompareGroup, StockScoreSnapshot, StockTrackRelation
from invest_assistant.modules.track_discovery.models import (
    Track,
    TrackMaterial,
    TrackStatusHistory,
    TrackTrendSnapshot,
)
from invest_assistant.modules.track_discovery.scoring import GRADE_ORDER, TRACK_GRADES, TRACK_SCORE_FIELDS, derive_track_scores
from invest_assistant.modules.track_discovery.research_view import TrackResearchView, collect_track_reviews, research_source
from invest_assistant.modules.track_discovery.schemas import (
    TrackCreate,
    TrackMaterialCreate,
    TrackMaterialUpdate,
    TrackStatusChange,
    TrackTrendSnapshotCreate,
    TrackUpdate,
)
from invest_assistant.shared.pagination import (
    MaterialPage,
    build_material_day_stats,
    make_material_page,
    material_day_window,
    normalize_limit,
    normalize_offset,
    to_beijing_date,
)
from invest_assistant.shared.time_utils import beijing_now

ARCHIVED_STATUS = "archived"
DASHBOARD_HEAT_WINDOWS = ("24h", "7d", "30d")
# 赛道对外露出的那个热度数字统一走 7d：24h 的计数只有个位数，噪声压过信号，
# 而且 market_radar 自己的默认窗口就是 7d，详情页再用 24h 就成了孤例。
TRACK_HEAT_WINDOW = "7d"
DEFAULT_RANK_CHANGE_WINDOW = "7d"
DASHBOARD_RANKING_LIMIT = 10
# 赛道详情是移动端最重的一个响应，列表一律截断：材料和快照另有分页接口，
# 热度只回最近窗口，避免把整段历史塞进一次请求里拖垮 WebView 和代理连接。
TRACK_DETAIL_MATERIAL_LIMIT = 20
TRACK_DETAIL_SNAPSHOT_LIMIT = 30
TRACK_DETAIL_HEAT_TREND_DAYS = 90


def _grade_sort_key(snapshot: TrackTrendSnapshot | None) -> tuple[int, float]:
    """评级高的在前，同级内按综合分细排；没有快照的赛道排在所有有快照的之后。

    综合分已经能完整定序，仍先按评级分档是为了和页面上看到的角标顺序一致：
    列表按 S、A、B 分段读，同段内再比零点几分的差距。
    """
    if snapshot is None:
        return (len(TRACK_GRADES), 0.0)
    return (
        GRADE_ORDER.get(snapshot.track_grade or "", len(TRACK_GRADES)),
        -float(snapshot.overall_score or 0),
    )


def _research_views_by_track(db: Session, tracks: list[Track]) -> dict[int, TrackResearchView]:
    """批量读取判断所需列；长期来源可能早于历史列表的 30 条上限。"""
    if not tracks:
        return {}
    fields = dict.fromkeys((
        "id", "track_id", *SNAPSHOT_BRIEF_FIELDS, "key_contradiction",
        "next_verification", "risk_falsification", "industry_phase", "market_phase",
    ))
    stmt = (
        select(TrackTrendSnapshot)
        .where(TrackTrendSnapshot.track_id.in_([track.id for track in tracks]))
        .options(load_only(*(getattr(TrackTrendSnapshot, field) for field in fields)))
        .order_by(TrackTrendSnapshot.research_date.desc(), TrackTrendSnapshot.id.desc())
        .execution_options(yield_per=200)
    )
    return collect_track_reviews(db.scalars(stmt))


def create_track(db: Session, payload: TrackCreate, enqueue_backfill: bool = True) -> dict:
    existing = db.scalar(select(Track).where(Track.name == payload.name))
    if existing is None:
        track = Track(**payload.model_dump())
        db.add(track)
        db.flush()
    else:
        track = existing
        for key, value in payload.model_dump().items():
            setattr(track, key, value)
    db.commit()
    db.refresh(track)
    bind_track_tag(
        db,
        track.id,
        TagBindingCreate(name=track.name, source="system", status="active"),
        enqueue_backfill=enqueue_backfill,
    )
    return _track_dict(db, track)


def list_tracks(db: Session, status: str | None = None, q: str | None = None, limit: int | None = None, offset: int = 0) -> list[dict]:
    """归档等于软删除，不显式点名 archived 就一律不返回，回收站之外看不到这批脏数据。"""
    stmt = select(Track).order_by(Track.updated_at.desc(), Track.id.desc())
    if status:
        stmt = stmt.where(Track.status == status)
    else:
        stmt = stmt.where(Track.status != ARCHIVED_STATUS)
    keyword = (q or "").strip()
    if keyword:
        pattern = f"%{keyword}%"
        stmt = stmt.where(
            or_(
                Track.name.ilike(pattern),
                Track.description.ilike(pattern),
                Track.current_view.ilike(pattern),
            )
        )
    safe_offset = max(0, int(offset or 0))
    if safe_offset:
        stmt = stmt.offset(safe_offset)
    if limit is not None:
        stmt = stmt.limit(limit)
    tracks = list(db.scalars(stmt))
    reviews = _research_views_by_track(db, tracks)
    return [_track_dict(db, track, reviews.get(track.id, TrackResearchView())) for track in tracks]


def get_dashboard(db: Session) -> dict:
    # 看板的热度榜、重点赛道、材料统计都从这一份 tracks 派生，归档等同软删除，在源头就滤掉。
    tracks = list(
        db.scalars(
            select(Track).where(Track.status != ARCHIVED_STATUS).order_by(Track.updated_at.desc(), Track.id.desc())
        )
    )
    track_ids = [track.id for track in tracks]
    if not track_ids:
        return {
            "summary": {
                "warming_tracks_count": 0,
                "focus_tracks_count": 0,
                "pending_materials_count": 0,
                "top_heat_track": None,
            },
            "heat_rankings": [],
            "focus_tracks": [],
            "latest_materials": [],
            "default_track_id": None,
            "analysis_summary": None,
        }

    track_by_id = {track.id: track for track in tracks}
    tag_rows = db.execute(
        select(TrackTagRelation.track_id, TrackTagRelation.tag_id).where(
            TrackTagRelation.track_id.in_(track_ids),
            TrackTagRelation.status == "active",
        )
    ).all()
    tag_ids = list({int(tag_id) for _track_id, tag_id in tag_rows})
    latest_stat_by_window = _dashboard_latest_stat_by_window(db, tag_ids)
    latest_heat_by_track_window = _dashboard_latest_heat_by_track_window(db, track_ids, latest_stat_by_window)

    def latest_heat(track_id: int, window: str) -> float:
        return round(float(latest_heat_by_track_window.get((track_id, window), {}).get("heat_score") or 0), 2)

    def latest_trigger_count(track_id: int, window: str) -> int:
        return int(latest_heat_by_track_window.get((track_id, window), {}).get("trigger_count") or 0)

    rank_changes_by_track_window = _dashboard_rank_changes_by_track_window(db, track_ids, latest_stat_by_window)

    def latest_rank_change(track_id: int, window: str) -> int | None:
        value = rank_changes_by_track_window.get((track_id, window))
        return int(value) if value is not None else None

    material_counts = dict(
        db.execute(
            select(TrackMaterial.track_id, func.count(TrackMaterial.id))
            .where(TrackMaterial.track_id.in_(track_ids))
            .group_by(TrackMaterial.track_id)
        ).all()
    )
    stock_counts = dict(
        db.execute(
            select(StockTrackRelation.track_id, func.count(StockTrackRelation.id))
            .where(StockTrackRelation.track_id.in_(track_ids), StockTrackRelation.status == "active")
            .group_by(StockTrackRelation.track_id)
        ).all()
    )
    pending_materials_count = int(
        db.scalar(select(func.count(TrackMaterial.id)).where(TrackMaterial.track_id.in_(track_ids), TrackMaterial.status == "pending")) or 0
    )
    today_material_counts = _dashboard_today_material_counts_by_track(db, track_ids)

    reviews = _research_views_by_track(db, tracks)

    rankings = []
    for track in tracks:
        material_count = today_material_counts.get(track.id, {})
        review = reviews.get(track.id, TrackResearchView())
        rankings.append(
            {
                "track_id": track.id,
                "track_name": track.name,
                "status": track.status,
                "current_heat": latest_trigger_count(track.id, TRACK_HEAT_WINDOW),
                "today_material_count": int(material_count.get("total", 0)),
                "confirmed_material_count": int(material_count.get("confirmed", 0)),
                "processed_material_count": int(material_count.get("processed", 0)),
                "pending_material_count": int(material_count.get("pending", 0)),
                "rank_change_24h": latest_rank_change(track.id, "24h"),
                "rank_change_7d": latest_rank_change(track.id, "7d"),
                "rank_change_30d": latest_rank_change(track.id, "30d"),
                "industry_phase": track.industry_phase,
                "market_phase": track.market_phase,
                **review.fields(),
            }
        )
    rankings.sort(key=lambda item: (-float(item["current_heat"] or 0), _grade_sort_key(reviews.get(item["track_id"], TrackResearchView()).score), item["track_id"]))
    for index, item in enumerate(rankings, start=1):
        item["rank"] = index

    focus_tracks = sorted(
        [
            {
                "track_id": track.id,
                "name": track.name,
                "current_view": reviews[track.id].latest.core_judgment if track.id in reviews else track.current_view,
                "industry_phase": track.industry_phase,
                "market_phase": track.market_phase,
                "confidence_level": track.confidence_level,
                **reviews.get(track.id, TrackResearchView()).fields(),
                "bound_stock_count": int(stock_counts.get(track.id, 0)),
                "recent_material_count": int(material_counts.get(track.id, 0)),
                "current_heat": latest_heat(track.id, "24h"),
            }
            for track in tracks
        ],
        key=lambda item: (
            0 if track_by_id[item["track_id"]].status == "active" else 1,
            _grade_sort_key(reviews.get(item["track_id"], TrackResearchView()).score),
            -float(item["current_heat"] or 0),
        ),
    )[:6]

    latest_materials = []
    material_rows = list(
        db.scalars(
            select(TrackMaterial)
            .where(TrackMaterial.track_id.in_(track_ids))
            .order_by(
                case((TrackMaterial.status == "pending", 0), else_=1),
                TrackMaterial.updated_at.desc(),
                TrackMaterial.id.desc(),
            )
            .limit(10)
        )
    )
    for item in material_rows:
        row = _material_dict(db, item)
        row["track_name"] = track_by_id.get(item.track_id).name if track_by_id.get(item.track_id) else f"#{item.track_id}"
        latest_materials.append(row)

    default_track_id = rankings[0]["track_id"] if rankings else tracks[0].id
    default_review = reviews.get(default_track_id, TrackResearchView())
    analysis_summary = _latest_snapshot_summary(track_by_id.get(default_track_id), default_review.latest)
    if analysis_summary is not None:
        analysis_summary.update(default_review.fields())
    top_heat = rankings[0] if rankings else None
    return {
        "summary": {
            "warming_tracks_count": len([item for item in rankings if (item.get(f"rank_change_{DEFAULT_RANK_CHANGE_WINDOW}") or 0) > 0]),
            "focus_tracks_count": len([track for track in tracks if track.status == "active"]),
            "pending_materials_count": pending_materials_count,
            "top_heat_track": {
                "track_id": top_heat["track_id"],
                "name": top_heat["track_name"],
                "heat_score": top_heat["current_heat"],
            }
            if top_heat
            else None,
        },
        "heat_rankings": rankings,
        "focus_tracks": focus_tracks,
        "latest_materials": latest_materials,
        "default_track_id": default_track_id,
        "analysis_summary": analysis_summary,
    }


def list_track_comparison(db: Session) -> list[dict]:
    """赛道对比：每个未归档赛道一行，带最新快照的六维分数、结论文字和 7 日资讯热度。

    没研究过的赛道快照字段全为 None，前端显示"待研究"，不填 0 分。
    """
    tracks = list(db.scalars(select(Track).where(Track.status != ARCHIVED_STATUS).order_by(Track.id.asc())))
    if not tracks:
        return []
    track_ids = [track.id for track in tracks]
    tag_ids = list(
        set(
            db.scalars(
                select(TrackTagRelation.tag_id).where(TrackTagRelation.track_id.in_(track_ids), TrackTagRelation.status == "active")
            )
        )
    )
    latest_stat = {
        window: stat_time for window, stat_time in _dashboard_latest_stat_by_window(db, tag_ids).items() if window == TRACK_HEAT_WINDOW
    }
    heat_by_track = _dashboard_latest_heat_by_track_window(db, track_ids, latest_stat)
    reviews = _research_views_by_track(db, tracks)
    rows = []
    for track in tracks:
        review = reviews.get(track.id, TrackResearchView())
        snapshot, score = review.latest, review.score
        rows.append(
            {
                "track_id": track.id,
                "name": track.name,
                "status": track.status,
                "industry_phase": track.industry_phase,
                "market_phase": track.market_phase,
                "current_heat": round(float(heat_by_track.get((track.id, TRACK_HEAT_WINDOW), {}).get("heat_score") or 0), 2),
                **review.fields(),
                "researcher_code": snapshot.researcher_code if snapshot else None,
                **{field: getattr(score, field) if score else None for field in TRACK_SCORE_FIELDS},
                "core_judgment": snapshot.core_judgment if snapshot else track.current_view,
                "key_contradiction": snapshot.key_contradiction if snapshot else None,
                "risk_falsification": snapshot.risk_falsification if snapshot else None,
            }
        )
    return rows


def _dashboard_latest_stat_by_window(db: Session, tag_ids: list[int]) -> dict[str, object]:
    if not tag_ids:
        return {}
    rows = db.execute(
        select(TagHeatSnapshot.window_type, func.max(TagHeatSnapshot.stat_time))
        .where(
            TagHeatSnapshot.tag_id.in_(tag_ids),
            TagHeatSnapshot.window_type.in_(DASHBOARD_HEAT_WINDOWS),
        )
        .group_by(TagHeatSnapshot.window_type)
    ).all()
    return {str(window): stat_time for window, stat_time in rows if stat_time is not None}


def _dashboard_today_material_counts_by_track(db: Session, track_ids: list[int]) -> dict[int, dict[str, int]]:
    if not track_ids:
        return {}
    start = beijing_now().replace(hour=0, minute=0, second=0, microsecond=0)
    end = start + timedelta(days=1)
    rows = db.execute(
        select(TrackMaterial.track_id, TrackMaterial.status, func.count(TrackMaterial.id))
        .where(
            TrackMaterial.track_id.in_(track_ids),
            TrackMaterial.created_at >= start,
            TrackMaterial.created_at < end,
        )
        .group_by(TrackMaterial.track_id, TrackMaterial.status)
    ).all()
    result: dict[int, dict[str, int]] = {}
    for track_id, status, count in rows:
        item = result.setdefault(int(track_id), {"total": 0, "confirmed": 0, "processed": 0, "pending": 0})
        next_count = int(count or 0)
        item["total"] += next_count
        if status == "confirmed":
            item["confirmed"] += next_count
            item["processed"] += next_count
        elif status == "ignored":
            item["processed"] += next_count
        elif status == "pending":
            item["pending"] += next_count
    return result


def _dashboard_latest_heat_by_track_window(
    db: Session,
    track_ids: list[int],
    latest_stat_by_window: dict[str, object],
) -> dict[tuple[int, str], dict[str, float]]:
    if not track_ids or not latest_stat_by_window:
        return {}
    latest_conditions = [
        and_(TagHeatSnapshot.window_type == window, TagHeatSnapshot.stat_time == stat_time)
        for window, stat_time in latest_stat_by_window.items()
    ]
    rows = db.execute(
        select(
            TrackTagRelation.track_id,
            TagHeatSnapshot.window_type,
            func.sum(TagHeatSnapshot.heat_score).label("heat_score"),
            func.sum(TagHeatSnapshot.trigger_count).label("trigger_count"),
        )
        .select_from(TrackTagRelation)
        .join(TagHeatSnapshot, TagHeatSnapshot.tag_id == TrackTagRelation.tag_id)
        .where(
            TrackTagRelation.status == "active",
            TrackTagRelation.track_id.in_(track_ids),
            or_(*latest_conditions),
        )
        .group_by(TrackTagRelation.track_id, TagHeatSnapshot.window_type)
    ).all()
    return {
        (int(track_id), str(window)): {
            "heat_score": float(heat_score or 0),
            "trigger_count": int(trigger_count or 0),
        }
        for track_id, window, heat_score, trigger_count in rows
    }


def _dashboard_rank_changes_by_track_window(
    db: Session,
    track_ids: list[int],
    latest_stat_by_window: dict[str, object],
) -> dict[tuple[int, str], int | None]:
    if not track_ids or not latest_stat_by_window:
        return {}
    tag_id_stmt = select(TrackTagRelation.tag_id).where(
        TrackTagRelation.status == "active",
        TrackTagRelation.track_id.in_(track_ids),
    )
    previous_stat_by_window = {
        window: rank_change_reference_stat_time(db, window, latest_stat, TagHeatSnapshot.tag_id.in_(tag_id_stmt))
        for window, latest_stat in latest_stat_by_window.items()
    }
    previous_stat_by_window = {window: stat_time for window, stat_time in previous_stat_by_window.items() if stat_time is not None}
    if not previous_stat_by_window:
        return {}

    current_heat = _dashboard_latest_heat_by_track_window(db, track_ids, latest_stat_by_window)
    previous_heat = _dashboard_latest_heat_by_track_window(db, track_ids, previous_stat_by_window)

    def ranks_for(rows: dict[tuple[int, str], dict[str, float]], window: str) -> dict[int, int]:
        ordered = sorted(
            [
                (track_id, float(value.get("heat_score") or 0))
                for (track_id, row_window), value in rows.items()
                if row_window == window and float(value.get("heat_score") or 0) > 0
            ],
            key=lambda item: (-item[1], item[0]),
        )
        return {track_id: index for index, (track_id, _heat) in enumerate(ordered, start=1)}

    result: dict[tuple[int, str], int | None] = {}
    for window in latest_stat_by_window:
        current_ranks = ranks_for(current_heat, window)
        previous_ranks = ranks_for(previous_heat, window)
        for track_id, current_rank in current_ranks.items():
            previous_rank = previous_ranks.get(track_id)
            result[(track_id, window)] = None if previous_rank is None else previous_rank - current_rank
    return result


def get_track(db: Session, track_id: int) -> dict | None:
    track = db.get(Track, track_id)
    if track is None:
        return None
    return _track_dict(db, track)


def get_track_detail(db: Session, track_id: int, include_heat_trends: bool = True) -> dict | None:
    """赛道详情。

    这是移动端最重的一个响应，两处刻意的裁剪：

    - 历史快照只回列表要用的那几列。一份快照有近二十列长文本，30 份全量下发能到几百 KB，
      而两端的历史列表只显示日期、角标、六维分数和核心判断一句话。完整正文在
      latest_snapshot 里，够渲染详情页正文；要翻某一份历史原文走 /trend-snapshots。
    - include_heat_trends=False 时不查 90 天热度序列。H5 只用 summary.latest_heat_score，
      整段序列纯属白搬；这时改用一条 limit 1 的查询取最新热度。
    """
    track = db.get(Track, track_id)
    if track is None:
        return None

    tags = [item for item in list_track_tag_bindings(db, track.id) if item.get("status") == "active"]
    material_stats = _track_material_stats(db, track.id)
    materials = list_materials(db, track.id, limit=TRACK_DETAIL_MATERIAL_LIMIT)
    snapshot_rows = list_trend_snapshots(db, track.id, limit=TRACK_DETAIL_SNAPSHOT_LIMIT)
    snapshots = [_trend_snapshot_brief(item) for item in snapshot_rows]
    review = _research_views_by_track(db, [track]).get(track.id, TrackResearchView())
    stocks = _track_detail_stocks(db, track.id)
    notes = list_track_notes(db, track.id)
    active_tag_ids = [int(item["tag"]["id"]) for item in tags if item.get("tag")]
    if include_heat_trends:
        heat_trends = _track_detail_heat_trends(
            db,
            active_tag_ids,
            since=beijing_now() - timedelta(days=TRACK_DETAIL_HEAT_TREND_DAYS),
        )
    else:
        heat_trends = []
    # 热度数字走同一条聚合查询，不从序列末尾取：两端读到的口径必须一致。
    latest_heat_score, heat_change = _track_heat_summary(db, active_tag_ids)
    active_stock_count = len([item for item in stocks if item["status"] == "active"])
    last_updated_candidates = [
        track.updated_at,
        material_stats["last_updated_at"],
        *(item.get("created_at") for item in snapshots),
        *(item.get("updated_at") for item in stocks),
        *(item.get("updated_at") for item in tags),
        *(item.updated_at for item in notes),
    ]

    return {
        "track": _track_dict(db, track, review),
        "summary": {
            "tag_count": len(tags),
            "material_count": material_stats["total"],
            "pending_material_count": material_stats["pending"],
            "high_importance_material_count": material_stats["high_importance"],
            "bound_stock_count": active_stock_count,
            "note_count": len(notes),
            "latest_heat_score": latest_heat_score,
            "heat_change": heat_change,
            "last_updated_at": _max_datetime(last_updated_candidates),
        },
        "heat_trends": heat_trends,
        "latest_snapshot": _trend_snapshot_dict(snapshot_rows[0]) if snapshot_rows else None,
        "cycle_views": review.cycle_views,
        "score_source": research_source(review.score),
        "score_snapshot": _trend_snapshot_brief(review.score) if review.score else None,
        "trend_snapshots": snapshots,
        "materials": materials,
        "stocks": stocks,
        "notes": notes,
        "tags": tags,
    }


def update_track(db: Session, track_id: int, payload: TrackUpdate) -> dict | None:
    track = db.get(Track, track_id)
    if track is None:
        return None
    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(track, key, value)
    db.commit()
    db.refresh(track)
    bind_track_tag(db, track.id, TagBindingCreate(name=track.name, source="system", status="active"))
    return _track_dict(db, track)


def delete_candidate_track(db: Session, track_id: int) -> bool:
    track = db.get(Track, track_id)
    if track is None:
        return False
    if track.status != "candidate":
        raise ValueError("only candidate tracks can be deleted")

    tag_ids = [tag_id for tag_id in db.scalars(select(TrackTagRelation.tag_id).where(TrackTagRelation.track_id == track_id))]
    if tag_ids:
        db.execute(delete(SourceTag).where(SourceTag.tag_id.in_(tag_ids)))
        db.execute(delete(TagHeatSnapshot).where(TagHeatSnapshot.tag_id.in_(tag_ids)))
        db.execute(delete(KnowledgeNoteTagRelation).where(KnowledgeNoteTagRelation.tag_id.in_(tag_ids)))
        db.execute(delete(TrackTagRelation).where(TrackTagRelation.track_id == track_id))
        db.execute(delete(Tag).where(Tag.id.in_(tag_ids)))

    db.execute(delete(StockTrackRelation).where(StockTrackRelation.track_id == track_id))
    db.execute(update(StockCompareGroup).where(StockCompareGroup.track_id == track_id).values(track_id=None))
    db.execute(delete(TrackStatusHistory).where(TrackStatusHistory.track_id == track_id))
    db.execute(delete(TrackMaterial).where(TrackMaterial.track_id == track_id))
    db.execute(delete(TrackTrendSnapshot).where(TrackTrendSnapshot.track_id == track_id))
    db.delete(track)
    db.commit()
    return True


def create_material(db: Session, track_id: int, payload: TrackMaterialCreate) -> TrackMaterial:
    item = TrackMaterial(track_id=track_id, **payload.model_dump())
    db.add(item)
    db.commit()
    db.refresh(item)
    return item


def list_materials(
    db: Session,
    track_id: int,
    statuses: list[str] | None = None,
    limit: int | None = None,
    offset: int = 0,
) -> list[dict]:
    stmt = (
        select(TrackMaterial)
        .where(TrackMaterial.track_id == track_id)
        .order_by(TrackMaterial.updated_at.desc(), TrackMaterial.id.desc())
    )
    if statuses:
        stmt = stmt.where(TrackMaterial.status.in_(statuses))
    if offset:
        stmt = stmt.offset(offset)
    if limit is not None:
        stmt = stmt.limit(limit)
    return _material_dicts(db, list(db.scalars(stmt)))


def _track_material_effective_time():
    return func.coalesce(SourceItem.publish_time, SourceItem.created_at, TrackMaterial.updated_at)


def list_materials_page(
    db: Session,
    track_id: int,
    statuses: list[str] | None = None,
    limit: int | None = 50,
    offset: int = 0,
) -> MaterialPage[dict]:
    return list_all_materials_page(db, track_id=track_id, statuses=statuses, limit=limit, offset=offset)


def list_all_materials(
    db: Session,
    track_id: int | None = None,
    statuses: list[str] | None = None,
    limit: int | None = 100,
    offset: int = 0,
) -> list[dict]:
    stmt = select(TrackMaterial).order_by(TrackMaterial.updated_at.desc(), TrackMaterial.id.desc())
    if track_id is not None:
        stmt = stmt.where(TrackMaterial.track_id == track_id)
    if statuses:
        stmt = stmt.where(TrackMaterial.status.in_(statuses))
    if offset:
        stmt = stmt.offset(offset)
    if limit is not None:
        stmt = stmt.limit(limit)
    items = list(db.scalars(stmt))
    track_ids = {item.track_id for item in items}
    track_by_id = {track.id: track for track in db.scalars(select(Track).where(Track.id.in_(track_ids)))} if track_ids else {}
    return _material_dicts(db, items, track_by_id=track_by_id)


def list_all_materials_page(
    db: Session,
    track_id: int | None = None,
    statuses: list[str] | None = None,
    limit: int | None = 50,
    offset: int = 0,
) -> MaterialPage[dict]:
    safe_limit = normalize_limit(limit)
    safe_offset = normalize_offset(offset)
    effective_time = _track_material_effective_time()
    filters = []
    if track_id is not None:
        filters.append(TrackMaterial.track_id == track_id)
    if statuses:
        filters.append(TrackMaterial.status.in_(statuses))

    count_stmt = select(func.count(TrackMaterial.id))
    if filters:
        count_stmt = count_stmt.where(*filters)
    total = int(db.scalar(count_stmt) or 0)

    joined_from = select(TrackMaterial, SourceItem, effective_time.label("effective_time")).outerjoin(
        SourceItem,
        and_(TrackMaterial.material_type == "source_item", TrackMaterial.material_id == SourceItem.id),
    )
    if filters:
        joined_from = joined_from.where(*filters)
    rows = db.execute(
        joined_from.order_by(effective_time.desc(), TrackMaterial.id.desc()).limit(safe_limit).offset(safe_offset)
    ).all()
    track_ids = {item.track_id for item, _source, _ts in rows}
    track_by_id = {track.id: track for track in db.scalars(select(Track).where(Track.id.in_(track_ids)))} if track_ids else {}
    source_by_id = {source.id: source for _item, source, _ts in rows if source is not None}
    page_days = {day for _item, _source, ts in rows if (day := to_beijing_date(ts)) is not None}
    day_stats = []
    if page_days:
        start_dt, end_dt = material_day_window(page_days)
        stat_stmt = (
            select(effective_time, TrackMaterial.direction)
            .select_from(TrackMaterial)
            .outerjoin(
                SourceItem,
                and_(TrackMaterial.material_type == "source_item", TrackMaterial.material_id == SourceItem.id),
            )
            .where(*filters, effective_time >= start_dt, effective_time < end_dt)
        )
        day_stats = build_material_day_stats(db.execute(stat_stmt).all(), page_days)
    return make_material_page(
        [_material_dict_from_references(item, source_by_id, track_by_id) for item, _source, _ts in rows],
        total,
        safe_limit,
        safe_offset,
        day_stats,
    )


def get_material_detail(db: Session, material_id: int) -> dict | None:
    """材料详情页的数据源：在列表字段基础上补一份未截断的正文。

    列表里的 material_summary 是 _summary 截断过的，详情页要读全文，所以正文单独取一次。
    """
    item = db.get(TrackMaterial, material_id)
    if item is None:
        return None
    track = db.get(Track, item.track_id)
    material = _material_dicts(db, [item], track_by_id={track.id: track} if track is not None else {})[0]
    material["material_content"] = _material_content(db, item)
    return material


def _material_content(db: Session, item: TrackMaterial) -> str | None:
    if item.material_type == "source_item":
        source = db.get(SourceItem, item.material_id)
        return source.content if source is not None else None
    return None


def update_material(db: Session, material_id: int, payload: TrackMaterialUpdate) -> TrackMaterial | None:
    item = db.get(TrackMaterial, material_id)
    if item is None:
        return None
    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(item, key, value)
    db.commit()
    db.refresh(item)
    return item


SNAPSHOT_FIELDS = tuple(
    column.name for column in TrackTrendSnapshot.__table__.columns if column.name not in {"id", "track_id"}
)
# 快照是赛道结论的唯一真相，这几项同时回填到 track 上只为列表和看板少一次 join，
# 属于派生缓存，不要反过来当输入源改写。评分和评级不回填：它们按快照逐份留痕，
# 需要最新值的地方一律经 latest_snapshot_id 取，不再复制第二份。
TRACK_BACKFILL_FIELDS = ("industry_phase", "market_phase")


def create_trend_snapshot(db: Session, track_id: int, payload: TrackTrendSnapshotCreate) -> TrackTrendSnapshot:
    """综合分、评级、热度档位在这里统一派生：所有写入路径都经过这一个函数，
    报告导入和手工补录落出来的快照口径因此永远一致。"""
    values = payload.model_dump()
    values.update(
        derive_track_scores(values)
        if all(values[field] is not None for field in TRACK_SCORE_FIELDS)
        else {"overall_score": None, "track_grade": None, "heat_tier": None}
    )
    item = TrackTrendSnapshot(track_id=track_id, **values)
    db.add(item)
    db.flush()
    _backfill_track_from_snapshot(db, track_id, item)
    db.commit()
    db.refresh(item)
    return item


def _backfill_track_from_snapshot(db: Session, track_id: int, snapshot: TrackTrendSnapshot) -> None:
    """只有比当前指针更新的快照才回填。

    新旧比较用 (research_date, id) 而不是只看 research_date，因为这两种情况都存在：
    - 修补报告：同一天追加的新记录，research_date 相同、id 更大，应当取代当天的上一份；
    - 补录旧报告：research_date 更早，即使 id 更大也不能把最新结论盖掉。
    """
    track = db.get(Track, track_id)
    if track is None:
        return
    current = db.get(TrackTrendSnapshot, track.latest_snapshot_id) if track.latest_snapshot_id else None
    if current is not None and (snapshot.research_date, snapshot.id) < (current.research_date, current.id):
        return
    track.latest_snapshot_id = snapshot.id
    if snapshot.core_judgment:
        track.current_view = snapshot.core_judgment
    for field in TRACK_BACKFILL_FIELDS:
        value = getattr(snapshot, field)
        if value is not None:
            setattr(track, field, value)


def list_trend_snapshots(
    db: Session,
    track_id: int | None = None,
    limit: int | None = None,
) -> list[TrackTrendSnapshot]:
    stmt = select(TrackTrendSnapshot).order_by(TrackTrendSnapshot.research_date.desc(), TrackTrendSnapshot.id.desc())
    if track_id is not None:
        stmt = stmt.where(TrackTrendSnapshot.track_id == track_id)
    if limit is not None:
        stmt = stmt.limit(limit)
    return list(db.scalars(stmt))


def _latest_snapshot_summary(track: Track | None, snapshot: TrackTrendSnapshot | None) -> dict | None:
    """看板顶部的赛道结论条：没有快照时退回 track 上的人工判断，不返回 None 让前端少一个分支。"""
    if track is None:
        return None
    summary = {
        "track_id": track.id,
        "track_name": track.name,
        "research_date": None,
        "industry_phase": track.industry_phase,
        "market_phase": track.market_phase,
        "confidence_level": track.confidence_level,
        "headline_cycle": None,
        "core_judgment": track.current_view,
        "key_contradiction": None,
        "next_verification": None,
        "risk_falsification": None,
    }
    if snapshot is None:
        return summary
    summary.update(
        {
            "research_date": snapshot.research_date.isoformat() if snapshot.research_date else None,
            "industry_phase": snapshot.industry_phase or track.industry_phase,
            "market_phase": snapshot.market_phase or track.market_phase,
            "confidence_level": track.confidence_level,
            "headline_cycle": snapshot.headline_cycle,
            "core_judgment": snapshot.core_judgment,
            "key_contradiction": snapshot.key_contradiction,
            "next_verification": snapshot.next_verification,
            "risk_falsification": snapshot.risk_falsification,
        }
    )
    return summary


def _trend_snapshot_dict(snapshot: TrackTrendSnapshot) -> dict:
    row = {"id": snapshot.id, "track_id": snapshot.track_id}
    row.update({field: getattr(snapshot, field) for field in SNAPSHOT_FIELDS})
    return row


# 历史快照列表要用的列。两端的列表都只显示日期、角标、六维分数和核心判断一句话，
# 六项分析、环节、情景这些长文本不进列表——它们占了一份快照九成以上的体积。
SNAPSHOT_BRIEF_FIELDS = (
    "research_date",
    "researcher_code",
    "report_id",
    "headline_cycle",
    "core_judgment",
    "cycle_views_json",
    "next_verification_date",
    *TRACK_SCORE_FIELDS,
    "overall_score",
    "track_grade",
    "heat_tier",
    "created_at",
)


def _trend_snapshot_brief(snapshot: TrackTrendSnapshot) -> dict:
    row = {"id": snapshot.id, "track_id": snapshot.track_id}
    row.update({field: getattr(snapshot, field) for field in SNAPSHOT_BRIEF_FIELDS})
    return row


def _isoformat(value: object) -> str | None:
    if value is None:
        return None
    formatter = getattr(value, "isoformat", None)
    return formatter() if callable(formatter) else str(value)


def _max_datetime(values) -> object | None:
    items = [item for item in values if item is not None]
    if not items:
        return None
    return max(items, key=lambda item: item.timestamp())


def _track_material_stats(db: Session, track_id: int) -> dict:
    """详情只回最近若干条材料，计数必须走聚合，否则会跟着截断一起变小。"""
    row = db.execute(
        select(
            func.count(TrackMaterial.id),
            func.sum(case((TrackMaterial.status == "pending", 1), else_=0)),
            func.sum(case((TrackMaterial.importance_level == "high", 1), else_=0)),
            func.max(TrackMaterial.updated_at),
        ).where(TrackMaterial.track_id == track_id)
    ).one()
    return {
        "total": int(row[0] or 0),
        "pending": int(row[1] or 0),
        "high_importance": int(row[2] or 0),
        "last_updated_at": row[3],
    }


def _track_detail_stocks(db: Session, track_id: int) -> list[dict]:
    rows = db.execute(
        select(StockTrackRelation, Stock)
        .join(Stock, Stock.id == StockTrackRelation.stock_id)
        .where(StockTrackRelation.track_id == track_id)
        .order_by(
            StockTrackRelation.status.asc(),
            StockTrackRelation.updated_at.desc(),
            StockTrackRelation.id.desc(),
        )
    ).all()
    return [
        {
            "id": relation.id,
            "stock_id": relation.stock_id,
            "track_id": relation.track_id,
            "stock_name": stock.stock_name,
            "stock_code": stock.stock_code,
            "symbol": stock.symbol,
            "relation_type": relation.relation_type,
            "conviction": relation.conviction,
            "reason": relation.reason,
            "status": relation.status,
            "created_at": relation.created_at,
            "updated_at": relation.updated_at,
        }
        for relation, stock in rows
    ]


def _track_detail_heat_trends(
    db: Session,
    active_tag_ids: list[int],
    since: datetime | None = None,
) -> list[dict]:
    if not active_tag_ids:
        return []
    stmt = (
        select(TagHeatSnapshot)
        .where(TagHeatSnapshot.tag_id.in_(active_tag_ids))
        .order_by(TagHeatSnapshot.window_type.asc(), TagHeatSnapshot.stat_time.asc(), TagHeatSnapshot.id.asc())
    )
    if since is not None:
        stmt = stmt.where(TagHeatSnapshot.stat_time >= since)
    rows = list(db.scalars(stmt))
    grouped: dict[tuple[str, object], dict] = {}
    for row in rows:
        key = (row.window_type, row.stat_time)
        item = grouped.setdefault(
            key,
            {
                "stat_time": row.stat_time,
                "heat_score": 0.0,
                "trigger_count": 0,
                "source_count": 0,
                "rank_no": row.rank_no,
            },
        )
        item["heat_score"] = round(float(item["heat_score"]) + float(row.heat_score or 0), 2)
        item["trigger_count"] = int(item["trigger_count"]) + int(row.trigger_count or 0)
        item["source_count"] = int(item["source_count"]) + int(row.source_count or 0)
        if row.rank_no is not None:
            item["rank_no"] = min(int(item["rank_no"] or row.rank_no), int(row.rank_no))

    points_by_window: dict[str, list[dict]] = defaultdict(list)
    for (window_type, _stat_time), point in grouped.items():
        points_by_window[window_type].append(point)
    trends = []
    for window_type in sorted(points_by_window.keys()):
        points = sorted(points_by_window[window_type], key=lambda item: item["stat_time"])
        trends.append({"window_type": window_type, "points": points})
    return trends


def _track_heat_summary(db: Session, active_tag_ids: list[int]) -> tuple[float | None, float | None]:
    """赛道资讯热度：最新一个 7d 热度点，以及相对一天前同窗口的变化。

    热度就是窗口内带该赛道标签的资讯条数（market_radar 的 _heat_score 取 trigger_count）。
    用 7d 而不是 24h：单日计数只有个位数，抓取延迟一轮就能让数字腰斩，波动压过信号；
    7d 把基数抬到几十条，也和 market_radar 自己的默认窗口一致。

    多个标签的同一时刻要相加，所以先定位最新时刻再按该时刻汇总，
    不能直接 order by limit 1——那样只拿到其中一个标签的分数。

    环比基线走 market_radar 的 rank_change_reference_stat_time：7d 窗口取一天前那个点，
    允许 36 小时容差，聚合任务漏跑一轮也还能找到参照点。绝对条数没有参照系，
    单独一个"42"读不出高低，所以这里必须带上变化量。
    """
    if not active_tag_ids:
        return None, None
    latest_stat_time = db.scalar(
        select(func.max(TagHeatSnapshot.stat_time)).where(
            TagHeatSnapshot.tag_id.in_(active_tag_ids),
            TagHeatSnapshot.window_type == TRACK_HEAT_WINDOW,
        )
    )
    if latest_stat_time is None:
        return None, None
    latest = _tag_heat_total(db, active_tag_ids, latest_stat_time)
    if latest is None:
        return None, None
    previous_stat_time = rank_change_reference_stat_time(
        db,
        TRACK_HEAT_WINDOW,
        latest_stat_time,
        TagHeatSnapshot.tag_id.in_(active_tag_ids),
    )
    if previous_stat_time is None:
        return latest, None
    previous = _tag_heat_total(db, active_tag_ids, previous_stat_time)
    return latest, None if previous is None else round(latest - previous, 2)


def _tag_heat_total(db: Session, active_tag_ids: list[int], stat_time) -> float | None:
    total = db.scalar(
        select(func.sum(TagHeatSnapshot.heat_score)).where(
            TagHeatSnapshot.tag_id.in_(active_tag_ids),
            TagHeatSnapshot.window_type == TRACK_HEAT_WINDOW,
            TagHeatSnapshot.stat_time == stat_time,
        )
    )
    return None if total is None else round(float(total), 2)


def change_track_status(db: Session, track_id: int, payload: TrackStatusChange) -> dict | None:
    track = db.get(Track, track_id)
    if track is None:
        return None
    old_status = track.status
    old_industry_phase = track.industry_phase
    old_market_phase = track.market_phase
    track.status = payload.new_status
    if payload.new_industry_phase is not None:
        track.industry_phase = payload.new_industry_phase
    if payload.new_market_phase is not None:
        track.market_phase = payload.new_market_phase
    db.add(
        TrackStatusHistory(
            track_id=track.id,
            old_status=old_status,
            new_status=payload.new_status,
            old_industry_phase=old_industry_phase,
            new_industry_phase=track.industry_phase,
            old_market_phase=old_market_phase,
            new_market_phase=track.market_phase,
            reason=payload.reason,
            changed_by=payload.changed_by,
        )
    )
    db.commit()
    db.refresh(track)
    bind_track_tag(db, track.id, TagBindingCreate(name=track.name, source="system", status="active"))
    return _track_dict(db, track)


def market_radar_candidates(db: Session, window: str = "24h") -> list[dict]:
    latest_stat = db.scalar(select(func.max(TagHeatSnapshot.stat_time)).where(TagHeatSnapshot.window_type == window))
    if latest_stat is None:
        return []
    rows = db.execute(
        select(TagHeatSnapshot, Tag)
        .join(Tag, Tag.id == TagHeatSnapshot.tag_id)
        .where(TagHeatSnapshot.window_type == window, TagHeatSnapshot.stat_time == latest_stat, Tag.type == "track")
        .order_by(TagHeatSnapshot.rank_no.asc())
    ).all()
    return [{"tag": _tag_dict(tag), "heat": _heat_dict(snapshot)} for snapshot, tag in rows]


def _tag_dict(tag: Tag) -> dict:
    return {
        "id": tag.id,
        "name": tag.name,
        "type": tag.type,
        "source": tag.source,
        "status": tag.status,
    }


def _track_dict(db: Session, track: Track, review: TrackResearchView | None = None) -> dict:
    """当前来源独立聚合；latest_snapshot_id 仍仅表示最新报告。"""
    bindings = list_track_tag_bindings(db, track.id)
    if review is None:
        review = _research_views_by_track(db, [track]).get(track.id, TrackResearchView())
    return {
        "id": track.id,
        "name": track.name,
        "description": track.description,
        "status": track.status,
        "current_view": review.latest.core_judgment if review.latest else track.current_view,
        "industry_phase": track.industry_phase,
        "market_phase": track.market_phase,
        "confidence_level": track.confidence_level,
        "latest_snapshot_id": review.latest.id if review.latest else None,
        **review.fields(),
        "created_at": track.created_at,
        "updated_at": track.updated_at,
        "tag": bindings[0]["tag"] if bindings else None,
    }


def _heat_dict(snapshot: TagHeatSnapshot) -> dict:
    return {
        "window_type": snapshot.window_type,
        "trigger_count": snapshot.trigger_count,
        "source_count": snapshot.source_count,
        "heat_score": snapshot.heat_score,
        "rank_no": snapshot.rank_no,
    }


def _material_dict(db: Session, item: TrackMaterial) -> dict:
    return _material_dicts(db, [item])[0]


def _material_dicts(db: Session, items: list[TrackMaterial], track_by_id: dict[int, Track] | None = None) -> list[dict]:
    source_ids = [item.material_id for item in items if item.material_type == "source_item"]
    source_by_id = {source.id: source for source in db.scalars(select(SourceItem).where(SourceItem.id.in_(source_ids)))} if source_ids else {}
    return [_material_dict_from_references(item, source_by_id, track_by_id or {}) for item in items]


def _material_dict_from_references(
    item: TrackMaterial,
    source_by_id: dict[int, SourceItem],
    track_by_id: dict[int, Track],
) -> dict:
    material = {
        "id": item.id,
        "track_id": item.track_id,
        "track_name": track_by_id[item.track_id].name if item.track_id in track_by_id else None,
        "material_type": item.material_type,
        "material_id": item.material_id,
        "direction": item.direction,
        "importance_level": item.importance_level,
        "status": item.status,
        "note": item.note,
        "created_at": item.created_at,
        "updated_at": item.updated_at,
        "material_title": None,
        "material_summary": None,
        "material_source_name": None,
        "material_url": None,
        "material_time": None,
    }
    if item.material_type == "source_item":
        source = source_by_id.get(item.material_id)
        if source is not None:
            material.update(
                material_title=source.title,
                material_summary=_summary(source.content),
                material_source_name=source.source_name,
                material_url=source.source_url,
                material_time=source.publish_time or source.created_at,
            )
    return material


def _summary(value: str | None, limit: int = 120) -> str | None:
    text = " ".join(str(value or "").split())
    if not text:
        return None
    return text if len(text) <= limit else f"{text[:limit]}..."
