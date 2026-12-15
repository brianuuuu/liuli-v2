from collections.abc import Iterable
from datetime import date, datetime, time, timedelta
from typing import Generic, TypeVar

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from invest_assistant.shared.time_utils import BEIJING_TZ

T = TypeVar("T")

DEFAULT_LIMIT = 50
MAX_LIMIT = 100
POSITIVE_MATERIAL_DIRECTIONS = frozenset({"positive", "support"})
NEGATIVE_MATERIAL_DIRECTIONS = frozenset({"negative", "weaken"})


class PageParams(BaseModel):
    page: int = Field(default=1, ge=1)
    page_size: int = Field(default=20, ge=1, le=100)

    @property
    def offset(self) -> int:
        return (self.page - 1) * self.page_size


class Page(BaseModel, Generic[T]):
    items: list[T]
    total: int
    limit: int
    offset: int
    has_more: bool
    model_config = ConfigDict(arbitrary_types_allowed=True)


class DayMaterialStat(BaseModel):
    day: str
    total: int
    positive: int
    negative: int


class MaterialPage(Page[T], Generic[T]):
    day_stats: list[DayMaterialStat] = Field(default_factory=list)


def normalize_limit(limit: int | None, default: int = DEFAULT_LIMIT, maximum: int = MAX_LIMIT) -> int:
    value = default if limit is None else int(limit)
    return max(1, min(value, maximum))


def normalize_offset(offset: int | None) -> int:
    return max(0, int(offset or 0))


def make_page(items: list[T], total: int, limit: int, offset: int) -> Page[T]:
    safe_limit = normalize_limit(limit)
    safe_offset = normalize_offset(offset)
    return Page(
        items=items,
        total=int(total or 0),
        limit=safe_limit,
        offset=safe_offset,
        has_more=safe_offset + len(items) < int(total or 0),
    )


def make_material_page(
    items: list[T],
    total: int,
    limit: int,
    offset: int,
    day_stats: list[DayMaterialStat] | None = None,
) -> MaterialPage[T]:
    safe_limit = normalize_limit(limit)
    safe_offset = normalize_offset(offset)
    return MaterialPage(
        items=items,
        total=int(total or 0),
        limit=safe_limit,
        offset=safe_offset,
        has_more=safe_offset + len(items) < int(total or 0),
        day_stats=day_stats or [],
    )


def to_beijing_date(value: datetime | date | str | None) -> date | None:
    """将数据库返回的 aware/naive 时间或 SQLite COALESCE 字符串统一折算为北京自然日。"""
    if value is None:
        return None
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        try:
            value = datetime.fromisoformat(text.replace("Z", "+00:00"))
        except ValueError:
            try:
                return date.fromisoformat(text[:10])
            except ValueError:
                return None
    if isinstance(value, datetime):
        return value.astimezone(BEIJING_TZ).date() if value.tzinfo else value.date()
    return value


def material_day_window(days: set[date]) -> tuple[datetime, datetime]:
    """给北京自然日起止各多留 1 天缓冲，兼容 SQLite/PostgreSQL 时区偏移后由 Python 精确过滤。"""
    start = datetime.combine(min(days) - timedelta(days=1), time.min, tzinfo=BEIJING_TZ)
    end = datetime.combine(max(days) + timedelta(days=2), time.min, tzinfo=BEIJING_TZ)
    return start, end


def build_material_day_stats(
    rows: Iterable[tuple[datetime | date | str | None, str | None]],
    target_days: set[date],
) -> list[DayMaterialStat]:
    if not target_days:
        return []
    buckets: dict[date, list[int]] = {day: [0, 0, 0] for day in target_days}
    for timestamp, direction in rows:
        day = to_beijing_date(timestamp)
        if day not in buckets:
            continue
        counts = buckets[day]
        counts[0] += 1
        if direction in POSITIVE_MATERIAL_DIRECTIONS:
            counts[1] += 1
        elif direction in NEGATIVE_MATERIAL_DIRECTIONS:
            counts[2] += 1
    return [
        DayMaterialStat(day=day.isoformat(), total=counts[0], positive=counts[1], negative=counts[2])
        for day, counts in sorted(buckets.items(), key=lambda pair: pair[0], reverse=True)
    ]


def page_from_statement(db: Session, stmt, *, limit: int | None = None, offset: int | None = None) -> Page:
    safe_limit = normalize_limit(limit)
    safe_offset = normalize_offset(offset)
    count_stmt = select(func.count()).select_from(stmt.order_by(None).limit(None).offset(None).subquery())
    total = int(db.scalar(count_stmt) or 0)
    items = list(db.scalars(stmt.limit(safe_limit).offset(safe_offset)))
    return make_page(items, total, safe_limit, safe_offset)
