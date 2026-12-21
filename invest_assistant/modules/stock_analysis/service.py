from bisect import bisect_right
from collections import defaultdict
from collections.abc import Iterable
from datetime import date, datetime, timedelta
import math
import json
import re
from typing import NamedTuple

from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.orm import Session

from invest_assistant.modules.basic.report_library.models import Report
from invest_assistant.modules.basic.report_library.content import extract_trailing_json_object
from invest_assistant.modules.basic.report_library.service import resolve_report_path
from invest_assistant.modules.basic.system_config.service import get_config
from invest_assistant.modules.stock_analysis.score_continuity import (
    parse_continuity, score_comparison, validate_score_changes,
)

from invest_assistant.modules.basic.stock_master.models import Stock
from invest_assistant.modules.basic.disclosure_library.models import CompanyDisclosure
from invest_assistant.modules.basic.disclosure_library.periodic_report import (
    PERIODIC_DISCLOSURE_TYPES,
    normalize_report_period,
    periodic_report_period,
)
from invest_assistant.modules.basic.job_center.types import JobResult
from invest_assistant.modules.basic.stock_master.service import ensure_stock_tag
from invest_assistant.modules.knowledge_base.entity_notes import list_stock_notes
from invest_assistant.modules.market_radar.models import SourceItem, SourceTag, Tag, StockTagRelation
from invest_assistant.modules.stock_analysis.models import (
    MarketIndexDailyBar,
    MarketIndexRealtimeQuote,
    StockCompareGroup,
    StockDailyBar,
    StockPoolItem,
    StockScoreSnapshot,
    StockTrackRelation,
    StockTrendSnapshot,
    StockValuationSnapshot,
    StockMaterial,
)
from invest_assistant.modules.track_discovery.models import Track
from invest_assistant.modules.stock_analysis.schemas import (
    StockCompareGroupCreate,
    StockPoolCreate,
    StockScoreSnapshotCreate,
    StockTrackRelationCreate,
    StockTrackRelationUpdate,
    StockTrendSnapshotCreate,
    StockValuationSnapshotCreate,
)
from invest_assistant.services.tushare import client as tushare_client
from invest_assistant.shared.pagination import (
    MaterialPage,
    build_material_day_stats,
    make_material_page,
    material_day_window,
    normalize_limit,
    normalize_offset,
    to_beijing_date,
)
from invest_assistant.shared.time_utils import BEIJING_TZ


ARCHIVED_STATUS = "archived"
# 财报待研究提醒从这一期起算，更早的财报不再追。
EARNINGS_FOLLOW_UP_START_PERIOD = "2026-Q3"
# 日线按年看周期，通用分页上限 100 只够五个月；与 MCP 注册表里 get_daily_bars 的
# max_result_limit 保持一致，约三年交易日。
DAILY_BAR_MAX_LIMIT = 800
_DAILY_MA_WINDOWS = (5, 20, 60, 250)
# 标的详情只回最近若干条材料与公告，避免单次请求拖慢移动端；完整计数仍由 summary 聚合返回。
STOCK_DETAIL_MATERIAL_LIMIT = 50
STOCK_DETAIL_DISCLOSURE_LIMIT = 20
# 列表摘要只需前 240 字，SQL 侧先截前缀避免把整篇长文从数据库拉回内存。
_SOURCE_SUMMARY_PREFIX_CHARS = 2000


class _SourceSummaryRef(NamedTuple):
    title: str | None
    content: str | None
    source_name: str | None
    source_url: str | None
    publish_time: datetime | None
    created_at: datetime | None

MAJOR_A_SHARE_INDICES = [
    {"code": "000001.SH", "name": "上证指数"},
    {"code": "399001.SZ", "name": "深证成指"},
    {"code": "399006.SZ", "name": "创业板指"},
    {"code": "000688.SH", "name": "科创50"},
    {"code": "000300.SH", "name": "沪深300"},
    {"code": "000905.SH", "name": "中证500"},
]


def refresh_major_indices_realtime(db: Session) -> JobResult:
    index_codes = [item["code"] for item in MAJOR_A_SHARE_INDICES]
    index_names = {item["code"]: item["name"] for item in MAJOR_A_SHARE_INDICES}
    try:
        quote_rows = tushare_client.fetch_realtime_index_quote_rows(index_codes)
    except RuntimeError as exc:
        _mark_major_indices_failed(db, str(exc))
        return JobResult(success=False, message=str(exc), processed_count=len(MAJOR_A_SHARE_INDICES))

    quotes_by_code = {str(row.get("code") or "").strip().upper(): row for row in quote_rows}
    updated_count = 0
    missing_codes: list[str] = []
    for code in index_codes:
        quote = quotes_by_code.get(code)
        if quote is None:
            missing_codes.append(code)
            _upsert_market_index_quote(db, code, index_names[code], status="failed", error_message="quote not found")
            continue
        _upsert_market_index_quote(
            db,
            code,
            index_names[code],
            price=quote.get("price"),
            change=quote.get("change"),
            pct_chg=quote.get("pct_chg"),
            quote_time=quote.get("quote_time"),
            source=quote.get("source"),
            status="success",
            error_message=None,
        )
        updated_count += 1
    db.commit()
    return JobResult(
        success=not missing_codes,
        message=f"updated {updated_count} major index quotes",
        processed_count=len(index_codes),
        updated_count=updated_count,
        extra={"missing_codes": missing_codes},
    )


def list_major_index_quotes(db: Session) -> list[dict]:
    rows = {
        item.code: item
        for item in db.scalars(select(MarketIndexRealtimeQuote).where(MarketIndexRealtimeQuote.code.in_([item["code"] for item in MAJOR_A_SHARE_INDICES])))
    }
    return [_market_index_quote_dict(rows.get(item["code"]), item["code"], item["name"]) for item in MAJOR_A_SHARE_INDICES]


def refresh_market_index_daily_bars(
    db: Session,
    code: str,
    *,
    name: str | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
) -> JobResult:
    normalized_code = _normalize_market_index_code(code)
    index_name = name or _market_index_name(normalized_code)
    end = end_date or date.today()
    start = start_date or end - timedelta(days=366)
    rows = tushare_client.fetch_market_index_daily_bar_rows(
        normalized_code,
        start_date=start.strftime("%Y%m%d"),
        end_date=end.strftime("%Y%m%d"),
    )
    normalized = _normalize_market_index_daily_bar_rows(rows, code=normalized_code)
    if not normalized:
        return JobResult(success=True, message=f"no daily bars fetched for {normalized_code}", skipped_count=1)

    existing = {
        item.trade_date: item
        for item in db.scalars(
            select(MarketIndexDailyBar).where(
                MarketIndexDailyBar.code == normalized_code,
                MarketIndexDailyBar.trade_date.in_([row["trade_date"] for row in normalized]),
                MarketIndexDailyBar.source == "tushare",
            )
        )
    }
    inserted = 0
    updated = 0
    for row in normalized:
        payload = {
            "code": normalized_code,
            "name": index_name,
            "trade_date": row["trade_date"],
            "open": row["open"],
            "high": row["high"],
            "low": row["low"],
            "close": row["close"],
            "pre_close": row.get("pre_close"),
            "change": row.get("change"),
            "pct_chg": row.get("pct_chg"),
            "vol": row.get("vol"),
            "amount": row.get("amount"),
            "source": "tushare",
        }
        item = existing.get(row["trade_date"])
        if item is None:
            db.add(MarketIndexDailyBar(**payload))
            inserted += 1
        else:
            for key, value in payload.items():
                setattr(item, key, value)
            updated += 1
    db.commit()
    return JobResult(
        success=True,
        message=f"synced {len(normalized)} daily bars for {normalized_code}",
        fetched_count=len(normalized),
        processed_count=1,
        inserted_count=inserted,
        updated_count=updated,
        extra={"code": normalized_code},
    )


def list_market_index_daily_bars(
    db: Session,
    code: str,
    *,
    start_date: date | None = None,
    end_date: date | None = None,
    refresh: bool = False,
) -> list[MarketIndexDailyBar]:
    normalized_code = _normalize_market_index_code(code)
    stmt = select(MarketIndexDailyBar).where(MarketIndexDailyBar.code == normalized_code)
    if start_date is not None:
        stmt = stmt.where(MarketIndexDailyBar.trade_date >= start_date)
    if end_date is not None:
        stmt = stmt.where(MarketIndexDailyBar.trade_date <= end_date)
    stmt = stmt.order_by(MarketIndexDailyBar.trade_date.asc(), MarketIndexDailyBar.id.asc())
    rows = list(db.scalars(stmt))
    if refresh or not rows:
        refresh_market_index_daily_bars(
            db,
            normalized_code,
            name=_market_index_name(normalized_code),
            start_date=start_date,
            end_date=end_date,
        )
        rows = list(db.scalars(stmt))
    return rows


# 大盘研判用的指数：微操研究员按沪深300 定整体仓位，中证500、创业板指看风格分化
MARKET_INDEX_SYNC_CODES = ("000300.SH", "000905.SH", "399006.SZ")


def sync_market_index_daily_bars(db: Session, codes: tuple[str, ...] = MARKET_INDEX_SYNC_CODES, years: int = 3) -> JobResult:
    """增量同步大盘指数日线。缓存不够 years 年时从头补齐，否则从最后一天重取（覆盖盘中写入的未收盘数据）。

    算 MA250 和 500 日乖离分位要约三年日K，收益分析页只按需补一年，不够用。
    """
    today = date.today()
    target_start = today - timedelta(days=366 * max(1, int(years)))
    fetched = inserted = updated = 0
    failures: list[str] = []
    for code in codes:
        normalized_code = _normalize_market_index_code(code)
        first, last = db.execute(
            select(func.min(MarketIndexDailyBar.trade_date), func.max(MarketIndexDailyBar.trade_date)).where(
                MarketIndexDailyBar.code == normalized_code,
                MarketIndexDailyBar.source == "tushare",
            )
        ).one()
        # 起点前后有节假日，留 10 天余量，免得每天都从头重拉三年
        start = target_start if first is None or first > target_start + timedelta(days=10) else last
        try:
            result = refresh_market_index_daily_bars(db, normalized_code, start_date=start, end_date=today)
        except RuntimeError as exc:
            db.rollback()
            failures.append(f"{normalized_code}: {exc}")
            continue
        fetched += result.fetched_count
        inserted += result.inserted_count
        updated += result.updated_count
    return JobResult(
        success=not failures,
        message="; ".join(failures) if failures else f"synced {len(codes)} indices",
        fetched_count=fetched,
        processed_count=len(codes) - len(failures),
        inserted_count=inserted,
        updated_count=updated,
        extra={"failures": failures} if failures else None,
    )


def list_cached_market_index_daily_bars(
    db: Session,
    code: str,
    *,
    start_date: date | None = None,
    end_date: date | None = None,
    limit: int | None = 50,
) -> list[MarketIndexDailyBar]:
    """只读缓存的指数日K，取最近 limit 根、按日期正序，不触发 Tushare 拉取。只开放主要指数。"""
    normalized_code = _normalize_market_index_code(code)
    if normalized_code not in {item["code"] for item in MAJOR_A_SHARE_INDICES}:
        raise ValueError(f"unsupported index code: {normalized_code}")
    stmt = select(MarketIndexDailyBar).where(MarketIndexDailyBar.code == normalized_code, MarketIndexDailyBar.source == "tushare")
    if start_date is not None:
        stmt = stmt.where(MarketIndexDailyBar.trade_date >= start_date)
    if end_date is not None:
        stmt = stmt.where(MarketIndexDailyBar.trade_date <= end_date)
    safe_limit = normalize_limit(limit, maximum=DAILY_BAR_MAX_LIMIT)
    rows = list(db.scalars(stmt.order_by(MarketIndexDailyBar.trade_date.desc(), MarketIndexDailyBar.id.desc()).limit(safe_limit)))
    return list(reversed(rows))


def _mark_major_indices_failed(db: Session, message: str) -> None:
    for item in MAJOR_A_SHARE_INDICES:
        _upsert_market_index_quote(db, item["code"], item["name"], status="failed", error_message=message)
    db.commit()


def _upsert_market_index_quote(
    db: Session,
    code: str,
    name: str,
    *,
    price: float | None = None,
    change: float | None = None,
    pct_chg: float | None = None,
    quote_time: datetime | None = None,
    source: str | None = None,
    status: str = "unknown",
    error_message: str | None = None,
) -> MarketIndexRealtimeQuote:
    item = db.scalar(select(MarketIndexRealtimeQuote).where(MarketIndexRealtimeQuote.code == code))
    if item is None:
        item = MarketIndexRealtimeQuote(code=code, name=name)
        db.add(item)
    item.name = name
    if status == "success" or price is not None:
        item.price = price
    if status == "success" or change is not None:
        item.change = change
    if status == "success" or pct_chg is not None:
        item.pct_chg = pct_chg
    if status == "success" or quote_time is not None:
        item.quote_time = quote_time
    if status == "success" or source is not None:
        item.source = source
    item.status = status
    item.error_message = error_message
    return item


def _market_index_quote_dict(item: MarketIndexRealtimeQuote | None, code: str, name: str) -> dict:
    return {
        "code": code,
        "name": name,
        "price": item.price if item is not None else None,
        "change": item.change if item is not None else None,
        "pct_chg": item.pct_chg if item is not None else None,
        "quote_time": item.quote_time.isoformat() if item is not None and item.quote_time is not None else None,
        "source": item.source if item is not None else None,
        "status": item.status if item is not None else "empty",
        "message": item.error_message if item is not None else None,
        "updated_at": item.updated_at.isoformat() if item is not None and item.updated_at is not None else None,
    }


def _normalize_market_index_code(code: str) -> str:
    return str(code or "000300.SH").strip().upper() or "000300.SH"


def _market_index_name(code: str) -> str:
    names = {item["code"]: item["name"] for item in MAJOR_A_SHARE_INDICES}
    return names.get(_normalize_market_index_code(code), _normalize_market_index_code(code))


def _normalize_market_index_daily_bar_rows(rows: list[dict], *, code: str) -> list[dict]:
    normalized: list[dict] = []
    for row in rows:
        trade_date = _parse_trade_date(row.get("trade_date"))
        if trade_date is None:
            continue
        open_price = _float_or_none(row.get("open"))
        high_price = _float_or_none(row.get("high"))
        low_price = _float_or_none(row.get("low"))
        close_price = _float_or_none(row.get("close"))
        if None in (open_price, high_price, low_price, close_price):
            continue
        normalized.append(
            {
                "code": row.get("ts_code") or code,
                "trade_date": trade_date,
                "open": open_price,
                "high": high_price,
                "low": low_price,
                "close": close_price,
                "pre_close": _float_or_none(row.get("pre_close")),
                "change": _float_or_none(row.get("change")),
                "pct_chg": _float_or_none(row.get("pct_chg")),
                "vol": _float_or_none(row.get("vol")),
                "amount": _float_or_none(row.get("amount")),
            }
        )
    normalized.sort(key=lambda item: item["trade_date"])
    return normalized


def create_pool_item(db: Session, payload: StockPoolCreate) -> dict:
    existing = db.scalar(select(StockPoolItem).where(StockPoolItem.stock_id == payload.stock_id))
    if existing:
        existing.status = payload.status
        existing.source = payload.source
        existing.reason = payload.reason
        _sync_stock_track_relations(db, existing.stock_id, payload.track_ids)
        db.commit()
        db.refresh(existing)
        ensure_stock_tag(db, existing.stock_id)
        return _pool_item_dict(db, existing)
    item = StockPoolItem(**payload.model_dump(exclude={"track_ids"}))
    db.add(item)
    _sync_stock_track_relations(db, item.stock_id, payload.track_ids)
    db.commit()
    db.refresh(item)
    ensure_stock_tag(db, item.stock_id)
    return _pool_item_dict(db, item)


def update_pool_item(db: Session, pool_id: int, payload: StockPoolCreate) -> dict | None:
    item = db.get(StockPoolItem, pool_id)
    if item is None:
        return None
    item.status = payload.status
    item.source = payload.source
    item.reason = payload.reason
    _sync_stock_track_relations(db, item.stock_id, payload.track_ids)
    db.commit()
    db.refresh(item)
    ensure_stock_tag(db, item.stock_id)
    return _pool_item_dict(db, item)


def list_pool(db: Session, q: str | None = None, limit: int | None = None, status: str | None = None) -> list[dict]:
    """归档等于软删除，不显式点名 archived 就一律不返回，回收站之外看不到这批脏数据。"""
    stmt = (
        select(StockPoolItem, Stock)
        .join(Stock, Stock.id == StockPoolItem.stock_id)
        .order_by(StockPoolItem.updated_at.desc())
    )
    if status:
        stmt = stmt.where(StockPoolItem.status == status)
    else:
        stmt = stmt.where(StockPoolItem.status != ARCHIVED_STATUS)
    keyword = (q or "").strip()
    if keyword:
        pattern = f"%{keyword}%"
        stmt = stmt.where(
            or_(
                Stock.symbol.ilike(pattern),
                Stock.stock_code.ilike(pattern),
                Stock.stock_name.ilike(pattern),
                Stock.name_pinyin.ilike(pattern),
                Stock.name_abbr.ilike(pattern),
            )
        )
    if limit is not None:
        stmt = stmt.limit(limit)
    rows = db.execute(stmt).all()
    stock_ids = [item.stock_id for item, _stock in rows]
    tracks_by_stock = _active_track_summaries_by_stock(db, stock_ids)
    latest_scores = _latest_scores_by_stock(db, stock_ids)
    latest_valuations = _latest_valuations_by_stock(db, stock_ids)
    live_valuations = _live_valuation_fields(db, list(latest_valuations.values()))
    latest_trends = _latest_trends_by_stock(db, stock_ids)
    # 归档标的不提醒财报待研究，回收站视图里也不带。
    active_ids = [item.stock_id for item, _stock in rows if item.status != ARCHIVED_STATUS]
    follow_ups = _earnings_follow_ups(db, active_ids, latest_scores, latest_trends)
    result = []
    for item, stock in rows:
        row = _pool_item_dict_from_stock(db, item, stock, tracks=tracks_by_stock.get(item.stock_id, []))
        score = latest_scores.get(item.stock_id)
        valuation = latest_valuations.get(item.stock_id)
        trend = latest_trends.get(item.stock_id)
        row["investment_level"] = score.investment_level if score else None
        row["expectation_gap_rate"] = (
            live_valuations.get(valuation.id, {}).get("expectation_gap_rate", valuation.expectation_gap_rate) if valuation else None
        )
        row["trend_level"] = trend.trend_level if trend else None
        row["earnings_follow_up"] = follow_ups.get(item.stock_id)
        result.append(row)
    return result


def list_candidates(db: Session) -> list[dict]:
    rows = db.execute(
        select(StockPoolItem, Stock)
        .join(Stock, Stock.id == StockPoolItem.stock_id)
        .where(StockPoolItem.status == "candidate")
        .order_by(StockPoolItem.updated_at.desc())
    ).all()
    return [_pool_item_dict_from_stock(db, item, stock) for item, stock in rows]


def get_dashboard(db: Session, selected_stock_id: int | None = None) -> dict:
    # 看板的所有统计都从这一份 pool_rows 派生，归档等同软删除，在源头就滤掉。
    pool_rows = db.execute(
        select(StockPoolItem, Stock)
        .join(Stock, Stock.id == StockPoolItem.stock_id)
        .where(StockPoolItem.status != ARCHIVED_STATUS)
        .order_by(StockPoolItem.updated_at.desc(), StockPoolItem.id.desc())
    ).all()
    if not pool_rows:
        return {
            "summary": {
                "pool_count": 0,
                "focused_count": 0,
                "pending_materials_count": 0,
                "top_score_stock": None,
            },
            "score_trends": [],
            "valuation_trends": [],
            "score_rankings": [],
            "latest_valuations": [],
            "top_valuation_gaps": [],
            "strongest_trends": [],
            "hot_stocks": [],
            "focus_stocks": [],
            "latest_materials": [],
            "pending_materials": [],
            "default_stock_id": None,
            "selected_stock_summary": None,
        }

    stock_ids = [item.stock_id for item, _stock in pool_rows]
    stock_by_id = {stock.id: stock for _item, stock in pool_rows}
    pool_by_stock_id = {item.stock_id: item for item, _stock in pool_rows}
    tracks_by_stock_id = {stock_id: _active_track_summaries_for_stock(db, stock_id) for stock_id in stock_ids}
    latest_scores = _latest_scores_by_stock(db, stock_ids)
    material_counts = dict(
        db.execute(
            select(StockMaterial.stock_id, func.count(StockMaterial.id))
            .where(StockMaterial.stock_id.in_(stock_ids))
            .group_by(StockMaterial.stock_id)
        ).all()
    )
    pending_materials_count = int(
        db.scalar(
            select(func.count(StockMaterial.id)).where(
                StockMaterial.stock_id.in_(stock_ids),
                StockMaterial.status == "pending",
            )
        )
        or 0
    )

    score_rankings = []
    for item, stock in pool_rows:
        score = latest_scores.get(item.stock_id)
        score_rankings.append(
            {
                "rank": 0,
                "stock_id": item.stock_id,
                "stock_name": stock.stock_name,
                "stock_code": stock.stock_code,
                "status": item.status,
                "tracks": tracks_by_stock_id.get(item.stock_id, []),
                "report_time": score.report_time if score else None,
                "researcher_code": score.researcher_code if score else None,
                "investment_level": score.investment_level if score else None,
                "business_moat_score": score.business_moat_score if score else None,
                "management_score": score.management_score if score else None,
                "governance_score": score.governance_score if score else None,
                "strategy_score": score.strategy_score if score else None,
                "certainty_score": score.certainty_score if score else None,
                "growth_score": score.growth_score if score else None,
                "total_score": score.total_score if score else None,
            }
        )
    score_rankings.sort(
        key=lambda row: (
            -(float(row["total_score"]) if row["total_score"] is not None else -1),
            str(row["stock_name"] or ""),
            row["stock_id"],
        )
    )
    for index, row in enumerate(score_rankings, start=1):
        row["rank"] = index

    focus_stocks = []
    for item, stock in pool_rows:
        if item.status != "focused":
            continue
        tracks = tracks_by_stock_id.get(item.stock_id, [])
        focus_stocks.append(
            {
                "stock_id": item.stock_id,
                "stock_name": stock.stock_name,
                "stock_code": stock.stock_code,
                "status": item.status,
                "reason": item.reason,
                "tracks": tracks,
                "latest_score": latest_scores[item.stock_id].total_score if item.stock_id in latest_scores else None,
                "bound_track_count": len(tracks),
                "recent_material_count": int(material_counts.get(item.stock_id, 0)),
            }
        )
    focus_stocks.sort(
        key=lambda row: (
            -(float(row["latest_score"]) if row["latest_score"] is not None else -1),
            -int(row["recent_material_count"]),
            str(row["stock_name"] or ""),
        )
    )

    latest_materials = _dashboard_materials(db, stock_ids, stock_by_id, status=None, limit=10)
    pending_materials = _dashboard_materials(db, stock_ids, stock_by_id, status="pending", limit=10)
    valuation_rows = _latest_valuation_rows(db, stock_ids, stock_by_id)
    latest_valuations = _sort_latest_valuations(valuation_rows)
    top_valuation_gaps = _sort_top_valuation_gaps(valuation_rows)
    strongest_trends = _strongest_trends(db, stock_ids, stock_by_id, pool_by_stock_id)
    hot_stocks = _hot_stocks(db, stock_ids, stock_by_id, pool_by_stock_id)
    top_score = score_rankings[0] if score_rankings and score_rankings[0]["total_score"] is not None else None
    pool_stock_ids = {item.stock_id for item, _stock in pool_rows}
    if selected_stock_id in pool_stock_ids:
        default_stock_id = selected_stock_id
    else:
        default_stock_id = top_score["stock_id"] if top_score else pool_rows[0][0].stock_id
    return {
        "summary": {
            "pool_count": len(pool_rows),
            "focused_count": len([item for item, _stock in pool_rows if item.status == "focused"]),
            "pending_materials_count": pending_materials_count,
            "top_score_stock": {
                "stock_id": top_score["stock_id"],
                "stock_name": top_score["stock_name"],
                "stock_code": top_score["stock_code"],
                "total_score": top_score["total_score"],
            }
            if top_score
            else None,
        },
        "score_trends": _score_trends(db, [row["stock_id"] for row in score_rankings[:8]], stock_by_id),
        "valuation_trends": _valuation_trends(db, [row["stock_id"] for row in latest_valuations[:8]], stock_by_id),
        "score_rankings": score_rankings,
        "latest_valuations": latest_valuations,
        "top_valuation_gaps": top_valuation_gaps,
        "strongest_trends": strongest_trends,
        "hot_stocks": hot_stocks,
        "focus_stocks": focus_stocks[:8],
        "latest_materials": latest_materials,
        "pending_materials": pending_materials,
        "default_stock_id": default_stock_id,
        "selected_stock_summary": _selected_stock_summary(
            db,
            default_stock_id,
            stock_by_id.get(default_stock_id),
            pool_by_stock_id.get(default_stock_id),
            tracks_by_stock_id.get(default_stock_id, []),
            latest_scores.get(default_stock_id),
        ),
    }


def _last_inserted_per_research_day(rows, day_of, group_of=None):
    """同一对象、同一研究日只留最后插入的一条。

    修正后的报告会以同一天再导入一次，库里的旧快照保留。
    曲线和详情读取不把同一天画成多个点。调用方须已按研究日、id 升序，
    这样同日内后出现的行就是后插入的。没有研究日的行无法归天，原样保留。
    """
    kept = []
    index_by_key = {}
    for row in rows:
        day = day_of(row)
        if day is None:
            kept.append(row)
            continue
        key = (group_of(row) if group_of else None, day)
        slot = index_by_key.get(key)
        if slot is None:
            index_by_key[key] = len(kept)
            kept.append(row)
        else:
            kept[slot] = row
    return kept


def get_stock_detail(
    db: Session,
    stock_id: int,
    *,
    material_limit: int | None = STOCK_DETAIL_MATERIAL_LIMIT,
    disclosure_limit: int | None = STOCK_DETAIL_DISCLOSURE_LIMIT,
) -> dict | None:
    stock = db.get(Stock, stock_id)
    if stock is None:
        return None

    pool_item = db.scalar(select(StockPoolItem).where(StockPoolItem.stock_id == stock_id))
    all_scores = list_scores(db, stock_id)
    score_history = _last_inserted_per_research_day(list(reversed(all_scores)), lambda item: item.report_time)
    score_rows = [_score_snapshot_dict(item) for item in score_history[:-1]]
    score_rows += read_score_rows(db, score_history[-1:])
    valuation_history = _last_inserted_per_research_day(
        list(
            db.scalars(
                select(StockValuationSnapshot)
                .where(StockValuationSnapshot.stock_id == stock_id)
                .order_by(
                    StockValuationSnapshot.analysis_date.asc().nullsfirst(),
                    StockValuationSnapshot.id.asc(),
                )
            )
        ),
        lambda item: item.analysis_date,
    )
    trend_history = _last_inserted_per_research_day(
        list(
            db.scalars(
                select(StockTrendSnapshot)
                .where(StockTrendSnapshot.stock_id == stock_id)
                .order_by(StockTrendSnapshot.research_date.asc(), StockTrendSnapshot.id.asc())
            )
        ),
        lambda item: item.research_date,
    )
    material_stats = _stock_material_stats(db, stock_id)
    materials = list_stock_materials(db, stock_id, limit=material_limit)
    disclosures = [
        _disclosure_dict(item)
        for item in _stock_disclosures(db, stock_id, materials, limit=disclosure_limit)
    ]
    tracks = list_track_relations(db, stock_id)
    active_pool_tracks = sorted(
        (
            item["track"]
            for item in tracks
            if item.get("status") == "active"
            and item.get("track") is not None
            and item["track"].get("status") != ARCHIVED_STATUS
        ),
        key=lambda track: str(track.get("name") or ""),
    )
    notes = list_stock_notes(db, stock_id)
    tags = _stock_tag_bindings(db, stock_id)
    last_updated_candidates = [
        stock.updated_at,
        pool_item.updated_at if pool_item else None,
        *(item.updated_at for item in notes),
        material_stats["last_updated_at"],
    ]
    latest_valuation = _valuation_snapshot_dict(valuation_history[-1]) if valuation_history else None
    if latest_valuation is not None:
        latest_valuation.update(_live_valuation_fields(db, [valuation_history[-1]]).get(valuation_history[-1].id, {}))
    return {
        "stock": _stock_dict(stock),
        "pool": _pool_item_dict_from_stock(db, pool_item, stock, tracks=active_pool_tracks) if pool_item else None,
        "summary": {
            "track_count": len([item for item in tracks if item.get("status") == "active"]),
            "material_count": material_stats["total"],
            "high_importance_material_count": material_stats["high_importance"],
            "note_count": len(notes),
            "last_updated_at": _max_datetime(last_updated_candidates),
        },
        "latest_score": score_rows[-1] if score_rows else None,
        "score_history": score_rows,
        "latest_valuation": latest_valuation,
        "valuation_history": [_valuation_snapshot_dict(item) for item in valuation_history],
        "latest_trend": _trend_snapshot_dict(trend_history[-1]) if trend_history else None,
        "trend_history": [_trend_snapshot_dict(item) for item in trend_history],
        "materials": materials,
        "disclosures": disclosures,
        "tracks": tracks,
        "notes": notes,
        "tags": tags,
    }


def _stock_dict(stock: Stock) -> dict:
    return {
        "id": stock.id,
        "symbol": stock.symbol,
        "stock_code": stock.stock_code,
        "stock_name": stock.stock_name,
        "market": stock.market,
        "exchange": stock.exchange,
        "status": stock.status,
        "created_at": stock.created_at,
        "updated_at": stock.updated_at,
    }


def _score_snapshot_dict(item: StockScoreSnapshot) -> dict:
    return {
        "id": item.id,
        "stock_id": item.stock_id,
        "report_time": item.report_time,
        "researcher_code": item.researcher_code,
        "report_id": item.report_id,
        "previous_snapshot_id": item.previous_snapshot_id,
        "continuity": parse_continuity(item.continuity_json),
        "business_moat_score": item.business_moat_score,
        "management_score": item.management_score,
        "governance_score": item.governance_score,
        "strategy_score": item.strategy_score,
        "certainty_score": item.certainty_score,
        "growth_score": item.growth_score,
        "total_score": item.total_score,
        "investment_level": item.investment_level,
        "core_logic": item.core_logic,
        "primary_risk": item.primary_risk,
        "created_at": item.created_at,
    }


def _valuation_snapshot_dict(item: StockValuationSnapshot) -> dict:
    return {
        "id": item.id,
        "stock_id": item.stock_id,
        "company": item.company,
        "company_code": item.company_code,
        "report_period": item.report_period,
        "report_release_date": item.report_release_date,
        "current_market_value": item.current_market_value,
        "financial_performance_json": item.financial_performance_json,
        "trend_reference_json": item.trend_reference_json,
        "guidance_check_json": item.guidance_check_json,
        "quarter_performance": item.quarter_performance,
        "quarter_main_reason": item.quarter_main_reason,
        "profit_model_json": item.profit_model_json,
        "fcf_model_json": item.fcf_model_json,
        "revenue_model_json": item.revenue_model_json,
        "valuation_assumptions_json": item.valuation_assumptions_json,
        "primary_model": item.primary_model,
        "expected_market_value_3y": item.expected_market_value_3y,
        "expectation_gap_rate": item.expectation_gap_rate,
        "analysis_date": item.analysis_date,
        "researcher": item.researcher,
        "created_at": item.created_at,
    }


TREND_SNAPSHOT_FIELDS = [
    "research_date",
    "market_data_date",
    "researcher_code",
    "track_id",
    "main_track",
    "trend_level",
    "track_short",
    "track_mid",
    "track_long",
    "company_position",
    "market_recognition",
    "capital_recognition",
    "stock_stage",
    "mainline_cycle",
    "remaining_upside",
    "trend_duration",
    "suggested_group",
    "priority_rank",
    "core_logic",
    "primary_risk",
    "next_verification",
    "data_gaps",
    "report_id",
]


def _trend_snapshot_dict(item: StockTrendSnapshot) -> dict:
    data = {field: getattr(item, field) for field in TREND_SNAPSHOT_FIELDS}
    data["id"] = item.id
    data["stock_id"] = item.stock_id
    data["created_at"] = item.created_at
    return data


def _stock_tag_bindings(db: Session, stock_id: int) -> list[dict]:
    rows = db.execute(
        select(StockTagRelation, Tag)
        .join(Tag, Tag.id == StockTagRelation.tag_id)
        .where(StockTagRelation.stock_id == stock_id)
        .order_by(Tag.name.asc())
    ).all()
    return [
        {
            "id": relation.id,
            "tag": {
                "id": tag.id,
                "name": tag.name,
                "type": tag.type,
                "source": tag.source,
                "status": tag.status,
                "created_at": tag.created_at,
                "updated_at": tag.updated_at,
            },
            "source": relation.source,
            "status": relation.status,
            "created_at": relation.created_at,
            "updated_at": relation.updated_at,
        }
        for relation, tag in rows
    ]


def _stock_disclosures(
    db: Session,
    stock_id: int,
    materials: list[dict],
    *,
    limit: int | None = STOCK_DETAIL_DISCLOSURE_LIMIT,
) -> list[CompanyDisclosure]:
    disclosure_ids = sorted(
        {
            int(item["material_id"])
            for item in materials
            if item.get("material_type") == "company_disclosure" and item.get("material_id") is not None
        }
    )
    condition = (
        or_(CompanyDisclosure.stock_id == stock_id, CompanyDisclosure.id.in_(disclosure_ids))
        if disclosure_ids
        else CompanyDisclosure.stock_id == stock_id
    )
    order_time = func.coalesce(CompanyDisclosure.publish_time, CompanyDisclosure.created_at)
    stmt = (
        select(CompanyDisclosure)
        .where(condition)
        .order_by(order_time.desc(), CompanyDisclosure.id.desc())
    )
    if limit is not None:
        stmt = stmt.limit(limit)
    return list(db.scalars(stmt))


def _disclosure_dict(item: CompanyDisclosure) -> dict:
    return {
        "id": item.id,
        "stock_id": item.stock_id,
        "source": item.source,
        "disclosure_type": item.disclosure_type,
        "title": item.title,
        "publish_time": item.publish_time,
        "report_period": item.report_period,
        "source_url": item.source_url,
        "file_path": item.file_path,
        "parsed_text_path": item.parsed_text_path,
        "parsed_markdown_path": item.parsed_markdown_path,
        "parse_status": item.parse_status,
        "created_at": item.created_at,
        "updated_at": item.updated_at,
    }


def _max_datetime(values) -> object | None:
    items = [item for item in values if item is not None]
    if not items:
        return None
    return max(items, key=lambda item: item.timestamp())


def _pool_item_dict(db: Session, item: StockPoolItem) -> dict:
    stock = db.get(Stock, item.stock_id)
    return _pool_item_dict_from_stock(db, item, stock)


def _pool_item_dict_from_stock(
    db: Session,
    item: StockPoolItem,
    stock: Stock | None,
    *,
    tracks: list[dict] | None = None,
) -> dict:
    resolved_tracks = _active_track_summaries_for_stock(db, item.stock_id) if tracks is None else tracks
    return {
        "id": item.id,
        "stock_id": item.stock_id,
        "status": item.status,
        "source": item.source,
        "reason": item.reason,
        "track_ids": [track["id"] for track in resolved_tracks],
        "tracks": resolved_tracks,
        "symbol": stock.symbol if stock else None,
        "stock_code": stock.stock_code if stock else None,
        "stock_name": stock.stock_name if stock else None,
        "created_at": item.created_at,
        "updated_at": item.updated_at,
    }


def _active_track_summaries_by_stock(db: Session, stock_ids: list[int]) -> dict[int, list[dict]]:
    if not stock_ids:
        return {}
    # 关系是 active 还不够：赛道本身归档等同软删除，不该再挂在标的上。
    rows = db.execute(
        select(StockTrackRelation.stock_id, Track)
        .join(Track, StockTrackRelation.track_id == Track.id)
        .where(
            StockTrackRelation.stock_id.in_(stock_ids),
            StockTrackRelation.status == "active",
            Track.status != ARCHIVED_STATUS,
        )
        .order_by(StockTrackRelation.stock_id.asc(), Track.name.asc())
    ).all()
    grouped: dict[int, list[dict]] = {}
    for stock_id, track in rows:
        grouped.setdefault(stock_id, []).append(_track_dict(track))
    return grouped


def _active_track_summaries_for_stock(db: Session, stock_id: int) -> list[dict]:
    return _active_track_summaries_by_stock(db, [stock_id]).get(stock_id, [])


def _latest_scores_by_stock(db: Session, stock_ids: list[int]) -> dict[int, StockScoreSnapshot]:
    if not stock_ids:
        return {}
    scores = list(
        db.scalars(
            select(StockScoreSnapshot)
            .where(StockScoreSnapshot.stock_id.in_(stock_ids))
            .order_by(
                StockScoreSnapshot.stock_id.asc(),
                StockScoreSnapshot.report_time.desc(),
                StockScoreSnapshot.id.desc(),
            )
        )
    )
    latest: dict[int, StockScoreSnapshot] = {}
    for score in scores:
        if score.stock_id not in latest:
            latest[score.stock_id] = score
    return latest


def _latest_valuations_by_stock(db: Session, stock_ids: list[int]) -> dict[int, StockValuationSnapshot]:
    if not stock_ids:
        return {}
    valuations = list(
        db.scalars(
            select(StockValuationSnapshot)
            .where(StockValuationSnapshot.stock_id.in_(stock_ids))
            .order_by(
                StockValuationSnapshot.stock_id.asc(),
                StockValuationSnapshot.analysis_date.desc(),
                StockValuationSnapshot.id.desc(),
            )
        )
    )
    latest: dict[int, StockValuationSnapshot] = {}
    for valuation in valuations:
        if valuation.stock_id not in latest:
            latest[valuation.stock_id] = valuation
    return latest


def _live_valuation_fields(db: Session, valuations: list[StockValuationSnapshot]) -> dict[int, dict]:
    """把估值快照的市值和三年空间滚到最新交易日，按快照 id 返回覆盖字段。

    快照里的 current_market_value 是估值当天的市值，三年空间导入时据此算一次就落库，股价再怎么走都不变。
    这里用前复权日线把估值日市值按涨跌幅折到最新收盘：前复权比值含分红，会比真实市值变化多出一个股息率，
    但送转、拆股都能对上，裸价在除权日会断崖。日线每次同步都整窗重拉，窗口内前复权口径一致。
    估值日早于日线窗口或标的没有日线（不在池里、同步没跑）时不覆盖，展示快照原值。
    """
    base_dates = {
        item.id: item.analysis_date or item.created_at.date()
        for item in valuations
        if item.current_market_value and item.expected_market_value_3y is not None
    }
    if not base_dates:
        return {}
    stock_ids = {item.stock_id for item in valuations if item.id in base_dates}
    rows = db.execute(
        select(StockDailyBar.stock_id, StockDailyBar.trade_date, StockDailyBar.close)
        .where(
            StockDailyBar.stock_id.in_(stock_ids),
            StockDailyBar.adj == "qfq",
            StockDailyBar.source == "tushare",
            StockDailyBar.trade_date >= min(base_dates.values()) - timedelta(days=30),
        )
        .order_by(StockDailyBar.stock_id.asc(), StockDailyBar.trade_date.asc())
    ).all()
    bars: dict[int, list[tuple[date, float]]] = defaultdict(list)
    for stock_id, trade_date, close in rows:
        bars[stock_id].append((trade_date, close))

    result: dict[int, dict] = {}
    for item in valuations:
        base_date = base_dates.get(item.id)
        series = bars.get(item.stock_id)
        if base_date is None or not series:
            continue
        base_index = bisect_right(series, base_date, key=lambda bar: bar[0]) - 1
        if base_index < 0 or not series[base_index][1]:
            continue
        market_value = item.current_market_value * series[-1][1] / series[base_index][1]
        result[item.id] = {
            "current_market_value": round(market_value, 4),
            "expectation_gap_rate": round(item.expected_market_value_3y / market_value - 1, 6),
        }
    return result


def _latest_trends_by_stock(db: Session, stock_ids: list[int]) -> dict[int, StockTrendSnapshot]:
    """趋势快照同一标的同一天允许多份，取研究日期最新、同日内最后写入的那份。"""
    if not stock_ids:
        return {}
    trends = list(
        db.scalars(
            select(StockTrendSnapshot)
            .where(StockTrendSnapshot.stock_id.in_(stock_ids))
            .order_by(
                StockTrendSnapshot.stock_id.asc(),
                StockTrendSnapshot.research_date.desc(),
                StockTrendSnapshot.id.desc(),
            )
        )
    )
    latest: dict[int, StockTrendSnapshot] = {}
    for trend in trends:
        if trend.stock_id not in latest:
            latest[trend.stock_id] = trend
    return latest


def _beijing_date(value: datetime) -> date:
    return value.astimezone(BEIJING_TZ).date() if value.tzinfo else value.date()


def _latest_periodic_reports(db: Session, stock_ids: list[int]) -> dict[int, tuple[str, date]]:
    """每只标的最新一期定期报告 (报告期, 首次发布日)；同一期重发的版本按最早发布日算。"""
    if not stock_ids:
        return {}
    rows = db.execute(
        select(CompanyDisclosure.stock_id, CompanyDisclosure.title, CompanyDisclosure.publish_time).where(
            CompanyDisclosure.stock_id.in_(stock_ids),
            CompanyDisclosure.disclosure_type.in_(PERIODIC_DISCLOSURE_TYPES),
            CompanyDisclosure.publish_time.is_not(None),
        )
    ).all()
    latest: dict[int, tuple[str, date]] = {}
    for stock_id, title, publish_time in rows:
        period = periodic_report_period(title)
        if period is None or period < EARNINGS_FOLLOW_UP_START_PERIOD:
            continue
        publish_date = _beijing_date(publish_time)
        current = latest.get(stock_id)
        if current is None or period > current[0] or (period == current[0] and publish_date < current[1]):
            latest[stock_id] = (period, publish_date)
    return latest


def _earnings_follow_ups(
    db: Session,
    stock_ids: list[int],
    latest_scores: dict[int, StockScoreSnapshot],
    latest_trends: dict[int, StockTrendSnapshot],
) -> dict[int, dict]:
    """新财报出来后，估值、评分、趋势三项研究没全部跟上的标的，返回待补的项。

    估值按报告期比对（估值快照带 `YYYY-QN`）；评分、趋势没有报告期，财报发布日当天或之后做过就算覆盖。
    """
    reports = _latest_periodic_reports(db, stock_ids)
    if not reports:
        return {}
    valued_periods: dict[int, str] = {}
    for stock_id, report_period in db.execute(
        select(StockValuationSnapshot.stock_id, StockValuationSnapshot.report_period).where(
            StockValuationSnapshot.stock_id.in_(list(reports))
        )
    ):
        period = normalize_report_period(report_period)
        if period and period > valued_periods.get(stock_id, ""):
            valued_periods[stock_id] = period
    result: dict[int, dict] = {}
    for stock_id, (period, publish_date) in reports.items():
        score = latest_scores.get(stock_id)
        trend = latest_trends.get(stock_id)
        missing = []
        if valued_periods.get(stock_id, "") < period:
            missing.append("valuation")
        if score is None or score.report_time < publish_date:
            missing.append("score")
        if trend is None or trend.research_date < publish_date:
            missing.append("trend")
        if missing:
            result[stock_id] = {"report_period": period, "publish_date": publish_date, "missing": missing}
    return result


def _score_point(score: StockScoreSnapshot | None) -> dict | None:
    if score is None:
        return None
    return {
        "report_time": score.report_time,
        "total_score": score.total_score,
        "business_moat_score": score.business_moat_score,
        "management_score": score.management_score,
        "governance_score": score.governance_score,
        "strategy_score": score.strategy_score,
        "certainty_score": score.certainty_score,
        "growth_score": score.growth_score,
    }


def _score_trends(db: Session, stock_ids: list[int], stock_by_id: dict[int, Stock]) -> list[dict]:
    if not stock_ids:
        return []
    rows = _last_inserted_per_research_day(
        list(
            db.scalars(
                select(StockScoreSnapshot)
                .where(StockScoreSnapshot.stock_id.in_(stock_ids))
                .order_by(StockScoreSnapshot.stock_id.asc(), StockScoreSnapshot.report_time.asc(), StockScoreSnapshot.id.asc())
            )
        ),
        lambda item: item.report_time,
        lambda item: item.stock_id,
    )
    points_by_stock: dict[int, list[dict]] = defaultdict(list)
    for row in rows:
        point = _score_point(row)
        if point is not None:
            points_by_stock[row.stock_id].append(point)
    trends = []
    for stock_id in stock_ids:
        stock = stock_by_id.get(stock_id)
        trends.append(
            {
                "stock_id": stock_id,
                "stock_name": stock.stock_name if stock else None,
                "stock_code": stock.stock_code if stock else None,
                "points": points_by_stock.get(stock_id, []),
            }
        )
    return trends


def _dashboard_materials(
    db: Session,
    stock_ids: list[int],
    stock_by_id: dict[int, Stock],
    status: str | None,
    limit: int,
) -> list[dict]:
    stmt = select(StockMaterial).where(StockMaterial.stock_id.in_(stock_ids))
    if status is not None:
        stmt = stmt.where(StockMaterial.status == status)
    materials = list(
        db.scalars(
            stmt.order_by(
                case((StockMaterial.status == "pending", 0), else_=1),
                StockMaterial.updated_at.desc(),
                StockMaterial.id.desc(),
            ).limit(limit)
        )
    )
    rows = []
    for item in materials:
        row = _stock_material_dict(db, item)
        stock = stock_by_id.get(item.stock_id)
        row["stock_name"] = stock.stock_name if stock else None
        row["stock_code"] = stock.stock_code if stock else None
        rows.append(row)
    return rows


def _hot_stocks(
    db: Session,
    stock_ids: list[int],
    stock_by_id: dict[int, Stock],
    pool_by_stock_id: dict[int, StockPoolItem],
    limit: int = 10,
) -> list[dict]:
    if not stock_ids:
        return []
    rows = db.execute(
        select(
            StockMaterial.stock_id,
            func.sum(case((StockMaterial.material_type == "source_item", 1), else_=0)).label("source_item_count"),
            func.count(StockMaterial.id).label("material_count"),
            func.sum(case((StockMaterial.importance_level == "high", 1), else_=0)).label("high_importance_material_count"),
            func.max(StockMaterial.updated_at).label("latest_material_time"),
        )
        .where(StockMaterial.stock_id.in_(stock_ids))
        .group_by(StockMaterial.stock_id)
    ).all()
    stats = {
        int(stock_id): {
            "source_item_count": int(source_item_count or 0),
            "material_count": int(material_count or 0),
            "high_importance_material_count": int(high_importance_material_count or 0),
            "latest_material_time": latest_material_time,
        }
        for stock_id, source_item_count, material_count, high_importance_material_count, latest_material_time in rows
    }

    result = []
    for stock_id, stat in stats.items():
        stock = stock_by_id.get(stock_id)
        pool_item = pool_by_stock_id.get(stock_id)
        result.append(
            {
                "rank": 0,
                "stock_id": stock_id,
                "stock_name": stock.stock_name if stock else None,
                "stock_code": stock.stock_code if stock else None,
                "status": pool_item.status if pool_item else None,
                "source_item_count": int(stat["source_item_count"]),
                "material_count": int(stat["material_count"]),
                "high_importance_material_count": int(stat["high_importance_material_count"]),
                "latest_material_time": stat["latest_material_time"],
            }
        )
    result.sort(
        key=lambda row: (
            -row["source_item_count"],
            -row["high_importance_material_count"],
            -row["material_count"],
            -(row["latest_material_time"].timestamp() if row["latest_material_time"] else 0),
            str(row["stock_name"] or ""),
            row["stock_id"],
        )
    )
    for index, row in enumerate(result[:limit], start=1):
        row["rank"] = index
    return result[:limit]


def _latest_valuation(db: Session, stock_id: int) -> dict | None:
    item = db.scalar(
        select(StockValuationSnapshot)
        .where(StockValuationSnapshot.stock_id == stock_id)
        .order_by(StockValuationSnapshot.analysis_date.desc(), StockValuationSnapshot.id.desc())
    )
    if item is None:
        return None
    return {
        "report_period": item.report_period,
        "current_market_value": item.current_market_value,
        "quarter_performance": item.quarter_performance,
        "primary_model": item.primary_model,
        "expected_market_value_3y": item.expected_market_value_3y,
        "expectation_gap_rate": item.expectation_gap_rate,
        "analysis_date": item.analysis_date,
        "researcher": item.researcher,
        **_live_valuation_fields(db, [item]).get(item.id, {}),
    }


def _valuation_point(item: StockValuationSnapshot) -> dict:
    return {
        "analysis_date": item.analysis_date,
        "report_period": item.report_period,
        "current_market_value": item.current_market_value,
        "expected_market_value_3y": item.expected_market_value_3y,
        "expectation_gap_rate": item.expectation_gap_rate,
    }


def _valuation_row(item: StockValuationSnapshot, stock: Stock | None) -> dict:
    return {
        "stock_id": item.stock_id,
        "stock_name": stock.stock_name if stock else None,
        "stock_code": stock.stock_code if stock else None,
        "report_period": item.report_period,
        "current_market_value": item.current_market_value,
        "quarter_performance": item.quarter_performance,
        "primary_model": item.primary_model,
        "expected_market_value_3y": item.expected_market_value_3y,
        "expectation_gap_rate": item.expectation_gap_rate,
        "analysis_date": item.analysis_date,
        "researcher": item.researcher,
    }


TREND_LEVEL_ORDER = {"T0": 0, "T1": 1, "T2": 2, "T3": 3, "T4": 4, "T5": 5}


def _latest_valuation_rows(db: Session, stock_ids: list[int], stock_by_id: dict[int, Stock]) -> list[dict]:
    if not stock_ids:
        return []
    latest = _latest_valuations_by_stock(db, stock_ids)
    live = _live_valuation_fields(db, list(latest.values()))
    return [
        {**_valuation_row(item, stock_by_id.get(stock_id)), **live.get(item.id, {})}
        for stock_id, item in latest.items()
    ]


def _sort_latest_valuations(rows: list[dict], limit: int = 10) -> list[dict]:
    ordered = sorted(
        rows,
        key=lambda row: (
            -(row["analysis_date"].toordinal() if row["analysis_date"] is not None else 0),
            -(float(row["expectation_gap_rate"]) if row["expectation_gap_rate"] is not None else -999),
            str(row["stock_name"] or ""),
            row["stock_id"],
        ),
    )
    return ordered[:limit]


def _sort_top_valuation_gaps(rows: list[dict], limit: int = 10) -> list[dict]:
    candidates = [row for row in rows if row.get("expectation_gap_rate") is not None]
    candidates.sort(
        key=lambda row: (
            -float(row["expectation_gap_rate"]),
            -(row["analysis_date"].toordinal() if row["analysis_date"] is not None else 0),
            str(row["stock_name"] or ""),
            row["stock_id"],
        )
    )
    return [{**row, "rank": index} for index, row in enumerate(candidates[:limit], start=1)]


def _strongest_trends(
    db: Session,
    stock_ids: list[int],
    stock_by_id: dict[int, Stock],
    pool_by_stock_id: dict[int, StockPoolItem],
    limit: int = 10,
) -> list[dict]:
    if not stock_ids:
        return []
    latest = _latest_trends_by_stock(db, stock_ids)
    items = []
    for stock_id, trend in latest.items():
        level = str(trend.trend_level or "").strip().upper()
        if level not in TREND_LEVEL_ORDER:
            continue
        stock = stock_by_id.get(stock_id)
        pool_item = pool_by_stock_id.get(stock_id)
        items.append(
            {
                "rank": 0,
                "stock_id": stock_id,
                "stock_name": stock.stock_name if stock else None,
                "stock_code": stock.stock_code if stock else None,
                "status": pool_item.status if pool_item else None,
                "trend_level": level,
                "stock_stage": trend.stock_stage,
                "company_position": trend.company_position,
                "main_track": trend.main_track,
                "priority_rank": trend.priority_rank,
                "research_date": trend.research_date,
            }
        )
    items.sort(
        key=lambda row: (
            TREND_LEVEL_ORDER[row["trend_level"]],
            row["priority_rank"] if row["priority_rank"] is not None else 9999,
            -(row["research_date"].toordinal() if row["research_date"] is not None else 0),
            str(row["stock_name"] or ""),
            row["stock_id"],
        )
    )
    for index, row in enumerate(items[:limit], start=1):
        row["rank"] = index
    return items[:limit]


def _valuation_trends(db: Session, stock_ids: list[int], stock_by_id: dict[int, Stock]) -> list[dict]:
    if not stock_ids:
        return []
    rows = _last_inserted_per_research_day(
        list(
            db.scalars(
                select(StockValuationSnapshot)
                .where(StockValuationSnapshot.stock_id.in_(stock_ids), StockValuationSnapshot.analysis_date.is_not(None))
                .order_by(StockValuationSnapshot.stock_id.asc(), StockValuationSnapshot.analysis_date.asc(), StockValuationSnapshot.id.asc())
            )
        ),
        lambda item: item.analysis_date,
        lambda item: item.stock_id,
    )
    points_by_stock: dict[int, list[dict]] = defaultdict(list)
    for row in rows:
        points_by_stock[row.stock_id].append(_valuation_point(row))
    trends = []
    for stock_id in stock_ids:
        stock = stock_by_id.get(stock_id)
        trends.append(
            {
                "stock_id": stock_id,
                "stock_name": stock.stock_name if stock else None,
                "stock_code": stock.stock_code if stock else None,
                "points": points_by_stock.get(stock_id, []),
            }
        )
    return trends


def _latest_note(db: Session, stock_id: int) -> dict | None:
    notes = list_stock_notes(db, stock_id)
    if not notes:
        return None
    item = notes[0]
    return {
        "id": item.id,
        "note_type": item.note_type,
        "title": item.title,
        "content": _summary(item.content, limit=180) or "",
        "updated_at": item.updated_at,
    }


def _selected_stock_summary(
    db: Session,
    stock_id: int | None,
    stock: Stock | None,
    pool_item: StockPoolItem | None,
    tracks: list[dict],
    latest_score: StockScoreSnapshot | None,
) -> dict | None:
    if stock_id is None:
        return None
    return {
        "stock_id": stock_id,
        "stock_name": stock.stock_name if stock else None,
        "stock_code": stock.stock_code if stock else None,
        "status": pool_item.status if pool_item else None,
        "reason": pool_item.reason if pool_item else None,
        "tracks": tracks,
        "latest_score": _score_point(latest_score),
        "latest_valuation": _latest_valuation(db, stock_id),
        "latest_note": _latest_note(db, stock_id),
        "recent_materials": _dashboard_materials(db, [stock_id], {stock_id: stock} if stock else {}, status=None, limit=10),
    }


def _sync_stock_track_relations(db: Session, stock_id: int, track_ids: list[int]) -> None:
    selected_ids = set(dict.fromkeys(track_ids))
    if selected_ids:
        valid_ids = set(
            db.scalars(select(Track.id).where(Track.id.in_(selected_ids), Track.status != "archived")).all()
        )
        missing_ids = selected_ids - valid_ids
        if missing_ids:
            raise ValueError("track not found or archived")
    relations = list(db.scalars(select(StockTrackRelation).where(StockTrackRelation.stock_id == stock_id)))
    relation_by_track = {relation.track_id: relation for relation in relations}
    for track_id, relation in relation_by_track.items():
        if relation.status == "active" and track_id not in selected_ids:
            relation.status = "disabled"
    for track_id in selected_ids:
        relation = relation_by_track.get(track_id)
        if relation is None:
            db.add(StockTrackRelation(stock_id=stock_id, track_id=track_id, status="active"))
        else:
            relation.status = "active"


def ensure_score_import_enabled(db: Session, payload: dict) -> None:
    config = get_config(db, "stock_analysis.score_import_mode")
    mode = (config.config_value or "").strip().strip('"') if config and config.enabled else "active"
    if mode not in {"active", "legacy_only"}:
        raise ValueError("评分导入已暂停")
    if mode == "legacy_only" and {"continuity", "previous_snapshot_id", "previous_report_id"} & payload.keys():
        raise ValueError("当前导入器仅兼容旧格式，新版报告保留待处理")


def create_score(
    db: Session, stock_id: int, payload: StockScoreSnapshotCreate, *, report_id: int | None = None, commit: bool = True,
) -> StockScoreSnapshot:
    data = payload.model_dump(exclude_unset=True)
    ensure_score_import_enabled(db, data)
    stock = db.get(Stock, stock_id)
    if stock is None:
        raise ValueError("标的不存在")
    if report_id is not None and db.get(Report, report_id) is None:
        raise ValueError("来源报告不存在")
    if report_id is not None:
        existing = get_score_by_report(db, report_id)
        if existing is not None:
            return existing
    continuity = data.get("continuity")
    baseline = None
    if continuity is not None:
        reference_ids = {item["report_id"] for item in continuity["previous_checks"]}
        if continuity["previous_report_id"] is not None:
            reference_ids.add(continuity["previous_report_id"])
        if report_id in reference_ids:
            raise ValueError("不能引用本次报告作为历史来源")
        references = {key: _score_report_reference(db, key) for key in reference_ids}
        for key, source in references.items():
            source_code = str(source.get("company_code") or "").strip().upper()
            if source_code.endswith((".SH", ".SZ", ".BJ")):
                source_code = source_code.rsplit(".", 1)[0]
            same_stock = source.get("stock_id") == stock_id if source.get("id") is not None else source_code == stock.stock_code
            if not same_stock or str(source.get("researcher_code") or "").strip() != payload.researcher_code or source["report_time"] > payload.report_time:
                raise ValueError(f"报告 {key} 的标的、研究员或研究日期不符")
        for check in continuity["previous_checks"]:
            source = references[check["report_id"]]
            items = (source.get("continuity") or {}).get("next_checks", [])
            if not any(item["id"] == check["check_id"] for item in items):
                raise ValueError(f"无效验证引用: {check['report_id']}/{check['check_id']}")
        baseline = references.get(continuity["previous_report_id"])
        validate_score_changes(data, baseline)
    data.pop("continuity", None)
    item = StockScoreSnapshot(
        stock_id=stock_id, report_id=report_id,
        previous_snapshot_id=baseline.get("id") if baseline else None,
        continuity_json=json.dumps(continuity, ensure_ascii=False) if continuity is not None else None,
        **data,
    )
    db.add(item)
    if commit:
        try:
            db.commit()
        except Exception:
            db.rollback()
            raise
        db.refresh(item)
    else:
        db.flush()
    return item


def list_scores(db: Session, stock_id: int) -> list[StockScoreSnapshot]:
    return list(db.scalars(select(StockScoreSnapshot).where(StockScoreSnapshot.stock_id == stock_id).order_by(StockScoreSnapshot.report_time.desc(), StockScoreSnapshot.id.desc())))


def get_score_by_report(db: Session, report_id: int) -> StockScoreSnapshot | None:
    return db.scalar(select(StockScoreSnapshot).where(StockScoreSnapshot.report_id == report_id))


def _score_report_reference(db: Session, report_id: int) -> dict:
    snapshot = get_score_by_report(db, report_id)
    if snapshot is not None:
        return _score_snapshot_dict(snapshot)
    report = db.get(Report, report_id)
    match = re.fullmatch(r".+-(\d{4}-\d{2}-\d{2})-标的评级报告", report.title.strip()) if report else None
    if not match or not resolve_report_path(report).is_file():
        raise ValueError(f"评分报告不存在或原文不可读: {report_id}")
    source = extract_trailing_json_object(resolve_report_path(report).read_text(encoding="utf-8"))
    report_time = date.fromisoformat(match.group(1))
    if source.get("report_time") is not None and source["report_time"] != report_time.isoformat():
        raise ValueError(f"报告 {report_id} 的正文日期与标题不符")
    return {**source, "id": None, "report_id": report_id, "report_time": report_time,
            "continuity": parse_continuity(source.get("continuity"))}


def _available_score_reports(db: Session, ids: set[int]) -> set[int]:
    if not ids:
        return set()
    return {row.id for row in db.scalars(select(Report).where(Report.id.in_(ids))) if resolve_report_path(row).is_file()}


def read_score_rows(db: Session, rows: list[StockScoreSnapshot]) -> list[dict]:
    result = [_score_snapshot_dict(item) for item in rows]
    by_id = {item["id"]: item for item in result}
    baseline_ids = {item["previous_snapshot_id"] for item in result} - by_id.keys() - {None}
    if baseline_ids:
        for row in db.scalars(select(StockScoreSnapshot).where(StockScoreSnapshot.id.in_(baseline_ids))):
            by_id[row.id] = _score_snapshot_dict(row)
    by_report = {item["report_id"]: item for item in by_id.values() if item["report_id"] is not None}
    report_ids = {item["report_id"] for item in result if item["report_id"] is not None}
    for item in result:
        body = item.get("continuity") or {}
        if body.get("previous_report_id") is not None:
            report_ids.add(body["previous_report_id"])
        report_ids.update(check["report_id"] for check in body.get("previous_checks", []))
    reports = _available_score_reports(db, report_ids)
    for item in result:
        baseline = by_id.get(item["previous_snapshot_id"])
        item["comparison"] = score_comparison(item, baseline)
        item["comparison"]["report_available"] = item["comparison"]["report_id"] in reports
        item["report_available"] = item["report_id"] in reports
        item["check_sources"] = []
        for check in (item["continuity"] or {}).get("previous_checks", []):
            source_id = check["report_id"]
            if source_id not in by_report:
                try:
                    by_report[source_id] = _score_report_reference(db, source_id)
                except (ValueError, OSError):
                    by_report[source_id] = None
            source = by_report[source_id]
            origin = next((entry for entry in (source.get("continuity") or {}).get("next_checks", []) if entry["id"] == check["check_id"]), None) if source else None
            item["check_sources"].append({
                "report_id": source_id, "check_id": check["check_id"],
                "condition": origin["condition"] if origin else None,
                "source_missing": origin is None,
                "report_available": source_id in reports,
            })
    return result


def create_valuation(db: Session, stock_id: int, payload: StockValuationSnapshotCreate) -> StockValuationSnapshot:
    item = StockValuationSnapshot(stock_id=stock_id, **payload.model_dump())
    db.add(item)
    db.commit()
    db.refresh(item)
    return item


def create_trend(db: Session, stock_id: int, payload: StockTrendSnapshotCreate) -> StockTrendSnapshot:
    item = StockTrendSnapshot(stock_id=stock_id, **payload.model_dump())
    db.add(item)
    db.commit()
    db.refresh(item)
    return item


def list_trends(db: Session, stock_id: int) -> list[StockTrendSnapshot]:
    return list(
        db.scalars(
            select(StockTrendSnapshot)
            .where(StockTrendSnapshot.stock_id == stock_id)
            .order_by(StockTrendSnapshot.research_date.desc(), StockTrendSnapshot.id.desc())
        )
    )


def delete_trend(db: Session, trend_id: int) -> bool:
    item = db.get(StockTrendSnapshot, trend_id)
    if item is None:
        return False
    db.delete(item)
    db.commit()
    return True


def delete_score(db: Session, score_id: int) -> bool:
    item = db.get(StockScoreSnapshot, score_id)
    if item is None:
        return False
    db.delete(item)
    db.commit()
    return True


def list_score_comparison(db: Session) -> list[dict]:
    rows = db.execute(
        select(StockPoolItem, Stock)
        .join(Stock, Stock.id == StockPoolItem.stock_id)
        .order_by(StockPoolItem.updated_at.desc())
    ).all()
    return [_score_comparison_dict(db, item, stock) for item, stock in rows]


def _score_comparison_dict(db: Session, item: StockPoolItem, stock: Stock) -> dict:
    score = db.scalar(
        select(StockScoreSnapshot)
        .where(StockScoreSnapshot.stock_id == item.stock_id)
        .order_by(StockScoreSnapshot.report_time.desc(), StockScoreSnapshot.id.desc())
        .limit(1)
    )
    row = {
        "stock_id": item.stock_id,
        "symbol": stock.symbol,
        "stock_code": stock.stock_code,
        "stock_name": stock.stock_name,
        "status": item.status,
        "tracks": _active_track_summaries_for_stock(db, item.stock_id),
        "score_id": None,
        "report_time": None,
        "researcher_code": None,
        "investment_level": None,
        "business_moat_score": None,
        "management_score": None,
        "governance_score": None,
        "strategy_score": None,
        "certainty_score": None,
        "growth_score": None,
        "total_score": None,
        "core_logic": None,
        "primary_risk": None,
        "created_at": None,
    }
    if score is None:
        return row
    row.update(
        {
            "score_id": score.id,
            "report_time": score.report_time,
            "researcher_code": score.researcher_code,
            "investment_level": score.investment_level,
            "business_moat_score": score.business_moat_score,
            "management_score": score.management_score,
            "governance_score": score.governance_score,
            "strategy_score": score.strategy_score,
            "certainty_score": score.certainty_score,
            "growth_score": score.growth_score,
            "total_score": score.total_score,
            "core_logic": score.core_logic,
            "primary_risk": score.primary_risk,
            "created_at": score.created_at,
        }
    )
    return row


TREND_COMPARISON_FIELDS = (
    "research_date",
    "market_data_date",
    "researcher_code",
    "trend_level",
    "suggested_group",
    "priority_rank",
    "main_track",
    "company_position",
    "stock_stage",
    "remaining_upside",
    "trend_duration",
    "core_logic",
    "primary_risk",
    "next_verification",
    "data_gaps",
)


def list_trend_comparison(db: Session) -> list[dict]:
    """标的池各标的最新一份趋势研究，口径同评分、估值对比：没有趋势快照的标的字段全为 None。"""
    rows = db.execute(
        select(StockPoolItem, Stock)
        .join(Stock, Stock.id == StockPoolItem.stock_id)
        .order_by(StockPoolItem.updated_at.desc())
    ).all()
    return [_trend_comparison_dict(db, item, stock) for item, stock in rows]


def _trend_comparison_dict(db: Session, item: StockPoolItem, stock: Stock) -> dict:
    trend = db.scalar(
        select(StockTrendSnapshot)
        .where(StockTrendSnapshot.stock_id == item.stock_id)
        .order_by(StockTrendSnapshot.research_date.desc(), StockTrendSnapshot.id.desc())
        .limit(1)
    )
    return {
        "stock_id": item.stock_id,
        "symbol": stock.symbol,
        "stock_code": stock.stock_code,
        "stock_name": stock.stock_name,
        "status": item.status,
        "tracks": _active_track_summaries_for_stock(db, item.stock_id),
        "trend_id": trend.id if trend else None,
        **{field: getattr(trend, field) if trend else None for field in TREND_COMPARISON_FIELDS},
    }


def list_valuation_comparison(db: Session) -> list[dict]:
    rows = db.execute(
        select(StockPoolItem, Stock)
        .join(Stock, Stock.id == StockPoolItem.stock_id)
        .order_by(StockPoolItem.updated_at.desc())
    ).all()
    return [_valuation_comparison_dict(db, item, stock) for item, stock in rows]


def _valuation_comparison_dict(db: Session, item: StockPoolItem, stock: Stock) -> dict:
    valuation = db.scalar(
        select(StockValuationSnapshot)
        .where(StockValuationSnapshot.stock_id == item.stock_id)
        .order_by(StockValuationSnapshot.analysis_date.desc(), StockValuationSnapshot.id.desc())
        .limit(1)
    )
    row = {
        "stock_id": item.stock_id,
        "symbol": stock.symbol,
        "stock_code": stock.stock_code,
        "stock_name": stock.stock_name,
        "status": item.status,
        "tracks": _active_track_summaries_for_stock(db, item.stock_id),
        "valuation_id": None,
        "company": None,
        "company_code": None,
        "report_period": None,
        "report_release_date": None,
        "current_market_value": None,
        "financial_performance_json": None,
        "trend_reference_json": None,
        "guidance_check_json": None,
        "quarter_performance": None,
        "quarter_main_reason": None,
        "profit_model_json": None,
        "fcf_model_json": None,
        "revenue_model_json": None,
        "primary_model": None,
        "expected_market_value_3y": None,
        "expectation_gap_rate": None,
        "analysis_date": None,
        "researcher": None,
        "created_at": None,
    }
    if valuation is None:
        return row
    row.update(
        {
            "valuation_id": valuation.id,
            "company": valuation.company,
            "company_code": valuation.company_code,
            "report_period": valuation.report_period,
            "report_release_date": valuation.report_release_date,
            "current_market_value": valuation.current_market_value,
            "financial_performance_json": valuation.financial_performance_json,
            "trend_reference_json": valuation.trend_reference_json,
            "guidance_check_json": valuation.guidance_check_json,
            "quarter_performance": valuation.quarter_performance,
            "quarter_main_reason": valuation.quarter_main_reason,
            "profit_model_json": valuation.profit_model_json,
            "fcf_model_json": valuation.fcf_model_json,
            "revenue_model_json": valuation.revenue_model_json,
            "primary_model": valuation.primary_model,
            "expected_market_value_3y": valuation.expected_market_value_3y,
            "expectation_gap_rate": valuation.expectation_gap_rate,
            "analysis_date": valuation.analysis_date,
            "researcher": valuation.researcher,
            "created_at": valuation.created_at,
            **_live_valuation_fields(db, [valuation]).get(valuation.id, {}),
        }
    )
    return row


def create_compare_group(db: Session, payload: StockCompareGroupCreate) -> StockCompareGroup:
    item = StockCompareGroup(**payload.model_dump())
    db.add(item)
    db.commit()
    db.refresh(item)
    return item


def list_compare_groups(db: Session) -> list[StockCompareGroup]:
    return list(db.scalars(select(StockCompareGroup).order_by(StockCompareGroup.id.desc())))


def list_track_relations(db: Session, stock_id: int) -> list[dict]:
    rows = db.execute(
        select(StockTrackRelation, Track)
        .join(Track, Track.id == StockTrackRelation.track_id)
        .where(StockTrackRelation.stock_id == stock_id)
        .order_by(StockTrackRelation.updated_at.desc(), StockTrackRelation.id.desc())
    ).all()
    return [_relation_dict(relation, track) for relation, track in rows]


def list_stocks_for_track(db: Session, track_id: int) -> list[dict]:
    rows = db.execute(
        select(StockTrackRelation, Track)
        .join(Track, Track.id == StockTrackRelation.track_id)
        .where(StockTrackRelation.track_id == track_id)
        .order_by(StockTrackRelation.updated_at.desc(), StockTrackRelation.id.desc())
    ).all()
    return [_relation_dict(relation, track) for relation, track in rows]


def bind_track(db: Session, stock_id: int, payload: StockTrackRelationCreate) -> dict:
    track = db.get(Track, payload.track_id)
    if track is None:
        raise ValueError("track not found")
    relation = db.scalar(
        select(StockTrackRelation).where(
            StockTrackRelation.stock_id == stock_id,
            StockTrackRelation.track_id == payload.track_id,
        )
    )
    if relation is None:
        relation = StockTrackRelation(stock_id=stock_id, **payload.model_dump())
        db.add(relation)
    else:
        for key, value in payload.model_dump().items():
            setattr(relation, key, value)
    db.commit()
    db.refresh(relation)
    return _relation_dict(relation, track)


def update_track_relation(db: Session, relation_id: int, payload: StockTrackRelationUpdate) -> dict | None:
    relation = db.get(StockTrackRelation, relation_id)
    if relation is None:
        return None
    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(relation, key, value)
    db.commit()
    db.refresh(relation)
    track = db.get(Track, relation.track_id)
    return _relation_dict(relation, track)


def disable_track_relation(db: Session, relation_id: int) -> dict | None:
    relation = db.get(StockTrackRelation, relation_id)
    if relation is None:
        return None
    relation.status = "disabled"
    db.commit()
    db.refresh(relation)
    track = db.get(Track, relation.track_id)
    return _relation_dict(relation, track)


def _relation_dict(relation: StockTrackRelation, track: Track | None) -> dict:
    return {
        "id": relation.id,
        "stock_id": relation.stock_id,
        "track_id": relation.track_id,
        "relation_type": relation.relation_type,
        "conviction": relation.conviction,
        "reason": relation.reason,
        "status": relation.status,
        "created_at": relation.created_at,
        "updated_at": relation.updated_at,
        "track": _track_dict(track) if track is not None else None,
    }


def _track_dict(track: Track) -> dict:
    return {
        "id": track.id,
        "name": track.name,
        "status": track.status,
    }


_UNSET = object()


def _stock_material_dict(
    db: Session,
    item: "StockMaterial",
    stock: Stock | None = None,
    *,
    source: SourceItem | None | object = _UNSET,
    disclosure: CompanyDisclosure | None | object = _UNSET,
) -> dict:
    material = {
        "id": item.id,
        "stock_id": item.stock_id,
        "stock_name": stock.stock_name if stock is not None else None,
        "stock_code": stock.stock_code if stock is not None else None,
        "material_type": item.material_type,
        "material_id": item.material_id,
        "impact_direction": item.impact_direction,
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
        "disclosure_type": None,
        "report_period": None,
        "parse_status": None,
    }
    if item.material_type == "source_item":
        resolved_source = db.get(SourceItem, item.material_id) if source is _UNSET else source
        if resolved_source is not None:
            material.update(
                material_title=resolved_source.title,
                material_summary=_summary(resolved_source.content),
                material_source_name=resolved_source.source_name,
                material_url=resolved_source.source_url,
                material_time=resolved_source.publish_time.isoformat() if resolved_source.publish_time else _isoformat(resolved_source.created_at),
            )
    elif item.material_type == "company_disclosure":
        resolved_disclosure = db.get(CompanyDisclosure, item.material_id) if disclosure is _UNSET else disclosure
        if resolved_disclosure is not None:
            material.update(
                material_title=resolved_disclosure.title,
                material_summary=resolved_disclosure.title,
                material_source_name=resolved_disclosure.source,
                material_url=resolved_disclosure.source_url,
                material_time=resolved_disclosure.publish_time.isoformat()
                if resolved_disclosure.publish_time
                else _isoformat(resolved_disclosure.created_at),
                disclosure_type=resolved_disclosure.disclosure_type,
                report_period=resolved_disclosure.report_period,
                parse_status=resolved_disclosure.parse_status,
            )
    return material


def _summary(value: str | None, limit: int = 240) -> str | None:
    text = " ".join(str(value or "").split())
    if not text:
        return None
    return text if len(text) <= limit else f"{text[:limit]}..."


def _isoformat(value: object) -> str | None:
    return value.isoformat() if hasattr(value, "isoformat") else None


def _stock_material_stats(db: Session, stock_id: int) -> dict:
    """详情只回最近若干条材料，计数与更新时间走单条聚合查询。"""
    row = db.execute(
        select(
            func.count(StockMaterial.id),
            func.sum(case((StockMaterial.importance_level == "high", 1), else_=0)),
            func.max(StockMaterial.updated_at),
        ).where(StockMaterial.stock_id == stock_id)
    ).one()
    return {
        "total": int(row[0] or 0),
        "high_importance": int(row[1] or 0),
        "last_updated_at": row[2],
    }


def _stock_material_joined_select(effective_time):
    return (
        select(
            StockMaterial,
            SourceItem.id.label("source_id"),
            SourceItem.title.label("source_title"),
            func.substr(SourceItem.content, 1, _SOURCE_SUMMARY_PREFIX_CHARS).label("source_content_prefix"),
            SourceItem.source_name.label("source_name"),
            SourceItem.source_url.label("source_url"),
            SourceItem.publish_time.label("source_publish_time"),
            SourceItem.created_at.label("source_created_at"),
            CompanyDisclosure,
            effective_time.label("effective_time"),
        )
        .outerjoin(
            SourceItem,
            and_(StockMaterial.material_type == "source_item", StockMaterial.material_id == SourceItem.id),
        )
        .outerjoin(
            CompanyDisclosure,
            and_(StockMaterial.material_type == "company_disclosure", StockMaterial.material_id == CompanyDisclosure.id),
        )
    )


def _source_summary_from_row(row) -> _SourceSummaryRef | None:
    if row.source_id is None:
        return None
    return _SourceSummaryRef(
        title=row.source_title,
        content=row.source_content_prefix,
        source_name=row.source_name,
        source_url=row.source_url,
        publish_time=row.source_publish_time,
        created_at=row.source_created_at,
    )


def list_stock_materials(db: Session, stock_id: int, *, limit: int | None = None) -> list[dict]:
    effective_time = _stock_material_effective_time()
    stmt = (
        _stock_material_joined_select(effective_time)
        .where(StockMaterial.stock_id == stock_id)
        .order_by(effective_time.desc(), StockMaterial.id.desc())
    )
    if limit is not None:
        stmt = stmt.limit(limit)
    rows = db.execute(stmt).all()
    return [
        _stock_material_dict(
            db,
            row.StockMaterial,
            source=_source_summary_from_row(row),
            disclosure=row.CompanyDisclosure,
        )
        for row in rows
    ]


def _stock_material_effective_time():
    return func.coalesce(
        SourceItem.publish_time,
        SourceItem.created_at,
        CompanyDisclosure.publish_time,
        CompanyDisclosure.created_at,
        StockMaterial.updated_at,
    )


def _stock_materials_page(
    db: Session,
    *,
    stock_id: int | None = None,
    statuses: list[str] | None = None,
    limit: int | None = 50,
    offset: int = 0,
) -> MaterialPage[dict]:
    safe_limit = normalize_limit(limit)
    safe_offset = normalize_offset(offset)
    effective_time = _stock_material_effective_time()
    filters = []
    if stock_id is not None:
        filters.append(StockMaterial.stock_id == stock_id)
    if statuses:
        filters.append(StockMaterial.status.in_(statuses))

    count_stmt = select(func.count(StockMaterial.id))
    if filters:
        count_stmt = count_stmt.where(*filters)
    total = int(db.scalar(count_stmt) or 0)

    joined_from = _stock_material_joined_select(effective_time)
    if filters:
        joined_from = joined_from.where(*filters)
    rows = db.execute(
        joined_from.order_by(effective_time.desc(), StockMaterial.id.desc()).limit(safe_limit).offset(safe_offset)
    ).all()
    stock_ids = {row.StockMaterial.stock_id for row in rows}
    stocks_by_id = (
        {stock.id: stock for stock in db.scalars(select(Stock).where(Stock.id.in_(stock_ids)))} if stock_ids else {}
    )
    page_days = {day for row in rows if (day := to_beijing_date(row.effective_time)) is not None}
    day_stats = []
    if page_days:
        start_dt, end_dt = material_day_window(page_days)
        stat_stmt = (
            select(effective_time, StockMaterial.impact_direction)
            .select_from(StockMaterial)
            .outerjoin(
                SourceItem,
                and_(StockMaterial.material_type == "source_item", StockMaterial.material_id == SourceItem.id),
            )
            .outerjoin(
                CompanyDisclosure,
                and_(StockMaterial.material_type == "company_disclosure", StockMaterial.material_id == CompanyDisclosure.id),
            )
            .where(*filters, effective_time >= start_dt, effective_time < end_dt)
        )
        day_stats = build_material_day_stats(db.execute(stat_stmt).all(), page_days)
    return make_material_page(
        [
            _stock_material_dict(
                db,
                row.StockMaterial,
                stocks_by_id.get(row.StockMaterial.stock_id),
                source=_source_summary_from_row(row),
                disclosure=row.CompanyDisclosure,
            )
            for row in rows
        ],
        total,
        safe_limit,
        safe_offset,
        day_stats,
    )


def list_stock_materials_page(
    db: Session,
    stock_id: int,
    statuses: list[str] | None = None,
    limit: int | None = 50,
    offset: int = 0,
) -> MaterialPage[dict]:
    return _stock_materials_page(db, stock_id=stock_id, statuses=statuses, limit=limit, offset=offset)


def list_all_stock_materials(db: Session) -> list[dict]:
    stmt = (
        select(StockMaterial)
        .order_by(StockMaterial.updated_at.desc(), StockMaterial.id.desc())
    )
    return [_stock_material_dict(db, item) for item in db.scalars(stmt)]


def list_all_stock_materials_page(
    db: Session,
    statuses: list[str] | None = None,
    stock_id: int | None = None,
    limit: int | None = 50,
    offset: int = 0,
) -> MaterialPage[dict]:
    return _stock_materials_page(db, stock_id=stock_id, statuses=statuses, limit=limit, offset=offset)


def list_stock_daily_bars(
    db: Session,
    stock_id: int,
    *,
    start_date: date | None = None,
    end_date: date | None = None,
    refresh: bool = False,
    years: int = 3,
    adj: str = "qfq",
) -> list[StockDailyBar] | None:
    stock = db.get(Stock, stock_id)
    if stock is None:
        return None

    cache_count_stmt = select(func.count(StockDailyBar.id)).where(
        StockDailyBar.stock_id == stock_id,
        StockDailyBar.adj == adj,
        StockDailyBar.source == "tushare",
    )
    if start_date is not None:
        cache_count_stmt = cache_count_stmt.where(StockDailyBar.trade_date >= start_date)
    if end_date is not None:
        cache_count_stmt = cache_count_stmt.where(StockDailyBar.trade_date <= end_date)
    has_cached_rows = db.scalar(cache_count_stmt)
    if refresh or not has_cached_rows:
        refresh_stock_daily_bars(
            db,
            stock,
            years=years,
            adj=adj,
            start_date=start_date,
            end_date=end_date,
            force_refresh=refresh,
        )

    stmt = select(StockDailyBar).where(
        StockDailyBar.stock_id == stock_id,
        StockDailyBar.adj == adj,
        StockDailyBar.source == "tushare",
    )
    if start_date is not None:
        stmt = stmt.where(StockDailyBar.trade_date >= start_date)
    if end_date is not None:
        stmt = stmt.where(StockDailyBar.trade_date <= end_date)
    return list(db.scalars(stmt.order_by(StockDailyBar.trade_date.asc(), StockDailyBar.id.asc())))


def list_cached_stock_daily_bars(
    db: Session,
    stock_id: int,
    *,
    start_date: date | None = None,
    end_date: date | None = None,
    limit: int | None = 50,
    adj: str = "qfq",
) -> list[StockDailyBar] | None:
    if db.get(Stock, stock_id) is None:
        return None
    safe_limit = normalize_limit(limit, maximum=DAILY_BAR_MAX_LIMIT)
    stmt = select(StockDailyBar).where(
        StockDailyBar.stock_id == stock_id,
        StockDailyBar.adj == adj,
        StockDailyBar.source == "tushare",
    )
    if start_date is not None:
        stmt = stmt.where(StockDailyBar.trade_date >= start_date)
    if end_date is not None:
        stmt = stmt.where(StockDailyBar.trade_date <= end_date)
    rows = list(db.scalars(stmt.order_by(StockDailyBar.trade_date.desc(), StockDailyBar.id.desc()).limit(safe_limit)))
    return list(reversed(rows))


def refresh_stock_daily_bars(
    db: Session,
    stock: Stock,
    *,
    years: int = 3,
    adj: str = "qfq",
    start_date: date | None = None,
    end_date: date | None = None,
    force_refresh: bool = False,
) -> JobResult:
    if adj not in {"qfq", "raw", "hfq"}:
        raise ValueError(f"unsupported stock daily bar adjustment: {adj}")
    # 手动指定 raw 也成对刷新，避免只改一侧价格。原有 hfq 单独处理。
    fetch_adj = "qfq" if adj == "raw" else adj
    end = end_date or date.today()
    start = start_date or end - timedelta(days=max(int(years), 1) * 366)
    ts_code = _stock_ts_code(stock)
    if start > end or start > date.today():
        return JobResult(success=True, message=f"empty daily bar range for {ts_code}", skipped_count=1)
    rows = tushare_client.fetch_a_stock_daily_bar_rows(
        ts_code,
        start_date=start.strftime("%Y%m%d"),
        end_date=end.strftime("%Y%m%d"),
        adj=fetch_adj,
        ma=list(_DAILY_MA_WINDOWS),
    )
    series = _normalize_daily_bar_rows(rows, ts_code=ts_code, adj=fetch_adj, start=start, end=end)
    normalized = series[fetch_adj]
    if not normalized:
        return JobResult(success=True, message=f"no daily bars fetched for {ts_code}", skipped_count=1)

    _fill_missing_moving_averages(normalized)

    try:
        # PostgreSQL 上串行化同一标的的定时和手动更新，两个口径共用一次提交。
        stock_id = db.scalar(select(Stock.id).where(Stock.id == stock.id).with_for_update(key_share=True))
        if stock_id is None:
            raise RuntimeError(f"stock no longer exists: {ts_code}")
        counts = {kind: _save_stock_daily_bars(db, stock_id, kind, bars) for kind, bars in series.items()}
        db.commit()
    except Exception:
        db.rollback()
        raise

    return JobResult(
        success=True,
        message=f"synced {len(normalized)} daily bars for {ts_code}",
        fetched_count=len(normalized),
        processed_count=1,
        inserted_count=counts[adj]["inserted"],
        updated_count=counts[adj]["updated"],
        extra={"ts_code": ts_code, "adj": adj, "force_refresh": force_refresh, "by_adj": counts},
    )


def _save_stock_daily_bars(db: Session, stock_id: int, adj: str, rows: list[dict]) -> dict[str, int]:
    existing = {
        item.trade_date: item
        for item in db.scalars(
            select(StockDailyBar).where(
                StockDailyBar.stock_id == stock_id,
                StockDailyBar.trade_date.in_([row["trade_date"] for row in rows]),
                StockDailyBar.adj == adj,
                StockDailyBar.source == "tushare",
            )
        )
    }
    inserted = updated = 0
    for row in rows:
        item = existing.get(row["trade_date"])
        if item is None:
            db.add(StockDailyBar(stock_id=stock_id, adj=adj, source="tushare", **row))
            inserted += 1
            continue

        # 写入新收盘价前判断，除权后不能沿用旧价格算出的均线。
        keep_missing_ma = adj == "hfq" or (adj == "qfq" and item.close == row["close"])
        changed = False
        for key, value in row.items():
            if keep_missing_ma and value is None and key.startswith("ma"):
                continue
            if getattr(item, key) != value:
                setattr(item, key, value)
                changed = True
        if changed:
            updated += 1
    return {"inserted": inserted, "updated": updated, "unchanged": len(rows) - inserted - updated}


def sync_daily_bars(
    db: Session,
    *,
    stock_code: str | None = None,
    pool_status: str = "focused,watching,candidate",
    years: int = 3,
    adj: str = "qfq",
    force_refresh: bool = False,
    max_stocks: int = 200,
) -> JobResult:
    stocks = _daily_bar_target_stocks(
        db,
        stock_code=stock_code,
        pool_status=pool_status,
        max_stocks=max_stocks,
    )
    if not stocks:
        return JobResult(success=True, message="no target stocks", skipped_count=1, extra={"per_stock": []})

    fetched = inserted = updated = skipped = failed = 0
    per_stock: list[dict] = []
    by_adj: dict[str, dict[str, int]] = {}
    for stock in stocks:
        identity = {
            "stock_id": stock.id,
            "stock_code": stock.stock_code,
            "stock_name": stock.stock_name,
            "ts_code": _stock_ts_code(stock),
        }
        try:
            result = refresh_stock_daily_bars(
                db,
                stock,
                years=years,
                adj=adj,
                force_refresh=force_refresh,
            )
        except Exception as exc:
            result = JobResult(success=False, message=str(exc))
        if not result.success:
            failed += 1
            per_stock.append({**identity, "status": "failed", "error": result.message})
            continue

        fetched += result.fetched_count
        inserted += result.inserted_count
        updated += result.updated_count
        skipped += result.skipped_count
        stock_counts = (result.extra or {}).get("by_adj", {})
        for kind, counts in stock_counts.items():
            totals = by_adj.setdefault(kind, {})
            for key, value in counts.items():
                totals[key] = totals.get(key, 0) + value
        per_stock.append(
            {
                **identity,
                "status": "success" if result.fetched_count else "skipped",
                "by_adj": stock_counts,
                "fetched": result.fetched_count,
                "inserted": result.inserted_count,
                "updated": result.updated_count,
                "skipped": result.skipped_count,
                "message": result.message,
            }
        )

    message = f"本次同步 {len(stocks)} 只股票，成功 {len(stocks) - skipped - failed} 只"
    if skipped:
        message += f"，跳过 {skipped} 只"
    if failed:
        message += f"，失败 {failed} 只。请重新执行同步任务。"
    return JobResult(
        success=failed == 0,
        message=message,
        fetched_count=fetched,
        processed_count=len(stocks),
        inserted_count=inserted,
        updated_count=updated,
        skipped_count=skipped + failed,
        extra={"per_stock": per_stock, "adj": adj, "years": years, "failed_count": failed, "by_adj": by_adj},
    )


def _daily_bar_target_stocks(
    db: Session,
    *,
    stock_code: str | None,
    pool_status: str,
    max_stocks: int,
) -> list[Stock]:
    if stock_code:
        code = stock_code.strip().upper()
        if "." in code:
            bare_code = code.split(".", 1)[0]
            return list(db.scalars(select(Stock).where(or_(Stock.symbol == code, Stock.stock_code == bare_code)).limit(1)))
        return list(db.scalars(select(Stock).where(Stock.stock_code == code).limit(1)))

    statuses = [item.strip() for item in str(pool_status or "").split(",") if item.strip()]
    stmt = (
        select(Stock)
        .join(StockPoolItem, StockPoolItem.stock_id == Stock.id)
        .where(Stock.status != "archived")
        .order_by(StockPoolItem.updated_at.desc(), StockPoolItem.id.desc())
        .limit(max(int(max_stocks or 200), 1))
    )
    if statuses:
        stmt = stmt.where(StockPoolItem.status.in_(statuses))
    return list(db.scalars(stmt))


def _stock_ts_code(stock: Stock) -> str:
    symbol = (stock.symbol or "").strip().upper()
    if "." in symbol:
        return symbol

    stock_code = (stock.stock_code or symbol).strip()
    exchange = (stock.exchange or "").strip().upper()
    suffix_map = {
        "SSE": "SH",
        "SH": "SH",
        "SHSE": "SH",
        "XSHG": "SH",
        "SZSE": "SZ",
        "SZ": "SZ",
        "XSHE": "SZ",
        "BSE": "BJ",
        "BJ": "BJ",
        "BJS": "BJ",
        "XBSE": "BJ",
    }
    suffix = suffix_map.get(exchange)
    if suffix is None:
        if stock_code.startswith(("6", "9")):
            suffix = "SH"
        elif stock_code.startswith(("4", "8")):
            suffix = "BJ"
        else:
            suffix = "SZ"
    return f"{stock_code}.{suffix}".upper()


def _normalize_daily_bar_rows(
    rows: list[dict], *, ts_code: str, adj: str, start: date, end: date,
) -> dict[str, list[dict]]:
    series: dict[str, list[dict]] = {adj: []}
    if adj == "qfq":
        series["raw"] = []
    seen: set[date] = set()
    for row in rows:
        trade_date = _parse_trade_date(row.get("trade_date"))
        if trade_date is None or trade_date in seen:
            raise RuntimeError(f"invalid or duplicate daily bar for {ts_code} on {trade_date}")
        if not start <= trade_date <= end:
            continue
        seen.add(trade_date)
        series[adj].append(_normalize_daily_bar(row, ts_code, trade_date))
        if adj == "qfq":
            original = row.get("raw")
            if not isinstance(original, dict) or _parse_trade_date(original.get("trade_date")) != trade_date:
                raise RuntimeError(f"unmatched raw daily bar for {ts_code} on {trade_date}")
            series["raw"].append(_normalize_daily_bar(original, ts_code, trade_date))

    for bars in series.values():
        bars.sort(key=lambda item: item["trade_date"])
    return series


def _normalize_daily_bar(row: dict, ts_code: str, trade_date: date) -> dict:
    if str(row.get("ts_code") or ts_code).strip().upper() != ts_code:
        raise RuntimeError(f"unexpected stock in daily bars for {ts_code} on {trade_date}")
    prices = {key: _float_or_none(row.get(key)) for key in ("open", "high", "low", "close")}
    if any(value is None or value <= 0 for value in prices.values()):
        # 跳过坏行会让下游误判为停牌，整股校验通过后再写库。
        raise RuntimeError(f"invalid daily price for {ts_code} on {trade_date}")
    return {
        "ts_code": ts_code,
        "trade_date": trade_date,
        **prices,
        "pre_close": _float_or_none(row.get("pre_close")),
        "change": _float_or_none(row.get("change")),
        "pct_chg": _float_or_none(row.get("pct_chg")),
        "vol": _float_or_none(row.get("vol")),
        "amount": _float_or_none(row.get("amount")),
        "ma5": _float_or_none(row.get("ma5") or row.get("ma_5")),
        "ma20": _float_or_none(row.get("ma20") or row.get("ma_20")),
        "ma60": _float_or_none(row.get("ma60") or row.get("ma_60")),
        "ma250": _float_or_none(row.get("ma250") or row.get("ma_250")),
    }


def _fill_missing_moving_averages(rows: list[dict]) -> None:
    closes: list[float] = []
    for row in rows:
        closes.append(float(row["close"]))
        for window in _DAILY_MA_WINDOWS:
            key = f"ma{window}"
            if row.get(key) is None and len(closes) >= window:
                row[key] = round(sum(closes[-window:]) / window, 6)


def _parse_trade_date(value) -> date | None:
    if isinstance(value, date) and not isinstance(value, datetime):
        return value
    text = str(value or "").strip()
    if not text:
        return None
    for fmt in ("%Y%m%d", "%Y-%m-%d"):
        try:
            return datetime.strptime(text[:10] if fmt == "%Y-%m-%d" else text, fmt).date()
        except ValueError:
            continue
    return None


def _float_or_none(value) -> float | None:
    if value is None:
        return None
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    if math.isnan(parsed) or math.isinf(parsed):
        return None
    return parsed



def create_stock_material(db: Session, stock_id: int, payload: "StockMaterialCreate") -> dict:
    existing = db.scalar(
        select(StockMaterial).where(
            StockMaterial.stock_id == stock_id,
            StockMaterial.material_type == payload.material_type,
            StockMaterial.material_id == payload.material_id,
        )
    )
    if existing is not None:
        for key, value in payload.model_dump(exclude_unset=True).items():
            setattr(existing, key, value)
        db.commit()
        db.refresh(existing)
        return _stock_material_dict(db, existing)

    item = StockMaterial(stock_id=stock_id, **payload.model_dump())
    db.add(item)
    db.commit()
    db.refresh(item)
    return _stock_material_dict(db, item)


def get_stock_material_detail(db: Session, material_id: int) -> dict | None:
    """材料详情页的数据源：在列表字段基础上补一份未截断的正文。

    列表里的 material_summary 走 _summary 截断，详情页要读全文，所以正文单独取一次。
    公告没有入库正文（只落了 parsed_text_path），正文为空，详情页靠标题和原文链接兜底。
    """
    item = db.get(StockMaterial, material_id)
    if item is None:
        return None
    stock = db.get(Stock, item.stock_id)
    material = _stock_material_dict(db, item, stock)
    material["material_content"] = _stock_material_content(db, item)
    return material


def _stock_material_content(db: Session, item: "StockMaterial") -> str | None:
    if item.material_type == "source_item":
        source = db.get(SourceItem, item.material_id)
        return source.content if source is not None else None
    return None


def update_stock_material(db: Session, material_id: int, payload: "StockMaterialUpdate") -> dict | None:
    item = db.get(StockMaterial, material_id)
    if item is None:
        return None
    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(item, key, value)
    db.commit()
    db.refresh(item)
    return _stock_material_dict(db, item)


def load_active_stock_tag_map(
    db: Session,
    tag_ids: Iterable[int] | None = None,
) -> dict[int, set[int]]:
    scoped_tag_ids = {int(tag_id) for tag_id in tag_ids} if tag_ids is not None else None
    if scoped_tag_ids is not None and not scoped_tag_ids:
        return {}
    stmt = (
        select(StockTagRelation.tag_id, StockTagRelation.stock_id)
        .join(Tag, Tag.id == StockTagRelation.tag_id)
        .join(StockPoolItem, StockPoolItem.stock_id == StockTagRelation.stock_id)
        .where(
            Tag.status == "active",
            StockTagRelation.status == "active",
        )
    )
    if scoped_tag_ids is not None:
        stmt = stmt.where(StockTagRelation.tag_id.in_(scoped_tag_ids))
    mapping: dict[int, set[int]] = defaultdict(set)
    for tag_id_val, stock_id_val in db.execute(stmt):
        mapping[int(tag_id_val)].add(int(stock_id_val))
    return dict(mapping)


def create_pending_stock_materials_for_source_items(
    db: Session,
    source_item_ids: Iterable[int],
    tag_ids: Iterable[int] | None = None,
    stock_tag_map: dict[int, set[int]] | None = None,
) -> int:
    item_ids = sorted({int(item_id) for item_id in source_item_ids})
    if not item_ids:
        return 0
    scoped_tag_ids = {int(tag_id) for tag_id in tag_ids} if tag_ids is not None else None
    if scoped_tag_ids is not None and not scoped_tag_ids:
        return 0

    candidate_pairs: set[tuple[int, int]] = set()
    if stock_tag_map is None:
        db.flush()
        candidate_stmt = (
            select(StockTagRelation.stock_id, SourceTag.source_item_id)
            .join(StockPoolItem, StockPoolItem.stock_id == StockTagRelation.stock_id)
            .join(Tag, Tag.id == StockTagRelation.tag_id)
            .join(SourceTag, SourceTag.tag_id == StockTagRelation.tag_id)
            .where(
                SourceTag.source_item_id.in_(item_ids),
                Tag.status == "active",
                StockTagRelation.status == "active",
            )
            .distinct()
        )
        if scoped_tag_ids is not None:
            candidate_stmt = candidate_stmt.where(SourceTag.tag_id.in_(scoped_tag_ids))
        for stock_id, source_item_id in db.execute(candidate_stmt):
            candidate_pairs.add((int(stock_id), int(source_item_id)))
    else:
        effective_map = (
            {tag_id: targets for tag_id, targets in stock_tag_map.items() if tag_id in scoped_tag_ids}
            if scoped_tag_ids is not None
            else stock_tag_map
        )
        if not effective_map:
            return 0
        db.flush()
        source_tag_stmt = select(SourceTag.source_item_id, SourceTag.tag_id).where(
            SourceTag.source_item_id.in_(item_ids),
        )
        if len(effective_map) <= 500:
            source_tag_stmt = source_tag_stmt.where(SourceTag.tag_id.in_(sorted(effective_map)))
        for source_item_id, tag_id in db.execute(source_tag_stmt):
            stock_ids = effective_map.get(int(tag_id))
            if not stock_ids:
                continue
            item_id_val = int(source_item_id)
            for stock_id in stock_ids:
                candidate_pairs.add((stock_id, item_id_val))

    if not candidate_pairs:
        return 0

    candidate_stock_ids = sorted({stock_id for stock_id, _ in candidate_pairs})
    candidate_item_ids = sorted({item_id for _, item_id in candidate_pairs})
    existing_stmt = select(StockMaterial.stock_id, StockMaterial.material_id).where(
        StockMaterial.material_type == "source_item",
        StockMaterial.material_id.in_(candidate_item_ids),
    )
    if len(candidate_stock_ids) <= 500:
        existing_stmt = existing_stmt.where(StockMaterial.stock_id.in_(candidate_stock_ids))
    existing_pairs = {
        (int(stock_id), int(material_id))
        for stock_id, material_id in db.execute(existing_stmt)
    }

    inserted = 0
    for stock_id, source_item_id in sorted(candidate_pairs - existing_pairs):
        db.add(
            StockMaterial(
                stock_id=stock_id,
                material_type="source_item",
                material_id=source_item_id,
                status="pending",
            )
        )
        inserted += 1
    if inserted:
        db.flush()
    return inserted


def create_pending_stock_materials_for_source_item(
    db: Session,
    source_item_id: int,
    tag_ids: list[int] | None = None,
) -> int:
    return create_pending_stock_materials_for_source_items(db, [source_item_id], tag_ids=tag_ids)
