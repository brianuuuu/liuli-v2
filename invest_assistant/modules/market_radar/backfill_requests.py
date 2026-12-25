from datetime import timedelta

from sqlalchemy import func, literal, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from invest_assistant.modules.basic.job_center.models import JobRunRequest
from invest_assistant.modules.market_radar.models import SourceItem, SourceTag, StockTagRelation, Tag
from invest_assistant.modules.market_radar.tag_identities import (
    INACTIVE_STATUSES, OWNERS, id_batches, identities_by_tag, invalidate_rankings, participation_changed,
)
from invest_assistant.modules.stock_analysis.models import StockMaterial, StockPoolItem
from invest_assistant.modules.track_discovery.models import TrackMaterial
from invest_assistant.shared.db_types import dumps_json, loads_json
from invest_assistant.shared.time_utils import utc_now

BACKFILL_JOB_NAME = "market_radar.backfill_source_tags"


# 按回溯范围从宽到窄排列，None 表示全量。
WINDOW_DAYS = {"stock": None, "track": 365, "hotword": 30}


def refresh_participation(db: Session, kind: str, owner_id: int, before: str, after: str) -> None:
    if participation_changed(before, after):
        invalidate_rankings(db)
        if before in INACTIVE_STATUSES:
            restore_materials(db, kind, [owner_id])


def _material_insert(db: Session, kind: str):
    table = {"stock": StockMaterial, "track": TrackMaterial}[kind].__table__
    keys = [OWNERS[kind][1].key, "material_type", "material_id"]
    insert = pg_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
    return insert(table).on_conflict_do_nothing(index_elements=keys), keys


def insert_pending_materials(db: Session, kind: str, pairs: set[tuple[int, int]]) -> int:
    """批量写入，仅统计实际新增的材料，保留并发恢复和人工审核结果。"""
    if not pairs:
        return 0
    stmt, keys = _material_insert(db, kind)
    rows = [
        {keys[0]: owner_id, "material_type": "source_item", "material_id": item_id}
        for owner_id, item_id in sorted(pairs)
    ]
    return sum(1 for _ in db.scalars(stmt.returning(stmt.table.c.id), rows))


def restore_materials(db: Session, kind: str, owner_ids: list[int]) -> None:
    """只补当前有效归属已命中的材料，跳过已有判断和仍在归档的对象。"""
    relation, owner, entity, _ = OWNERS[kind]
    db.flush()
    stmt, keys = _material_insert(db, kind)
    hits = (
        select(owner, literal("source_item"), SourceTag.source_item_id)
        .select_from(relation).join(entity, entity.id == owner)
        .join(Tag, Tag.id == relation.tag_id).join(SourceTag, SourceTag.tag_id == Tag.id)
        .where(relation.status == "active", Tag.status == "active", entity.status.not_in(INACTIVE_STATUSES))
        .distinct().order_by(owner, SourceTag.source_item_id)
    )
    if kind == "stock":
        hits = hits.join(StockPoolItem, StockPoolItem.stock_id == owner).where(
            StockPoolItem.status.not_in(INACTIVE_STATUSES)
        )
    else:
        start = utc_now() - timedelta(days=WINDOW_DAYS["track"])
        hits = hits.join(SourceItem, SourceItem.id == SourceTag.source_item_id).where(
            func.coalesce(SourceItem.publish_time, SourceItem.created_at) >= start
        )

    for ids in id_batches(sorted(owner_ids)):
        db.execute(stmt.from_select(keys, hits.where(owner.in_(ids))))


def _pending_requests(db: Session):
    stmt = (
        select(JobRunRequest)
        .where(
            JobRunRequest.job_name == BACKFILL_JOB_NAME,
            JobRunRequest.status == "pending",
            JobRunRequest.requested_by.is_(None),
        )
        .order_by(JobRunRequest.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    for request in db.scalars(stmt):
        params = loads_json(request.params_json) or {}
        if not params.get("automatic") or params.get("overwrite") or params.get("source_type") or params.get("end_time"):
            continue
        ids = set(params.get("tag_ids") or [])
        if ids and params.get("tag_type") in WINDOW_DAYS:
            yield request, params, ids


def enqueue_tag_backfill(db: Session, tag: Tag) -> None:
    if tag.status != "active":
        return
    _enqueue(db, {tag.id}, set(identities_by_tag(db, [tag.id])[tag.id]))


def enqueue_stock_backfill(db: Session, stock_id: int) -> None:
    """首次入池时，池外已绑定的同名词和别名也需要补材料。"""
    ids = set(db.scalars(
        select(Tag.id).join(StockTagRelation, StockTagRelation.tag_id == Tag.id)
        .where(StockTagRelation.stock_id == stock_id, StockTagRelation.status == "active", Tag.status == "active")
    ))
    if ids:
        _enqueue(db, ids, {"stock"})


def _enqueue(db: Session, tag_ids: set[int], kinds: set[str]) -> None:
    pending = list(_pending_requests(db))
    kinds.update(params["tag_type"] for _, params, ids in pending if tag_ids & ids)
    scope = next((kind for kind in WINDOW_DAYS if kind in kinds), "hotword")
    days = WINDOW_DAYS[scope]
    start = (utc_now() - timedelta(days=days)).isoformat() if days else None
    target = None
    merged = tag_ids.copy()
    for request, params, ids in pending:
        same_scope = params["tag_type"] == scope
        if not same_scope and tag_ids.isdisjoint(ids):
            continue
        previous = params.get("start_time")
        start = min(start, previous) if start and previous else None
        if same_scope:
            merged.update(ids)
        elif ids - tag_ids:
            params["tag_ids"] = sorted(ids - tag_ids)
            request.params_json = dumps_json(params)
            continue
        if target is None:
            target = request
        else:
            db.delete(request)

    if target is None:
        target = JobRunRequest(job_name=BACKFILL_JOB_NAME, requested_by=None)
        db.add(target)
    params = {"tag_type": scope, "tag_ids": sorted(merged), "overwrite": False, "automatic": True}
    if start:
        params["start_time"] = start
    target.params_json = dumps_json(params)
    db.flush()
