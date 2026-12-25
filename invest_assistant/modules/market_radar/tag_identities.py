"""标签身份只从有效归属读取。对象归档保留占用，但不参加分类统计。"""

from collections import defaultdict
from collections.abc import Iterable
from contextlib import contextmanager
from uuid import uuid4

from sqlalchemy import and_, func, literal, select, text, union_all
from sqlalchemy.orm import Session

from invest_assistant.modules.basic.stock_master.models import Stock
from invest_assistant.modules.basic.system_config.models import RuntimeState
from invest_assistant.modules.basic.system_config.service import set_runtime_state
from invest_assistant.modules.market_radar.models import Hotword, HotwordTagRelation, StockTagRelation, Tag, TrackTagRelation
from invest_assistant.modules.stock_analysis.models import StockPoolItem
from invest_assistant.modules.track_discovery.models import Track

# 这里的顺序也是接口 types 的稳定顺序。
OWNERS = {
    "stock": (StockTagRelation, StockTagRelation.stock_id, Stock, Stock.stock_name),
    "track": (TrackTagRelation, TrackTagRelation.track_id, Track, Track.name),
    "hotword": (HotwordTagRelation, HotwordTagRelation.hotword_id, Hotword, Hotword.name),
}


class TagError(Exception):
    def __init__(self, message: str, status: int = 400, **context):
        super().__init__(message)
        self.status = status
        self.detail = {"message": message, **context}


@contextmanager
def tag_write(db: Session):
    """低频归属维护共用事务锁，覆盖尚无标签行的首次创建及回填请求合并。"""
    try:
        conn = db.connection()
        if conn.dialect.name == "postgresql":
            db.execute(text("SELECT pg_advisory_xact_lock(hashtext('liuli.tag.ownership'))"))
        elif conn.dialect.name == "sqlite" and not conn.connection.driver_connection.in_transaction:
            conn.exec_driver_sql("BEGIN IMMEDIATE")
        yield
        db.commit()
    except Exception:
        db.rollback()
        raise


def invalidate_rankings(db: Session) -> None:
    set_runtime_state(db, "market_radar", "tag_revision", uuid4().hex, commit=False)


def tag_revision(db: Session) -> str | None:
    return db.scalar(select(RuntimeState.state_value).where(
        RuntimeState.namespace == "market_radar", RuntimeState.state_key == "tag_revision"
    ))


INACTIVE_STATUSES = ("archived", "disabled")


def participation_changed(before: str, after: str) -> bool:
    return (before in INACTIVE_STATUSES) != (after in INACTIVE_STATUSES)


def business_conditions(kind: str):
    _, _, entity, _ = OWNERS[kind]
    conditions = [entity.status.not_in(INACTIVE_STATUSES)]
    if kind == "stock":
        conditions.append(~select(StockPoolItem.id).where(
            StockPoolItem.stock_id == Stock.id, StockPoolItem.status.in_(INACTIVE_STATUSES)
        ).exists())
    return conditions


def has_identity(kind: str, tag_id, *, participating: bool = False):
    if kind not in OWNERS:
        raise TagError("未知标签类别")
    relation, owner_id, entity, _ = OWNERS[kind]
    query = select(relation.id).where(relation.tag_id == tag_id, relation.status == "active")
    if participating:
        query = query.join(entity, entity.id == owner_id).where(*business_conditions(kind))
    return query.exists()


def id_batches(ids: Iterable):
    # 三个 UNION 分支各绑定一组 ID，预留状态与类别的参数空间。
    values = list(dict.fromkeys(ids))
    for offset in range(0, len(values), 300):
        yield values[offset:offset + 300]


def identities_by_tag(db: Session, tag_ids: Iterable[int] | None = None, *,
                      include_owners: bool = False, check_status: bool = False) -> dict[int, dict]:
    """普通读取只查关系表。管理页追加对象信息，图谱一次读取身份和参与资格。"""
    grouped = defaultdict(dict)
    for batch in (None,) if tag_ids is None else id_batches(tag_ids):
        statements = []
        for kind, (relation, owner_id, entity, name) in OWNERS.items():
            stmt = select(relation.tag_id, literal(kind)).select_from(relation).where(relation.status == "active")
            if batch is not None:
                stmt = stmt.where(relation.tag_id.in_(batch))
            if include_owners or check_status:
                stmt = stmt.join(entity, entity.id == owner_id)
            if include_owners:
                stmt = stmt.add_columns(owner_id.label("owner_id"), name.label("owner_name"))
            if check_status:
                stmt = stmt.join(Tag, Tag.id == relation.tag_id).add_columns(
                    and_(Tag.status == "active", *business_conditions(kind)).label("participating")
                )
            statements.append(stmt)
        for row in db.execute(union_all(*statements)):
            tag_id, kind = row[:2]
            if include_owners:
                grouped[tag_id][kind] = {"kind": kind, "id": row.owner_id, "name": row.owner_name}
            else:
                grouped[tag_id][kind] = row.participating if check_status else True
    return grouped


def tag_payload(tag: Tag, identities: dict, *, include_owners: bool = False) -> dict:
    types = [kind for kind in OWNERS if kind in identities]
    result = {
        "id": tag.id, "name": tag.name, "source": tag.source, "status": tag.status,
        "types": types, "created_at": tag.created_at, "updated_at": tag.updated_at,
    }
    if include_owners:
        result["owners"] = [identities[kind] for kind in types]
    return result


def tag_payloads(db: Session, tags: Iterable[Tag], *, include_owners: bool = False, all_tags: bool = False) -> dict[int, dict]:
    by_id = {tag.id: tag for tag in tags}
    roles = identities_by_tag(db, None if all_tags else by_id, include_owners=include_owners)
    return {key: tag_payload(tag, roles[key], include_owners=include_owners) for key, tag in by_id.items()}


def normalized_name(name: str) -> str:
    value = (name or "").strip()
    if not value or len(value) > 128:
        raise TagError("名称须为 1 至 128 个字符")
    return value


def named(column, value: str):
    return func.lower(func.trim(column)) == func.lower(value.strip())


def ensure_tag(db: Session, name: str, source: str | None = None) -> Tag:
    name = normalized_name(name)
    tag = db.scalar(select(Tag).where(named(Tag.name, name)).execution_options(populate_existing=True))
    if tag is None:
        tag = Tag(name=name, source=source, status="active")
        db.add(tag)
        db.flush()
    return tag


def bindings_by_owner(db: Session, kind: str, owner_ids: Iterable[int], *,
                      include_owners: bool = False, include_inactive: bool = True) -> dict[int, list[dict]]:
    relation, owner_id, _, _ = OWNERS[kind]
    stmt = select(owner_id, relation, Tag).join(Tag, Tag.id == relation.tag_id).order_by(Tag.name, Tag.id)
    if not include_inactive:
        stmt = stmt.where(relation.status == "active", Tag.status == "active")
    rows = []
    for batch in id_batches(owner_ids):
        rows.extend(db.execute(stmt.where(owner_id.in_(batch))))
    payloads = tag_payloads(db, (tag for _, _, tag in rows), include_owners=include_owners)
    grouped = defaultdict(list)
    for key, row, tag in rows:
        grouped[key].append(binding_payload(row, payloads[tag.id]))
    return grouped


def binding_payload(row, tag: dict) -> dict:
    return {
        "id": row.id, "tag": tag, "source": row.source, "status": row.status,
        "created_at": row.created_at, "updated_at": row.updated_at,
    }
