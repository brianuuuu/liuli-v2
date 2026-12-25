from array import array
from collections import defaultdict
from datetime import date, datetime, time, timedelta
from json import dumps

from sqlalchemy import and_, delete, func, or_, select
from sqlalchemy.orm import Session, aliased

from invest_assistant.modules.basic.system_config.models import RuntimeState
from invest_assistant.modules.basic.system_config.service import get_runtime_state, set_runtime_state
from invest_assistant.modules.basic.job_center.types import JobResult
from invest_assistant.modules.market_radar.backfill_requests import enqueue_tag_backfill
from invest_assistant.modules.market_radar.models import (
    AiTagSuggestion,
    Hotword,
    SourceItem,
    SourceTag,
    Tag,
    TagEdgeSnapshot,
    TagHeatSnapshot,
)
from invest_assistant.modules.market_radar.schemas import (
    SENTIMENT_PLATFORMS,
    AiTagSuggestionApprove,
    AiTagSuggestionCreate,
    HotwordCreate,
    HotwordUpdate,
    SentimentImportItem,
    SourceItemCreate,
    TagBindingCreate,
    TagUpdate,
)
from invest_assistant.modules.market_radar.tag_identities import (
    OWNERS, TagError, binding_payload, bindings_by_owner, ensure_tag, has_identity, invalidate_rankings,
    id_batches, identities_by_tag, named, normalized_name, participation_changed, tag_payload, tag_payloads,
    tag_revision, tag_write,
)
from invest_assistant.modules.track_discovery.material_generation import (
    create_pending_track_materials_for_source_item,
    create_pending_track_materials_for_source_items,
    load_active_track_tag_map,
)
from invest_assistant.shared.pagination import Page, make_page, normalize_limit, normalize_offset
from invest_assistant.shared.time_utils import BEIJING_TZ, beijing_now, utc_now

WINDOWS = {
    "24h": timedelta(days=1),
    "7d": timedelta(days=7),
    "30d": timedelta(days=30),
}

DEFAULT_HEAT_WINDOW = "7d"

# 趋势接口按窗口取的时间跨度与最大点数：超出点数时服务端按时间分桶降采样，每桶取最后一个快照
TREND_RANGES = {
    "24h": timedelta(hours=48),
    "7d": timedelta(days=14),
    "30d": timedelta(days=90),
}
TREND_MAX_POINTS = 200

RANK_CHANGE_BASELINES = {
    "24h": timedelta(days=1),
    "7d": timedelta(days=1),
    "30d": timedelta(days=7),
}

RANK_CHANGE_REFERENCE_TOLERANCES = {
    "24h": timedelta(hours=12),
    "7d": timedelta(hours=36),
    "30d": timedelta(days=10),
}

# 热度半衰期（小时）：时间越近权重越高，消除大面积整数同分与窗口过期断崖
HEAT_HALF_LIFE_HOURS = {
    "24h": 8.0,
    "7d": 72.0,
    "30d": 240.0,
}

# 重要快讯或公告/财报/研报类高价值信息权重加乘
HIGH_WEIGHT_SOURCE_TYPES = {"announcement", "financial", "report", "research", "research_report"}
HIGH_WEIGHT_MULTIPLIER = 1.5

EXTRACT_TAGS_STATE_NAMESPACE = "job.market_radar.extract_tags"
EXTRACT_TAGS_SOURCE_ITEM_CURSOR_KEY = "source_item_last_id"
DEFAULT_EXTRACT_TAGS_BATCH_LIMIT = 500
DEFAULT_BACKFILL_SOURCE_TAGS_BATCH_SIZE = 200

SENTIMENT_SOURCE_TYPE = "sentiment"
SENTIMENT_IMPORT_MAX_ITEMS = 200
SENTIMENT_CONTENT_MAX_CHARS = 2000
SENTIMENT_AUTHOR_MAX_CHARS = 128
SENTIMENT_TITLE_CHARS = 40

SOURCE_ITEM_DAILY_TYPE_GROUPS = {
    "news": {"news"},
    "announcement": {"announcement", "financial"},
    "sentiment": {"sentiment"},
    "report": {"research", "research_report", "report", "report_summary"},
}


def list_tags(db: Session, tag_type: str | None = None) -> list[dict]:
    stmt = select(Tag).order_by(Tag.name, Tag.id)
    all_tags = not tag_type or tag_type == "all"
    if not all_tags:
        stmt = stmt.where(has_identity(tag_type, Tag.id))
    return list(tag_payloads(db, db.scalars(stmt), include_owners=True, all_tags=all_tags).values())


def count_tags(db: Session, tag_type: str | None = None, status: str | None = None) -> int:
    stmt = select(func.count(Tag.id))
    if tag_type and tag_type != "all":
        stmt = stmt.where(has_identity(tag_type, Tag.id))
    if status:
        stmt = stmt.where(Tag.status == status)
    return int(db.scalar(stmt) or 0)


def get_tag(db: Session, tag_id: int) -> Tag | None:
    return db.get(Tag, tag_id)


def update_tag(db: Session, tag: Tag, payload: TagUpdate) -> dict:
    with tag_write(db):
        db.refresh(tag)
        name = normalized_name(payload.name) if payload.name is not None else tag.name
        status = payload.status if payload.status is not None else tag.status
        if status not in ("active", "disabled", "archived"):
            raise TagError("未知标签状态")
        if name != tag.name or (status != tag.status and status != "active"):
            if db.scalar(select(has_identity("stock", tag.id))):
                raise TagError("含标的归属的标签不能更名或停用", 409, tag_id=tag.id)
        if name != tag.name:
            conflict = db.scalar(select(Tag.id).where(named(Tag.name, name), Tag.id != tag.id))
            if conflict is not None:
                raise TagError("已有同名标签", 409, tag_id=conflict)
        changed = (tag.name, tag.status) != (name, status)
        tag.name, tag.status = name, status
        if "source" in payload.model_fields_set:
            tag.source = payload.source
        dirty = db.is_modified(tag)
        db.flush()
        if changed and tag.status == "active":
            enqueue_tag_backfill(db, tag)
        if dirty:
            invalidate_rankings(db)
        return tag_payloads(db, [tag], include_owners=True)[tag.id]


def attach_tag(db: Session, kind: str, object_id: int, name: str, source: str | None = "system",
               *, enqueue_backfill: bool = True) -> tuple:
    """调用者持有 tag_write 事务，恢复时也检查当前占用。"""
    relation, owner_id, entity, _ = OWNERS[kind]
    if db.get(entity, object_id, populate_existing=True) is None:
        raise TagError("归属对象不存在", 404)
    tag = ensure_tag(db, name, source)
    row = db.scalar(select(relation).where(owner_id == object_id, relation.tag_id == tag.id)
                    .execution_options(populate_existing=True))
    return _activate_binding(db, kind, object_id, tag, row, source, enqueue_backfill), tag


def _activate_binding(db: Session, kind: str, object_id: int, tag: Tag, row, source: str | None,
                      enqueue_backfill: bool):
    if row is not None and row.status == "active":
        return row
    relation, owner_id, entity, owner_name = OWNERS[kind]
    occupied = db.execute(
        select(owner_id, owner_name).select_from(relation).join(entity, entity.id == owner_id)
        .where(relation.tag_id == tag.id, relation.status == "active", owner_id != object_id)
    ).first()
    if occupied:
        raise TagError(f"标签「{tag.name}」已归属「{occupied[1]}」", 409, tag_id=tag.id,
                       owner={"kind": kind, "id": occupied[0], "name": occupied[1]})
    if row is None:
        row = relation(**{owner_id.key: object_id}, tag_id=tag.id, source=source)
        db.add(row)
    row.status = "active"
    db.flush()
    invalidate_rankings(db)
    if enqueue_backfill and tag.status == "active":
        enqueue_tag_backfill(db, tag)
    return row


def restore_tag_binding(db: Session, kind: str, object_id: int, relation_id: int) -> dict:
    with tag_write(db):
        relation, owner_id, entity, _ = OWNERS[kind]
        result = db.execute(
            select(relation, Tag).join(Tag, Tag.id == relation.tag_id).join(entity, entity.id == owner_id)
            .where(relation.id == relation_id, owner_id == object_id).execution_options(populate_existing=True)
        ).first()
        if result is None:
            raise TagError("当前对象没有该标签关系", 404)
        row, tag = result
        _activate_binding(db, kind, object_id, tag, row, row.source, True)
        return binding_payload(row, tag_payloads(db, [tag], include_owners=True)[tag.id])


def _bind_tag(db: Session, kind: str, object_id: int, payload: TagBindingCreate, enqueue_backfill: bool) -> dict:
    with tag_write(db):
        row, tag = attach_tag(db, kind, object_id, payload.name, payload.source, enqueue_backfill=enqueue_backfill)
        return binding_payload(row, tag_payloads(db, [tag], include_owners=True)[tag.id])


def _disable_binding(db: Session, kind: str, relation_id: int) -> dict | None:
    with tag_write(db):
        row = db.get(OWNERS[kind][0], relation_id, populate_existing=True)
        if row is None:
            return None
        if row.status == "active":
            row.status = "archived"
            db.flush()
            invalidate_rankings(db)
        tag = db.get(Tag, row.tag_id)
        return binding_payload(row, tag_payloads(db, [tag], include_owners=True)[tag.id])


def bind_stock_tag(db: Session, stock_id: int, payload: TagBindingCreate, enqueue_backfill: bool = True) -> dict:
    return _bind_tag(db, "stock", stock_id, payload, enqueue_backfill)


def list_stock_tag_bindings(db: Session, stock_id: int, *, include_inactive: bool = True) -> list[dict]:
    return bindings_by_owner(db, "stock", [stock_id], include_inactive=include_inactive)[stock_id]


def disable_stock_tag_binding(db: Session, relation_id: int) -> dict | None:
    return _disable_binding(db, "stock", relation_id)


def bind_track_tag(db: Session, track_id: int, payload: TagBindingCreate, enqueue_backfill: bool = True) -> dict:
    return _bind_tag(db, "track", track_id, payload, enqueue_backfill)


def list_track_tag_bindings(db: Session, track_id: int) -> list[dict]:
    return bindings_by_owner(db, "track", [track_id])[track_id]


def disable_track_tag_binding(db: Session, relation_id: int) -> dict | None:
    return _disable_binding(db, "track", relation_id)


def bind_hotword_tag(db: Session, hotword_id: int, payload: TagBindingCreate, enqueue_backfill: bool = True) -> dict:
    return _bind_tag(db, "hotword", hotword_id, payload, enqueue_backfill)


def list_hotword_tag_bindings(db: Session, hotword_id: int) -> list[dict]:
    return bindings_by_owner(db, "hotword", [hotword_id])[hotword_id]


def disable_hotword_tag_binding(db: Session, relation_id: int) -> dict | None:
    return _disable_binding(db, "hotword", relation_id)


def _ensure_hotword(db: Session, payload: HotwordCreate) -> tuple[Hotword, bool]:
    name = normalized_name(payload.name)
    hotword = db.scalar(select(Hotword).where(named(Hotword.name, name)))
    reused = hotword is not None
    if not reused:
        hotword = Hotword(name=name, description=payload.description, status=payload.status)
        db.add(hotword)
        db.flush()
    return hotword, reused


def create_hotword(db: Session, payload: HotwordCreate, enqueue_backfill: bool = True) -> dict:
    with tag_write(db):
        hotword, reused = _ensure_hotword(db, payload)
        if not reused:
            attach_tag(db, "hotword", hotword.id, hotword.name, enqueue_backfill=enqueue_backfill)
        return {**_hotword_dicts(db, [hotword], include_owners=True)[0], "reused": reused}


def update_hotword(db: Session, hotword_id: int, payload: HotwordUpdate) -> dict:
    with tag_write(db):
        hotword = db.get(Hotword, hotword_id, populate_existing=True)
        if hotword is None:
            raise TagError("市场热词不存在", 404)
        if payload.name is not None:
            name = normalized_name(payload.name)
            if name.lower() != hotword.name.strip().lower():
                if db.scalar(select(Hotword.id).where(named(Hotword.name, name), Hotword.id != hotword_id)):
                    raise TagError("已有同名市场热词", 409)
                attach_tag(db, "hotword", hotword_id, name)
            hotword.name = name
        if "description" in payload.model_fields_set:
            hotword.description = payload.description
        if payload.status is not None:
            if participation_changed(hotword.status, payload.status):
                invalidate_rankings(db)
            hotword.status = payload.status
        db.flush()
        return _hotword_dicts(db, [hotword], include_owners=True)[0]


def list_hotwords(db: Session, status: str | None = None) -> list[dict]:
    stmt = select(Hotword).order_by(Hotword.name.asc())
    if status:
        stmt = stmt.where(Hotword.status == status)
    return _hotword_dicts(db, list(db.scalars(stmt)))


def list_hotwords_page(
    db: Session,
    status: str | None = None,
    q: str | None = None,
    limit: int | None = 50,
    offset: int = 0,
    *,
    include_inactive_tags: bool = False,
) -> Page[dict]:
    safe_limit = normalize_limit(limit)
    safe_offset = normalize_offset(offset)
    stmt = select(Hotword).order_by(Hotword.name.asc())
    count_stmt = select(func.count(Hotword.id))
    if status:
        stmt = stmt.where(Hotword.status == status)
        count_stmt = count_stmt.where(Hotword.status == status)
    query = str(q or "").strip()
    if query:
        condition = Hotword.name.ilike(f"%{query}%")
        stmt = stmt.where(condition)
        count_stmt = count_stmt.where(condition)
    total = int(db.scalar(count_stmt) or 0)
    rows = list(db.scalars(stmt.limit(safe_limit).offset(safe_offset)))
    items = _hotword_dicts(db, rows, include_inactive_tags=include_inactive_tags)
    return make_page(items, total, safe_limit, safe_offset)


def count_hotwords(db: Session, status: str | None = None) -> int:
    stmt = select(func.count(Hotword.id))
    if status:
        stmt = stmt.where(Hotword.status == status)
    return int(db.scalar(stmt) or 0)


def hotword_stats(db: Session, target_date: date | None = None) -> dict[str, int]:
    day = target_date or beijing_now().date()
    start_at = datetime.combine(day, time.min)
    end_at = start_at + timedelta(days=1)
    return {
        "total": count_hotwords(db),
        "active": count_hotwords(db, "active"),
        "today": int(
            db.scalar(
                select(func.count(Hotword.id)).where(
                    Hotword.created_at >= start_at,
                    Hotword.created_at < end_at,
                )
            )
            or 0
        ),
    }


def create_source_item(db: Session, payload: SourceItemCreate) -> dict:
    existing = find_duplicate_source_item(db, payload)
    item = _persist_source_item(db, payload, existing)
    return _source_item_dict(db, item)


def _persist_source_item(db: Session, payload: SourceItemCreate, item: SourceItem | None = None) -> SourceItem:
    from invest_assistant.modules.stock_analysis.service import create_pending_stock_materials_for_source_item

    if item is None:
        item = SourceItem(**payload.model_dump())
        db.add(item)
        db.commit()
        db.refresh(item)
    persist_source_tag_matches(db, item)
    create_pending_track_materials_for_source_item(db, item.id)
    create_pending_stock_materials_for_source_item(db, item.id)
    db.commit()
    db.refresh(item)
    return item


def find_duplicate_source_item(db: Session, payload: SourceItemCreate) -> SourceItem | None:
    if payload.source_url:
        existing_by_url = db.scalar(
            select(SourceItem).where(
                SourceItem.source_type == payload.source_type,
                SourceItem.source_name == payload.source_name,
                SourceItem.source_url == payload.source_url,
            )
        )
        if existing_by_url is not None:
            return existing_by_url
    if payload.publish_time is None:
        return db.scalar(
            select(SourceItem).where(
                SourceItem.source_type == payload.source_type,
                SourceItem.source_name == payload.source_name,
                SourceItem.publish_time.is_(None),
                SourceItem.title == payload.title,
            )
        )
    return db.scalar(
        select(SourceItem).where(
            SourceItem.source_type == payload.source_type,
            SourceItem.source_name == payload.source_name,
            SourceItem.publish_time == payload.publish_time,
            SourceItem.title == payload.title,
        )
    )


def import_sentiment_items(
    db: Session,
    items: list[SentimentImportItem | dict],
    now: datetime | None = None,
) -> dict:
    """批量导入舆情。publish_time 记导入时间；同平台同作者同正文、且在发布日期当天之后导入过的算重复。"""
    if not items:
        raise ValueError("items 不能为空")
    if len(items) > SENTIMENT_IMPORT_MAX_ITEMS:
        raise ValueError(f"单次最多导入 {SENTIMENT_IMPORT_MAX_ITEMS} 条，本次 {len(items)} 条")
    imported_at = (now or beijing_now()).astimezone(BEIJING_TZ)
    created = 0
    duplicated = 0
    failed: list[dict] = []
    ids: list[int] = []
    for index, raw in enumerate(items):
        try:
            payload, since = build_sentiment_source_item(raw, imported_at)
        except ValueError as exc:
            failed.append({"index": index, "reason": str(exc)})
            continue
        existing_id = db.scalar(sentiment_duplicate_stmt(payload, since))
        if existing_id is not None:
            duplicated += 1
            ids.append(int(existing_id))
            continue
        # 同批舆情的导入时间相同，不能再按标题和时间去重。
        ids.append(_persist_source_item(db, payload).id)
        created += 1
    return {"created": created, "duplicated": duplicated, "failed": failed, "ids": ids}


def build_sentiment_source_item(raw: SentimentImportItem | dict, imported_at: datetime) -> tuple[SourceItemCreate, datetime]:
    """校验一条舆情并组装入库数据，同时给出去重的时间下限（发布日期当天 00:00，北京时间）。"""
    data = raw.model_dump() if isinstance(raw, SentimentImportItem) else dict(raw or {})
    platform = str(data.get("platform") or "").strip()
    if platform not in SENTIMENT_PLATFORMS:
        raise ValueError(f"platform 只允许 {' / '.join(SENTIMENT_PLATFORMS)}")
    author = str(data.get("author") or "").strip()
    if not author:
        raise ValueError("author 不能为空")
    if len(author) > SENTIMENT_AUTHOR_MAX_CHARS:
        raise ValueError(f"author 最长 {SENTIMENT_AUTHOR_MAX_CHARS} 字")
    content = str(data.get("content") or "").strip()
    if not content:
        raise ValueError("content 不能为空")
    try:
        published_on = date.fromisoformat(str(data.get("date") or "").strip())
    except ValueError:
        raise ValueError("date 必须是 YYYY-MM-DD") from None
    if published_on > imported_at.date():
        raise ValueError("date 不能晚于今天")
    content = content[:SENTIMENT_CONTENT_MAX_CHARS]
    payload = SourceItemCreate(
        source_type=SENTIMENT_SOURCE_TYPE,
        source_name=platform,
        title=sentiment_title(content),
        content=content,
        publish_time=imported_at,
        is_important=bool(data.get("important")),
        author=author,
    )
    return payload, datetime.combine(published_on, time.min, tzinfo=BEIJING_TZ)


def sentiment_title(content: str) -> str:
    first_line = next((line.strip() for line in content.splitlines() if line.strip()), "")
    if len(first_line) <= SENTIMENT_TITLE_CHARS:
        return first_line
    return first_line[:SENTIMENT_TITLE_CHARS] + "…"


def sentiment_duplicate_stmt(payload: SourceItemCreate, since: datetime):
    return select(SourceItem.id).where(
        SourceItem.source_type == SENTIMENT_SOURCE_TYPE,
        SourceItem.source_name == payload.source_name,
        SourceItem.author == payload.author,
        SourceItem.publish_time >= since,
        SourceItem.content == payload.content,
    ).limit(1)


def _source_item_time_condition(start_time: datetime | None, end_time: datetime | None) -> list:
    """publish_time 可能为空，这类条目按 created_at 参与时间过滤，避免被整段筛掉。"""
    conditions = []
    if start_time is not None:
        conditions.append(
            or_(
                SourceItem.publish_time >= start_time,
                and_(SourceItem.publish_time.is_(None), SourceItem.created_at >= start_time),
            )
        )
    if end_time is not None:
        conditions.append(
            or_(
                SourceItem.publish_time <= end_time,
                and_(SourceItem.publish_time.is_(None), SourceItem.created_at <= end_time),
            )
        )
    return conditions


def _source_item_filter_conditions(
    *,
    q: str | None = None,
    source_name: str | None = None,
    source_type: str | None = None,
    important_only: bool = False,
    tag_id: int | None = None,
    start_time: datetime | None = None,
    end_time: datetime | None = None,
    author: str | None = None,
) -> list:
    conditions = _source_item_time_condition(start_time, end_time)
    query = str(q or "").strip()
    if query:
        like_query = f"%{query}%"
        conditions.append(or_(SourceItem.title.ilike(like_query), SourceItem.content.ilike(like_query)))
    source_name_value = str(source_name or "").strip()
    if source_name_value:
        conditions.append(SourceItem.source_name == source_name_value)
    source_type_value = str(source_type or "").strip()
    if source_type_value:
        conditions.append(SourceItem.source_type == source_type_value)
    if important_only:
        conditions.append(SourceItem.is_important.is_(True))
    author_value = str(author or "").strip()
    if author_value:
        conditions.append(SourceItem.author == author_value)
    if tag_id is not None:
        conditions.append(SourceItem.id.in_(select(SourceTag.source_item_id).where(SourceTag.tag_id == tag_id)))
    return conditions


def list_source_items(
    db: Session,
    limit: int | None = 100,
    offset: int = 0,
    q: str | None = None,
    source_name: str | None = None,
    source_type: str | None = None,
    important_only: bool = False,
    tag_id: int | None = None,
    author: str | None = None,
) -> list[dict]:
    conditions = _source_item_filter_conditions(
        q=q,
        source_name=source_name,
        source_type=source_type,
        important_only=important_only,
        tag_id=tag_id,
        author=author,
    )
    stmt = select(SourceItem).where(*conditions).order_by(SourceItem.publish_time.desc().nullslast(), SourceItem.id.desc())
    if offset > 0:
        stmt = stmt.offset(offset)
    if limit is not None:
        stmt = stmt.limit(normalize_limit(limit))
    items = list(db.scalars(stmt))
    return _source_item_dicts(db, items)


def list_source_items_page(
    db: Session,
    limit: int | None = 100,
    offset: int = 0,
    q: str | None = None,
    source_name: str | None = None,
    source_type: str | None = None,
    important_only: bool = False,
    tag_id: int | None = None,
    start_time: datetime | None = None,
    end_time: datetime | None = None,
    author: str | None = None,
) -> Page[dict]:
    safe_limit = normalize_limit(limit)
    safe_offset = normalize_offset(offset)
    conditions = _source_item_filter_conditions(
        q=q,
        source_name=source_name,
        source_type=source_type,
        important_only=important_only,
        tag_id=tag_id,
        start_time=start_time,
        end_time=end_time,
        author=author,
    )
    stmt = select(SourceItem).where(*conditions).order_by(SourceItem.publish_time.desc().nullslast(), SourceItem.id.desc())
    total = count_source_items(
        db,
        q=q,
        source_name=source_name,
        source_type=source_type,
        important_only=important_only,
        tag_id=tag_id,
        start_time=start_time,
        end_time=end_time,
        author=author,
    )
    items = list(db.scalars(stmt.limit(safe_limit).offset(safe_offset)))
    return make_page(_source_item_dicts(db, items), total, safe_limit, safe_offset)


def count_source_items(
    db: Session,
    q: str | None = None,
    source_name: str | None = None,
    source_type: str | None = None,
    important_only: bool = False,
    tag_id: int | None = None,
    start_time: datetime | None = None,
    end_time: datetime | None = None,
    author: str | None = None,
) -> int:
    conditions = _source_item_filter_conditions(
        q=q,
        source_name=source_name,
        source_type=source_type,
        important_only=important_only,
        tag_id=tag_id,
        start_time=start_time,
        end_time=end_time,
        author=author,
    )
    return int(db.scalar(select(func.count()).select_from(SourceItem).where(*conditions)) or 0)


def count_source_items_by_day(db: Session, target_date: date | None = None) -> dict[str, int]:
    day = target_date or beijing_now().date()
    start_at = datetime.combine(day, time.min)
    end_at = start_at + timedelta(days=1)
    rows = db.execute(
        select(SourceItem.source_type, func.count())
        .where(
            or_(
                and_(SourceItem.publish_time >= start_at, SourceItem.publish_time < end_at),
                and_(
                    SourceItem.publish_time.is_(None),
                    SourceItem.created_at >= start_at,
                    SourceItem.created_at < end_at,
                ),
            )
        )
        .group_by(SourceItem.source_type)
    ).all()

    stats = {key: 0 for key in SOURCE_ITEM_DAILY_TYPE_GROUPS}
    stats["total"] = 0
    for source_type, count in rows:
        next_count = int(count or 0)
        stats["total"] += next_count
        for group_key, source_types in SOURCE_ITEM_DAILY_TYPE_GROUPS.items():
            if source_type in source_types:
                stats[group_key] += next_count
                break
    return stats


def get_source_item(db: Session, source_item_id: int) -> dict | None:
    item = db.get(SourceItem, source_item_id)
    return _source_item_dict(db, item) if item is not None else None


def _load_active_tag_tokens(
    db: Session,
    tag_type: str | None = None,
    tag_ids: list[int] | None = None,
) -> list[tuple[int, str, str]]:
    stmt = select(Tag.id, Tag.name).where(Tag.status == "active")
    if tag_type and tag_type != "all":
        stmt = stmt.where(has_identity(tag_type, Tag.id))
    if tag_ids is not None:
        stmt = stmt.where(Tag.id.in_(tag_ids))
    tokens: list[tuple[int, str, str]] = []
    for tag_id_val, name in db.execute(stmt):
        token = (name or "").strip()
        if not token:
            continue
        tokens.append((int(tag_id_val), token, token.casefold()))
    return tokens


def _persist_source_tag_matches_batch(
    db: Session,
    items: list[tuple[int, str, str]],
    tag_tokens: list[tuple[int, str, str]],
    overwrite: bool = False,
) -> int:
    if not items or not tag_tokens:
        return 0

    matches: list[tuple[int, int, str]] = []
    for item_id, title, content in items:
        text = f"{title}\n{content}".casefold()
        item_id_val = int(item_id)
        for tag_id_val, token, lowered_token in tag_tokens:
            if lowered_token in text:
                matches.append((item_id_val, tag_id_val, token))
    if not matches:
        return 0

    matched_item_ids = sorted({item_id for item_id, _, _ in matches})
    matched_tag_ids = sorted({tag_id_val for _, tag_id_val, _ in matches})
    existing_filter = [SourceTag.source_item_id.in_(matched_item_ids)]
    if len(matched_tag_ids) <= 500:
        existing_filter.append(SourceTag.tag_id.in_(matched_tag_ids))

    inserted = 0
    if overwrite:
        existing_map = {
            (int(row.source_item_id), int(row.tag_id)): row
            for row in db.scalars(select(SourceTag).where(*existing_filter))
        }
        for item_id, tag_id_val, token in matches:
            exists = existing_map.get((item_id, tag_id_val))
            if exists is not None:
                exists.trigger_text = token
                exists.extractor = "rule"
                exists.confidence = 1.0
                continue
            row = SourceTag(
                source_item_id=item_id,
                tag_id=tag_id_val,
                trigger_text=token,
                confidence=1.0,
                extractor="rule",
            )
            db.add(row)
            existing_map[(item_id, tag_id_val)] = row
            inserted += 1
        return inserted

    existing_pairs = {
        (int(source_item_id), int(existing_tag_id))
        for source_item_id, existing_tag_id in db.execute(
            select(SourceTag.source_item_id, SourceTag.tag_id).where(*existing_filter)
        )
    }
    for item_id, tag_id_val, token in matches:
        pair = (item_id, tag_id_val)
        if pair in existing_pairs:
            continue
        db.add(
            SourceTag(
                source_item_id=item_id,
                tag_id=tag_id_val,
                trigger_text=token,
                confidence=1.0,
                extractor="rule",
            )
        )
        existing_pairs.add(pair)
        inserted += 1
    return inserted


def persist_source_tag_matches(
    db: Session,
    item: SourceItem,
    tag_type: str | None = None,
    tag_id: int | None = None,
    tag_ids: list[int] | None = None,
    overwrite: bool = False,
) -> int:
    scoped_tag_ids = _normalize_backfill_tag_ids(tag_id, tag_ids)
    tag_tokens = _load_active_tag_tokens(db, tag_type=tag_type, tag_ids=scoped_tag_ids)
    return _persist_source_tag_matches_batch(
        db,
        [(int(item.id), item.title, item.content)],
        tag_tokens,
        overwrite=overwrite,
    )


def _parse_datetime(value: datetime | str | None) -> datetime | None:
    if value is None or isinstance(value, datetime):
        return value
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _normalize_backfill_tag_ids(tag_id: int | None = None, tag_ids: list[int] | None = None) -> list[int] | None:
    values: list[int] = []
    if tag_id is not None:
        values.append(int(tag_id))
    if tag_ids is not None:
        values.extend(int(item) for item in tag_ids if item is not None)
    normalized = sorted(set(values))
    return normalized or None


def _iter_source_item_batches(
    db: Session,
    *,
    conditions: list,
    upper_id: int,
    batch_size: int,
):
    if conditions:
        # 带时间或类型筛选时先单次查出命中主键，再按主键分批取正文，避免 PostgreSQL 每批重复扫表排序。
        matched_ids = array(
            "q",
            db.scalars(
                select(SourceItem.id)
                .where(SourceItem.id <= upper_id, *conditions)
                .order_by(SourceItem.id.asc())
            ),
        )
        for offset in range(0, len(matched_ids), batch_size):
            chunk_ids = matched_ids[offset : offset + batch_size].tolist()
            batch = [
                (int(item_id), title, content)
                for item_id, title, content in db.execute(
                    select(SourceItem.id, SourceItem.title, SourceItem.content).where(SourceItem.id.in_(chunk_ids))
                )
            ]
            if batch:
                yield batch
        return

    last_id: int | None = None
    while True:
        stmt = (
            select(SourceItem.id, SourceItem.title, SourceItem.content)
            .where(SourceItem.id <= upper_id)
            .order_by(SourceItem.id.asc())
            .limit(batch_size)
        )
        if last_id is not None:
            stmt = stmt.where(SourceItem.id > last_id)
        batch = [(int(item_id), title, content) for item_id, title, content in db.execute(stmt)]
        if not batch:
            break
        yield batch
        last_id = batch[-1][0]
        if len(batch) < batch_size:
            break


def backfill_source_tags(
    db: Session,
    tag_type: str | None = None,
    tag_id: int | None = None,
    tag_ids: list[int] | None = None,
    start_time: datetime | str | None = None,
    end_time: datetime | str | None = None,
    source_type: str | None = None,
    overwrite: bool = False,
    batch_size: int = DEFAULT_BACKFILL_SOURCE_TAGS_BATCH_SIZE,
) -> JobResult:
    from invest_assistant.modules.stock_analysis.service import (
        create_pending_stock_materials_for_source_items,
        load_active_stock_tag_map,
    )

    processed = 0
    inserted = 0
    material_inserted = 0
    max_source_item_id = db.scalar(select(func.max(SourceItem.id)))
    if max_source_item_id is None:
        db.commit()
    else:
        upper_id = int(max_source_item_id)
        effective_batch_size = batch_size if batch_size > 0 else DEFAULT_BACKFILL_SOURCE_TAGS_BATCH_SIZE
        start_dt = _parse_datetime(start_time)
        end_dt = _parse_datetime(end_time)
        conditions = _source_item_time_condition(start_dt, end_dt)
        if source_type:
            conditions.append(SourceItem.source_type == source_type)

        scoped_tag_ids = _normalize_backfill_tag_ids(tag_id, tag_ids)

        def load_matches():
            tokens = _load_active_tag_tokens(db, tag_type=tag_type, tag_ids=scoped_tag_ids)
            active_ids = [key for key, _, _ in tokens]
            return tokens, load_active_track_tag_map(db, active_ids), load_active_stock_tag_map(db, active_ids)

        revision = tag_revision(db)
        tag_tokens, track_tag_map, stock_tag_map = load_matches()
        if not tag_tokens:
            processed = int(
                db.scalar(select(func.count(SourceItem.id)).where(SourceItem.id <= upper_id, *conditions)) or 0
            )
            db.commit()
        else:
            for batch in _iter_source_item_batches(
                db,
                conditions=conditions,
                upper_id=upper_id,
                batch_size=effective_batch_size,
            ):
                # 回填可能跨越多次归属变更，每批提交后仅在版本变化时重载映射。
                if processed:
                    current = tag_revision(db)
                    if current != revision:
                        revision = current
                        tag_tokens, track_tag_map, stock_tag_map = load_matches()
                processed += len(batch)
                inserted += _persist_source_tag_matches_batch(
                    db,
                    batch,
                    tag_tokens,
                    overwrite=overwrite,
                )
                batch_item_ids = [item_id for item_id, _, _ in batch]
                material_inserted += create_pending_track_materials_for_source_items(
                    db,
                    batch_item_ids,
                    track_tag_map=track_tag_map,
                )
                create_pending_stock_materials_for_source_items(
                    db,
                    batch_item_ids,
                    stock_tag_map=stock_tag_map,
                )
                # 按批提交并清理会话缓存，防止全量回溯在低内存主机上持续占用内存。
                db.commit()
                db.expunge_all()

            if processed == 0:
                db.commit()

    return JobResult(
        success=True,
        message=f"backfilled {inserted} source tags and {material_inserted} track materials",
        processed_count=processed,
        inserted_count=inserted,
        extra={"track_material_inserted_count": material_inserted},
    )


def _normalize_extract_tags_batch_limit(value: int | str | None) -> int:
    try:
        limit = int(value or DEFAULT_EXTRACT_TAGS_BATCH_LIMIT)
    except (TypeError, ValueError):
        return DEFAULT_EXTRACT_TAGS_BATCH_LIMIT
    return limit if limit > 0 else DEFAULT_EXTRACT_TAGS_BATCH_LIMIT


def _runtime_state_int_value(value: str | None) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def extract_tags(db: Session, batch_limit: int | str | None = DEFAULT_EXTRACT_TAGS_BATCH_LIMIT) -> JobResult:
    from invest_assistant.modules.stock_analysis.service import create_pending_stock_materials_for_source_items

    limit = _normalize_extract_tags_batch_limit(batch_limit)
    state = get_runtime_state(db, EXTRACT_TAGS_STATE_NAMESPACE, EXTRACT_TAGS_SOURCE_ITEM_CURSOR_KEY)
    latest_source_item_id = int(db.scalar(select(func.max(SourceItem.id))) or 0)
    if state is None:
        set_runtime_state(
            db,
            EXTRACT_TAGS_STATE_NAMESPACE,
            EXTRACT_TAGS_SOURCE_ITEM_CURSOR_KEY,
            str(latest_source_item_id),
            value_type="int",
            ext={"initialized_from": "extract_tags"},
        )
        return JobResult(
            success=True,
            message=f"initialized source item cursor at {latest_source_item_id}",
            processed_count=0,
            inserted_count=0,
            extra={
                "old_cursor": None,
                "new_cursor": latest_source_item_id,
                "batch_limit": limit,
                "remaining_count": 0,
            },
        )

    old_cursor = _runtime_state_int_value(state.state_value)
    tag_tokens: list[tuple[int, str, str]] | None = None
    processed = 0
    inserted = 0
    track_material_inserted = 0
    stock_material_inserted = 0
    cursor = old_cursor
    while processed < limit:
        chunk_limit = min(limit - processed, DEFAULT_BACKFILL_SOURCE_TAGS_BATCH_SIZE)
        batch = [
            (int(item_id), title, content)
            for item_id, title, content in db.execute(
                select(SourceItem.id, SourceItem.title, SourceItem.content)
                .where(SourceItem.id > cursor)
                .order_by(SourceItem.id.asc())
                .limit(chunk_limit)
            )
        ]
        if not batch:
            break
        if tag_tokens is None:
            tag_tokens = _load_active_tag_tokens(db)
        processed += len(batch)
        inserted += _persist_source_tag_matches_batch(db, batch, tag_tokens)
        batch_item_ids = [item_id for item_id, _, _ in batch]
        track_material_inserted += create_pending_track_materials_for_source_items(db, batch_item_ids)
        stock_material_inserted += create_pending_stock_materials_for_source_items(db, batch_item_ids)
        cursor = batch_item_ids[-1]
        if len(batch) < chunk_limit:
            break

    if processed == 0:
        return JobResult(
            success=True,
            message="no new source items to extract tags",
            processed_count=0,
            inserted_count=0,
            extra={
                "old_cursor": old_cursor,
                "new_cursor": old_cursor,
                "batch_limit": limit,
                "remaining_count": 0,
            },
        )

    new_cursor = cursor
    remaining_count = int(db.scalar(select(func.count(SourceItem.id)).where(SourceItem.id > new_cursor)) or 0)
    set_runtime_state(
        db,
        EXTRACT_TAGS_STATE_NAMESPACE,
        EXTRACT_TAGS_SOURCE_ITEM_CURSOR_KEY,
        str(new_cursor),
        value_type="int",
        ext={
            "track_material_inserted_count": track_material_inserted,
            "stock_material_inserted_count": stock_material_inserted,
        },
        commit=False,
    )
    db.commit()
    return JobResult(
        success=True,
        message=f"extracted {inserted} source tags from {processed} new source items",
        processed_count=processed,
        inserted_count=inserted,
        extra={
            "old_cursor": old_cursor,
            "new_cursor": new_cursor,
            "batch_limit": limit,
            "remaining_count": remaining_count,
        },
    )


def _seconds_between(later: datetime, earlier: datetime) -> float:
    """计算两个时间点相差秒数：双带时区按绝对时刻相减；SQLite 丢时区时按同口径墙钟时间相减。"""
    if later.tzinfo is not None and earlier.tzinfo is not None:
        return (later - earlier).total_seconds()
    return (later.replace(tzinfo=None) - earlier.replace(tzinfo=None)).total_seconds()


def _item_heat_contribution(
    elapsed_hours: float,
    half_life_hours: float,
    source_type: str | None,
    is_important: bool,
) -> float:
    weight = HIGH_WEIGHT_MULTIPLIER if (is_important or (source_type or "") in HIGH_WEIGHT_SOURCE_TYPES) else 1.0
    decay = 0.5 ** (max(0.0, elapsed_hours) / half_life_hours)
    return weight * decay


def aggregate_heat(db: Session, now: datetime | None = None) -> JobResult:
    now = now or utc_now()
    max_delta = max(WINDOWS.values())
    raw_rows = _heat_event_rows_between(db, now - max_delta, now)
    window_hours = {window: delta.total_seconds() / 3600.0 for window, delta in WINDOWS.items()}

    buckets: dict[str, dict[int, dict]] = {window: {} for window in WINDOWS}
    for tag_id_raw, source_item_id_raw, publish_time, created_at, source_type, is_important in raw_rows:
        tag_id = int(tag_id_raw)
        source_item_id = int(source_item_id_raw)
        if publish_time is not None and _seconds_between(now, publish_time) >= 0:
            effective_time = publish_time
        else:
            effective_time = created_at or now
        elapsed_hours = _seconds_between(now, effective_time) / 3600.0
        if elapsed_hours < 0:
            continue
        for window, max_hours in window_hours.items():
            if elapsed_hours > max_hours:
                continue
            entry = buckets[window].get(tag_id)
            if entry is None:
                entry = {"trigger_count": 0, "source_ids": set(), "score": 0.0}
                buckets[window][tag_id] = entry
            entry["trigger_count"] += 1
            entry["source_ids"].add(source_item_id)
            entry["score"] += _item_heat_contribution(
                elapsed_hours,
                HEAT_HALF_LIFE_HOURS[window],
                source_type,
                bool(is_important),
            )

    inserted = 0
    for window in WINDOWS:
        db.execute(delete(TagHeatSnapshot).where(TagHeatSnapshot.window_type == window, TagHeatSnapshot.stat_time == now))
        sorted_items = sorted(
            buckets[window].items(),
            key=lambda pair: (-round(pair[1]["score"], 2), -pair[1]["trigger_count"], pair[0]),
        )
        for idx, (tag_id, stats) in enumerate(sorted_items, start=1):
            trigger_count = int(stats["trigger_count"])
            source_count = len(stats["source_ids"])
            heat_score = round(float(stats["score"]), 2)
            db.add(
                TagHeatSnapshot(
                    tag_id=tag_id,
                    window_type=window,
                    stat_time=now,
                    trigger_count=trigger_count,
                    source_count=source_count,
                    heat_score=heat_score,
                    avg_count=float(trigger_count),
                    rank_no=idx,
                )
            )
            inserted += 1
    # 三个窗口同批提交。即使全为空，也必须让读取方知道本轮已完成。
    set_runtime_state(db, "market_radar", "heat_stat_time", now.isoformat(), commit=False)
    db.commit()
    _RANKINGS_CACHE.clear()
    return JobResult(success=True, message=f"created {inserted} heat snapshots", inserted_count=inserted)


def _effective_time_between(start_at: datetime, end_at: datetime):
    """条目有效时间落在 [start_at, end_at]：publish_time 缺失或晚于统计时刻（源站时间错误）时退回入库时间 created_at。"""
    return or_(
        and_(SourceItem.publish_time >= start_at, SourceItem.publish_time <= end_at),
        and_(
            or_(SourceItem.publish_time.is_(None), SourceItem.publish_time > end_at),
            SourceItem.created_at >= start_at,
            SourceItem.created_at <= end_at,
        ),
    )


def _heat_event_rows_between(db: Session, start_at: datetime, end_at: datetime):
    return db.execute(
        select(
            SourceTag.tag_id,
            SourceTag.source_item_id,
            SourceItem.publish_time,
            SourceItem.created_at,
            SourceItem.source_type,
            SourceItem.is_important,
        )
        .join(SourceItem, SourceItem.id == SourceTag.source_item_id)
        .where(_effective_time_between(start_at, end_at))
    ).all()


EDGE_ROLES = {
    "track": ("stock", "track"),
    "hotword": ("stock", "hotword"),
    "track_hotword": ("track", "hotword"),
}


def aggregate_edges(db: Session, now: datetime | None = None) -> JobResult:
    now = now or utc_now()
    inserted = 0
    roles = identities_by_tag(db, check_status=True)
    for window, delta in WINDOWS.items():
        since = now - delta
        db.execute(delete(TagEdgeSnapshot).where(TagEdgeSnapshot.window_type == window))
        source_tags = db.execute(
            select(SourceTag.source_item_id, SourceTag.tag_id)
            .join(SourceItem, SourceItem.id == SourceTag.source_item_id)
            .where(_effective_time_between(since, now))
        ).all()
        by_source: dict[int, list[int]] = defaultdict(list)
        for source_id, tag_id in source_tags:
            by_source[int(source_id)].append(int(tag_id))
        edge_sources: dict[tuple[str, int, int], set[int]] = defaultdict(set)
        for source_id, tag_ids in by_source.items():
            by_role = defaultdict(set)
            for tag_id in tag_ids:
                for kind, participating in roles.get(tag_id, {}).items():
                    if participating:
                        by_role[kind].add(tag_id)
            for edge_type, (left, right) in EDGE_ROLES.items():
                for first in by_role[left]:
                    for second in by_role[right]:
                        if first != second:
                            edge_sources[edge_type, first, second].add(source_id)

        for (rel_type, stock_tag_id, related_tag_id), source_ids in edge_sources.items():
            count = len(source_ids)
            db.add(
                TagEdgeSnapshot(
                    stock_tag_id=stock_tag_id,
                    related_tag_id=related_tag_id,
                    related_tag_type=rel_type,
                    window_type=window,
                    stat_time=now,
                    cooccur_count=count,
                    source_count=count,
                    weight=float(count),
                    latest_source_item_id=max(source_ids),
                )
            )
            inserted += 1
    db.commit()
    return JobResult(success=True, message=f"created {inserted} edge snapshots", inserted_count=inserted)


# 同一轮快照内，归属和状态修改也会使各进程缓存失效。
_RANKINGS_CACHE: dict[tuple[str, str], tuple[tuple, list[dict]]] = {}


def latest_heat_stat_time(db: Session) -> datetime | None:
    value = db.scalar(select(RuntimeState.state_value).where(
        RuntimeState.namespace == "market_radar", RuntimeState.state_key == "heat_stat_time"
    ))
    if not value:
        # 首次运行新版聚合前，沿用全市场最后一轮快照时间。
        return db.scalar(select(func.max(TagHeatSnapshot.stat_time)))
    stat = datetime.fromisoformat(value)
    return stat.replace(tzinfo=None) if db.get_bind().dialect.name == "sqlite" else stat


def cached_latest_rankings(db: Session, tag_type: str, window: str) -> list[dict]:
    if window not in WINDOWS:
        raise TagError("不支持的排名时间窗口")
    if tag_type != "all" and tag_type not in OWNERS:
        raise TagError("未知标签类别")
    latest_stat = latest_heat_stat_time(db)
    if latest_stat is None:
        return []
    version = (db.get_bind(), latest_stat, tag_revision(db))
    cached = _RANKINGS_CACHE.get((tag_type, window))
    if cached is not None and cached[0] == version:
        return cached[1]
    rows = latest_rankings(db, tag_type, window, latest_stat)
    _RANKINGS_CACHE[(tag_type, window)] = (version, rows)
    return rows


def latest_rankings(db: Session, tag_type: str, window: str, latest_stat: datetime | None = None) -> list[dict]:
    latest_stat = latest_stat or latest_heat_stat_time(db)
    if latest_stat is None:
        return []
    rows = db.execute(_rank_query(window, latest_stat, tag_type)).all()
    if not rows:
        return []
    previous_stat = rank_change_reference_stat_time(db, window, latest_stat)
    previous_ranks = {}
    if previous_stat is not None:
        previous_ranks = _rank_no_by_tag_for_snapshot(db, window, previous_stat, tag_type)
    tags = tag_payloads(db, (tag for _, tag in rows))
    result = []
    for current_rank_no, (snapshot, tag) in enumerate(rows, start=1):
        snapshot_data = _snapshot_dict(snapshot)
        snapshot_data["rank_no"] = current_rank_no
        movement = _rank_movement_dict(previous_ranks.get(snapshot.tag_id), current_rank_no)
        result.append(dict(snapshot_data, **movement, tag=tags[tag.id]))
    return result


def tag_trend(db: Session, tag_id: int, window_type: str = DEFAULT_HEAT_WINDOW, limit: int | None = None) -> list[TagHeatSnapshot]:
    """标签热度趋势。一个标签在同一时刻会有 24h/7d/30d 三条快照，必须按窗口过滤，否则序列是混窗口的。"""
    if window_type not in WINDOWS:
        raise ValueError(f"unsupported window_type: {window_type}")
    stmt = (
        select(TagHeatSnapshot)
        .where(TagHeatSnapshot.tag_id == tag_id, TagHeatSnapshot.window_type == window_type)
        .order_by(TagHeatSnapshot.stat_time.desc())
    )
    if limit is not None:
        stmt = stmt.limit(max(1, int(limit)))
    return list(reversed(list(db.scalars(stmt))))


def tag_trend_points(db: Session, tag_id: int, window_type: str, tag_type: str = "all") -> list[dict]:
    """Web 趋势图用：只取该标签最近一个快照往前 TREND_RANGES 的跨度，点数超过 TREND_MAX_POINTS 时降采样。"""
    if window_type not in WINDOWS:
        raise ValueError(f"unsupported window_type: {window_type}")
    scope = (TagHeatSnapshot.tag_id == tag_id, TagHeatSnapshot.window_type == window_type)
    end_at = db.scalar(select(func.max(TagHeatSnapshot.stat_time)).where(*scope))
    if end_at is None:
        return []
    start_at = end_at - TREND_RANGES[window_type]
    rows = db.execute(
        select(TagHeatSnapshot.stat_time, TagHeatSnapshot.heat_score, TagHeatSnapshot.trigger_count, TagHeatSnapshot.rank_no)
        .where(*scope, TagHeatSnapshot.stat_time >= start_at)
        .order_by(TagHeatSnapshot.stat_time.asc())
    ).all()
    if len(rows) > TREND_MAX_POINTS:
        bucket_seconds = TREND_RANGES[window_type].total_seconds() / TREND_MAX_POINTS
        last_by_bucket = {}
        for row in rows:
            bucket = min(int((row.stat_time - start_at).total_seconds() // bucket_seconds), TREND_MAX_POINTS - 1)
            last_by_bucket[bucket] = row
        rows = list(last_by_bucket.values())
    if not rows:
        return []
    current = latest_heat_stat_time(db)
    times = [row.stat_time for row in rows if row.trigger_count >= min_ranking_hits(window_type)
             and (row.stat_time != end_at or row.stat_time == current)]
    positions = tag_rank_positions(db, tag_type, window_type, {tag_id}, times)
    return [
        {"stat_time": row.stat_time, "heat_score": row.heat_score, "trigger_count": row.trigger_count,
         "rank_no": positions.get((tag_id, row.stat_time))}
        for row in rows
    ]


def rank_change_reference_stat_time(db: Session, window: str, latest_stat: datetime, *extra_conditions) -> datetime | None:
    baseline = RANK_CHANGE_BASELINES.get(window)
    tolerance = RANK_CHANGE_REFERENCE_TOLERANCES.get(window)
    if baseline is None or tolerance is None:
        return None
    target = latest_stat - baseline
    lower_bound = target - tolerance
    return db.scalar(
        select(TagHeatSnapshot.stat_time)
        .where(
            TagHeatSnapshot.window_type == window,
            TagHeatSnapshot.stat_time <= target,
            TagHeatSnapshot.stat_time >= lower_bound,
            *extra_conditions,
        )
        .distinct()
        .order_by(TagHeatSnapshot.stat_time.desc())
        .limit(1)
    )


_RANK_ORDER = (TagHeatSnapshot.rank_no, TagHeatSnapshot.tag_id)


def _heat_scope(window: str, tag_type: str, snapshot=TagHeatSnapshot):
    stmt = select(snapshot, Tag).join(Tag, Tag.id == snapshot.tag_id).where(
        snapshot.window_type == window, Tag.status == "active"
    )
    if tag_type != "all":
        stmt = stmt.where(has_identity(tag_type, Tag.id, participating=True))
    return stmt


def latest_tag_heats(db: Session, tag_type: str, window: str, tag_ids: set[int], stat_time: datetime) -> dict:
    """只读取本轮有效预警目标的快照，不要求达到上榜门槛。"""
    snap = TagHeatSnapshot
    stmt = _heat_scope(window, tag_type).where(snap.stat_time == stat_time).with_only_columns(
        snap.tag_id, Tag.name, snap.heat_score, snap.trigger_count
    )
    return {
        row.tag_id: row for batch in id_batches(tag_ids)
        for row in db.execute(stmt.where(snap.tag_id.in_(batch)))
    }


def min_ranking_hits(window: str) -> int:
    return 2 if window == "24h" else 0


def _ranked_snapshots(window: str, tag_type: str, snapshot=TagHeatSnapshot):
    stmt = _heat_scope(window, tag_type, snapshot)
    if minimum := min_ranking_hits(window):
        stmt = stmt.where(snapshot.trigger_count >= minimum)
    return stmt


def tag_rank_positions(db: Session, tag_type: str, window: str, tag_ids: set[int],
                       stat_times: list[datetime]) -> dict[tuple[int, datetime], int]:
    """趋势与预警只取指定标签的名次，不组装完整榜单。"""
    if not tag_ids or not stat_times:
        return {}
    snap = TagHeatSnapshot
    scope = _ranked_snapshots(window, tag_type)
    if len(tag_ids) == 1:
        # 每个采样时刻只数排在目标之前的有效标签，避免按全时段最差名次扫描。
        target = aliased(snap)
        count = scope.with_only_columns(func.count()).where(
            snap.stat_time == target.stat_time, snap.rank_no <= target.rank_no,
            or_(snap.rank_no < target.rank_no, snap.tag_id <= target.tag_id),
        ).correlate(target).scalar_subquery()
        stmt = _ranked_snapshots(window, tag_type, target).where(
            target.tag_id == next(iter(tag_ids)), target.stat_time.in_(stat_times)
        ).with_only_columns(target.tag_id, target.stat_time, count)
        return {(key, stat): rank for key, stat, rank in db.execute(stmt)}

    # 多个预警目标按时间分区一次排名，再过滤目标，避免逐标签计算。
    ranks = scope.where(snap.stat_time.in_(stat_times)).with_only_columns(
        snap.tag_id, snap.stat_time,
        func.row_number().over(partition_by=snap.stat_time, order_by=_RANK_ORDER).label("position"),
    ).subquery()
    return {(key, stat): rank for batch in id_batches(tag_ids)
            for key, stat, rank in db.execute(select(ranks).where(ranks.c.tag_id.in_(batch)))}


def _rank_query(window: str, stat_time: datetime, tag_type: str):
    return _ranked_snapshots(window, tag_type).where(TagHeatSnapshot.stat_time == stat_time).order_by(*_RANK_ORDER)


def _rank_no_by_tag_for_snapshot(db: Session, window: str, stat_time: datetime, tag_type: str) -> dict[int, int]:
    stmt = _rank_query(window, stat_time, tag_type).with_only_columns(TagHeatSnapshot.tag_id)
    return {tag_id: index for index, tag_id in enumerate(db.scalars(stmt), start=1)}


def graph_edges(db: Session, related_type: str, window: str) -> dict:
    latest_stat = db.scalar(select(func.max(TagEdgeSnapshot.stat_time)).where(TagEdgeSnapshot.window_type == window))
    if latest_stat is None:
        return {"nodes": [], "edges": []}
    edges = list(
        db.scalars(
            select(TagEdgeSnapshot)
            .where(TagEdgeSnapshot.window_type == window, TagEdgeSnapshot.related_tag_type == related_type, TagEdgeSnapshot.stat_time == latest_stat)
            .order_by(TagEdgeSnapshot.weight.desc())
        )
    )
    tag_ids = {edge.stock_tag_id for edge in edges} | {edge.related_tag_id for edge in edges}
    roles = identities_by_tag(db, tag_ids, check_status=True)
    tags = {
        tag.id: tag_payload(tag, roles[tag.id])
        for ids in id_batches(tag_ids)
        for tag in db.scalars(select(Tag).where(Tag.id.in_(ids)))
    }
    left, right = EDGE_ROLES[related_type]
    nodes = {}
    result = []
    for edge in edges:
        first, second = (edge.stock_tag_id, left), (edge.related_tag_id, right)
        if first[0] == second[0] or not roles[first[0]].get(left) or not roles[second[0]].get(right):
            continue
        for key in (first, second):
            nodes[key] = dict(tags[key[0]], role=key[1])
        result.append({
            "stock_tag": nodes[first], "related_tag": nodes[second], "weight": edge.weight,
            "source_count": edge.source_count, "latest_source_item_id": edge.latest_source_item_id,
        })
    return {"nodes": list(nodes.values()), "edges": result}


def _normalize_ai_suggestion_text(value: str | None) -> str:
    return str(value or "").strip().casefold()


def ai_tag_suggestion_text_exists(db: Session, suggested_text: str) -> bool:
    normalized = _normalize_ai_suggestion_text(suggested_text)
    if not normalized:
        return False
    existing_names = db.scalars(select(AiTagSuggestion.suggested_text))
    return any(_normalize_ai_suggestion_text(name) == normalized for name in existing_names)


def create_ai_tag_suggestion(db: Session, payload: AiTagSuggestionCreate) -> AiTagSuggestion:
    if ai_tag_suggestion_text_exists(db, payload.suggested_text):
        raise ValueError("ai tag suggestion already exists")
    item = AiTagSuggestion(**payload.model_dump())
    db.add(item)
    db.commit()
    db.refresh(item)
    return item


def list_ai_tag_suggestions(db: Session) -> list[AiTagSuggestion]:
    return list(db.scalars(select(AiTagSuggestion).order_by(AiTagSuggestion.created_at.desc(), AiTagSuggestion.id.desc())))


def list_ai_tag_suggestions_page(
    db: Session,
    status: str | None = None,
    q: str | None = None,
    limit: int | None = 50,
    offset: int = 0,
    sort: str | None = None,
) -> Page[AiTagSuggestion]:
    safe_limit = normalize_limit(limit)
    safe_offset = normalize_offset(offset)
    order_by = [AiTagSuggestion.created_at.desc(), AiTagSuggestion.id.desc()]
    if sort == "rejected_count_desc":
        order_by.insert(0, AiTagSuggestion.rejected_count.desc())
    elif sort == "rejected_count_asc":
        order_by.insert(0, AiTagSuggestion.rejected_count.asc())
    stmt = select(AiTagSuggestion).order_by(*order_by)
    count_stmt = select(func.count(AiTagSuggestion.id))
    if status:
        stmt = stmt.where(AiTagSuggestion.status == status)
        count_stmt = count_stmt.where(AiTagSuggestion.status == status)
    query = str(q or "").strip()
    if query:
        condition = AiTagSuggestion.suggested_text.ilike(f"%{query}%")
        stmt = stmt.where(condition)
        count_stmt = count_stmt.where(condition)
    total = int(db.scalar(count_stmt) or 0)
    items = list(db.scalars(stmt.limit(safe_limit).offset(safe_offset)))
    return make_page(items, total, safe_limit, safe_offset)


def count_ai_tag_suggestions(db: Session, status: str | None = None) -> int:
    stmt = select(func.count(AiTagSuggestion.id))
    if status:
        stmt = stmt.where(AiTagSuggestion.status == status)
    return int(db.scalar(stmt) or 0)


def get_ai_tag_suggestion(db: Session, suggestion_id: int) -> AiTagSuggestion | None:
    return db.get(AiTagSuggestion, suggestion_id)


def approve_ai_tag_suggestion(db: Session, suggestion: AiTagSuggestion, payload: AiTagSuggestionApprove) -> AiTagSuggestion:
    with tag_write(db):
        db.refresh(suggestion, with_for_update=True)
        if suggestion.status != "pending":
            raise TagError("推荐词已处理", 409)
        final_name = normalized_name(
            (payload.final_tag_name or "").strip() or (suggestion.final_tag_name or "").strip() or suggestion.suggested_text
        )
        kind, object_id = payload.target_type, payload.target_id
        if kind not in OWNERS:
            raise ValueError("target_type must be stock, track, or hotword")
        if object_id is None:
            if kind == "stock":
                raise ValueError("target_id is required for stock")
            target_name = (payload.target_name or "").strip() or final_name
            if kind == "track":
                from invest_assistant.modules.track_discovery.schemas import TrackCreate
                from invest_assistant.modules.track_discovery.service import ensure_track

                owner, reused = ensure_track(db, TrackCreate(name=target_name))
            else:
                owner, reused = _ensure_hotword(db, HotwordCreate(name=target_name))
            object_id = owner.id
            # 推荐词与对象同名时只建立一次归属，保留审核来源。
            if not reused and owner.name.lower() != final_name.lower():
                attach_tag(db, kind, object_id, owner.name)
        _, tag = attach_tag(db, kind, object_id, final_name, "ai")
        suggestion.final_tag_name = tag.name
        suggestion.final_tag_id = tag.id
        suggestion.status = "approved"
    return suggestion


def reject_ai_tag_suggestion(db: Session, suggestion: AiTagSuggestion) -> AiTagSuggestion:
    with tag_write(db):
        db.refresh(suggestion, with_for_update=True)
        if suggestion.status != "pending":
            raise TagError("推荐词已处理", 409)
        suggestion.status = "rejected"
        suggestion.rejected_count = int(suggestion.rejected_count or 0) + 1
    return suggestion


def restore_ai_tag_suggestion(db: Session, suggestion: AiTagSuggestion) -> AiTagSuggestion:
    with tag_write(db):
        db.refresh(suggestion, with_for_update=True)
        if suggestion.status != "rejected":
            raise ValueError("suggestion is not rejected")
        suggestion.status = "pending"
    return suggestion


def _source_item_dicts(db: Session, items: list[SourceItem]) -> list[dict]:
    tags_by_item = _source_tags_by_item(db, [item.id for item in items])
    return [_source_item_dict_from_tags(item, tags_by_item.get(item.id, [])) for item in items]


def _source_tags_by_item(db: Session, source_item_ids: list[int]) -> dict[int, list[dict]]:
    if not source_item_ids:
        return {}
    rows = db.execute(
        select(SourceTag, Tag)
        .join(Tag, Tag.id == SourceTag.tag_id)
        .where(SourceTag.source_item_id.in_(source_item_ids))
        .order_by(SourceTag.source_item_id.asc(), Tag.name.asc())
    ).all()
    tags_by_item: dict[int, list[dict]] = defaultdict(list)
    tags = tag_payloads(db, (tag for _, tag in rows))
    for source_tag, tag in rows:
        tags_by_item[int(source_tag.source_item_id)].append(
            {
                "id": source_tag.id,
                "source_item_id": source_tag.source_item_id,
                "tag_id": source_tag.tag_id,
                "trigger_text": source_tag.trigger_text,
                "confidence": source_tag.confidence,
                "extractor": source_tag.extractor,
                "created_at": source_tag.created_at,
                "tag": tags[tag.id],
            }
        )
    return tags_by_item


def _source_item_dict(db: Session, item: SourceItem) -> dict:
    return _source_item_dict_from_tags(item, _source_tags_by_item(db, [item.id]).get(item.id, []))


def _source_item_dict_from_tags(item: SourceItem, source_tags: list[dict]) -> dict:
    return {
        "id": item.id,
        "source_type": item.source_type,
        "source_name": item.source_name,
        "title": item.title,
        "content": item.content,
        "source_url": item.source_url,
        "publish_time": item.publish_time,
        "related_type": item.related_type,
        "related_id": item.related_id,
        "is_important": item.is_important,
        "author": item.author,
        "created_at": item.created_at,
        "source_tags": source_tags,
    }


def _hotword_dicts(db: Session, rows: list[Hotword], *, include_owners: bool = False,
                   include_inactive_tags: bool = True) -> list[dict]:
    bindings = bindings_by_owner(db, "hotword", (row.id for row in rows), include_owners=include_owners,
                                 include_inactive=include_inactive_tags)
    return [{
        "id": row.id, "name": row.name, "description": row.description, "status": row.status,
        "tags": bindings[row.id], "created_at": row.created_at, "updated_at": row.updated_at,
    } for row in rows]


def _snapshot_dict(snapshot: TagHeatSnapshot) -> dict:
    return {
        "id": snapshot.id,
        "tag_id": snapshot.tag_id,
        "window_type": snapshot.window_type,
        "stat_time": snapshot.stat_time,
        "trigger_count": snapshot.trigger_count,
        "source_count": snapshot.source_count,
        "heat_score": snapshot.heat_score,
        "avg_count": snapshot.avg_count,
        "rank_no": snapshot.rank_no,
        "created_at": snapshot.created_at,
    }


def _rank_movement_dict(previous_rank: int | None, current_rank_no: int) -> dict:
    if previous_rank is None:
        return {"previous_rank_no": None, "rank_change": None, "rank_movement": "new"}
    rank_change = previous_rank - current_rank_no
    if rank_change > 0:
        movement = "up"
    elif rank_change < 0:
        movement = "down"
    else:
        movement = "flat"
    return {"previous_rank_no": previous_rank, "rank_change": rank_change, "rank_movement": movement}


def ai_suggestion_from_hotword_payload(name: str, score: int | float | None, reason: str | None, ext: dict | None = None) -> AiTagSuggestionCreate:
    return AiTagSuggestionCreate(
        suggested_text=name,
        score=float(score) if score is not None else None,
        reason=reason,
        ext_json=dumps(ext or {}, ensure_ascii=False),
    )
