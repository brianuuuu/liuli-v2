from dataclasses import dataclass

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from invest_assistant.modules.basic.stock_master.models import Stock
from invest_assistant.modules.basic.stock_master.schemas import StockImportItem, StockUpdate
from invest_assistant.modules.market_radar.backfill_requests import refresh_participation, restore_materials
from invest_assistant.modules.market_radar.models import StockTagRelation
from invest_assistant.modules.market_radar.service import attach_tag
from invest_assistant.modules.market_radar.tag_identities import invalidate_rankings, normalized_name, participation_changed, tag_write
from invest_assistant.modules.stock_analysis.models import StockPoolItem
import invest_assistant.modules.track_discovery.models  # noqa: F401


@dataclass
class StockSyncResult:
    total: int
    inserted: int
    updated: int
    disabled: int
    sse: int
    szse: int
    bj: int


def parse_a_stock_code(code: str) -> tuple[str, str, str, str]:
    normalized = str(code or "").strip()
    if len(normalized) < 6 and normalized.isdigit():
        normalized = normalized.zfill(6)
    if normalized.startswith("6"):
        exchange = "SSE"
        symbol = f"{normalized}.SH"
        market = "STAR" if normalized.startswith("688") else "MAIN"
    elif normalized.startswith(("0", "3")):
        exchange = "SZSE"
        symbol = f"{normalized}.SZ"
        market = "GEM" if normalized.startswith(("300", "301")) else "MAIN"
    elif normalized.startswith(("4", "8")):
        exchange = "BJ"
        symbol = f"{normalized}.BJ"
        market = "BJ"
    else:
        exchange = "OTHER"
        symbol = normalized
        market = "OTHER"
    return normalized, symbol, exchange, market


def stock_name_pinyin(name: str) -> tuple[str, str]:
    if not name:
        return "", ""
    try:
        from pypinyin import lazy_pinyin
    except Exception:
        return "", ""
    try:
        parts = [part for part in lazy_pinyin(name) if part]
    except Exception:
        return "", ""
    return "".join(parts).lower(), "".join(part[0] for part in parts if part).lower()


def build_a_stock_item(code: str, name: str) -> StockImportItem | None:
    stock_code = str(code or "").strip()
    stock_name = str(name or "").strip()
    if not stock_code or not stock_name:
        return None
    stock_code, symbol, exchange, market = parse_a_stock_code(stock_code)
    name_pinyin, name_abbr = stock_name_pinyin(stock_name)
    return StockImportItem(
        symbol=symbol,
        stock_code=stock_code,
        stock_name=stock_name,
        name_pinyin=name_pinyin,
        name_abbr=name_abbr,
        market=market,
        exchange=exchange,
    )


def normalize_stock_item(item: StockImportItem) -> StockImportItem:
    derived = build_a_stock_item(item.stock_code, item.stock_name)
    if derived is None:
        return item
    return StockImportItem(
        symbol=item.symbol or derived.symbol,
        stock_code=derived.stock_code,
        stock_name=item.stock_name,
        name_pinyin=item.name_pinyin if item.name_pinyin is not None else derived.name_pinyin,
        name_abbr=item.name_abbr if item.name_abbr is not None else derived.name_abbr,
        market=item.market if item.market is not None else derived.market,
        exchange=item.exchange if item.exchange is not None else derived.exchange,
    )


def _apply_stock_item(stock: Stock, item: StockImportItem, status: str = "active") -> None:
    stock.symbol = item.symbol
    stock.stock_code = item.stock_code
    stock.stock_name = item.stock_name
    stock.name_pinyin = item.name_pinyin
    stock.name_abbr = item.name_abbr
    stock.market = item.market
    stock.exchange = item.exchange
    stock.status = status


def import_stocks(db: Session, items: list[StockImportItem]) -> list[Stock]:
    result: list[Stock] = []
    for raw_item in items:
        item = normalize_stock_item(raw_item)
        stock = db.scalar(
            select(Stock).where(Stock.stock_code == item.stock_code, Stock.exchange == item.exchange)
        )
        if stock is None:
            stock = Stock(stock_code=item.stock_code, stock_name=item.stock_name)
            db.add(stock)
        else:
            stock.stock_name = item.stock_name
        _apply_stock_item(stock, item, stock.status or "active")
        result.append(stock)
    db.commit()
    for stock in result:
        db.refresh(stock)
    return result


def sync_a_stock_basics(db: Session, items: list[StockImportItem]) -> StockSyncResult:
    if not items:
        raise ValueError("stock list is empty")
    normalized_by_key = {}
    for item in items:
        normalized = normalize_stock_item(item)
        normalized_by_key[(normalized.stock_code, normalized.exchange)] = normalized
    normalized_items = normalized_by_key.values()
    a_exchanges = {"SSE", "SZSE", "BJ"}
    exchanges = a_exchanges | {item.exchange for item in normalized_items}
    scope = Stock.exchange.in_(exchanges)
    if None in exchanges:
        scope = or_(scope, Stock.exchange.is_(None))
    inserted = 0
    disabled = 0
    restored_ids = []
    participation_changed_in_sync = False

    # 与手动更名共用写锁，锁内一次读取现有股票，避免逐只查询。
    with tag_write(db):
        stocks = {(row.stock_code, row.exchange): row for row in db.scalars(
            select(Stock).where(scope).execution_options(populate_existing=True)
        )}
        for key, item in normalized_by_key.items():
            stock = stocks.pop(key, None)
            if stock is None:
                stock = Stock()
                db.add(stock)
                inserted += 1
            elif participation_changed(stock.status, "active"):
                restored_ids.append(stock.id)
            _apply_stock_item(stock, item, "active")

        for stock in stocks.values():
            if stock.exchange not in a_exchanges or stock.status == "disabled":
                continue
            participation_changed_in_sync |= participation_changed(stock.status, "disabled")
            stock.status = "disabled"
            disabled += 1

        if participation_changed_in_sync or restored_ids:
            invalidate_rankings(db)
        if restored_ids:
            restore_materials(db, "stock", restored_ids)
    return StockSyncResult(
        total=len(normalized_items),
        inserted=inserted,
        updated=len(normalized_items) - inserted,
        disabled=disabled,
        sse=sum(1 for item in normalized_items if item.exchange == "SSE"),
        szse=sum(1 for item in normalized_items if item.exchange == "SZSE"),
        bj=sum(1 for item in normalized_items if item.exchange == "BJ"),
    )


def stock_to_dict(db: Session, stock: Stock) -> dict:
    return {
        "id": stock.id,
        "symbol": stock.symbol,
        "stock_code": stock.stock_code,
        "stock_name": stock.stock_name,
        "name_pinyin": stock.name_pinyin,
        "name_abbr": stock.name_abbr,
        "market": stock.market,
        "exchange": stock.exchange,
        "status": stock.status,
        "created_at": stock.created_at,
        "updated_at": stock.updated_at,
    }


def list_stocks(db: Session, limit: int = 100, offset: int = 0) -> list[Stock]:
    return list(db.scalars(select(Stock).order_by(Stock.id.desc()).limit(limit).offset(offset)))


def list_stock_records(db: Session, limit: int = 100, offset: int = 0) -> list[dict]:
    return [stock_to_dict(db, stock) for stock in list_stocks(db, limit=limit, offset=offset)]


def get_stock(db: Session, stock_id: int) -> Stock | None:
    return db.get(Stock, stock_id)


def search_stocks(db: Session, keyword: str) -> list[Stock]:
    pattern = f"%{keyword}%"
    return list(
        db.scalars(
            select(Stock)
            .where(
                or_(
                    Stock.symbol.like(pattern),
                    Stock.stock_code.like(pattern),
                    Stock.stock_name.like(pattern),
                    Stock.name_pinyin.like(pattern),
                    Stock.name_abbr.like(pattern),
                )
            )
            .order_by(Stock.stock_code.asc())
        )
    )


def search_stock_records(db: Session, keyword: str) -> list[dict]:
    return [stock_to_dict(db, stock) for stock in search_stocks(db, keyword)]


def update_stock(db: Session, stock: Stock, payload: StockUpdate) -> Stock:
    with tag_write(db):
        db.refresh(stock)
        values = payload.model_dump(exclude_unset=True)
        if "stock_name" in values:
            name = normalized_name(values.pop("stock_name"))
            if name.lower() != stock.stock_name.strip().lower() and (
                db.scalar(select(StockPoolItem.id).where(StockPoolItem.stock_id == stock.id))
                or db.scalar(select(StockTagRelation.id).where(
                    StockTagRelation.stock_id == stock.id, StockTagRelation.status == "active"
                ))
            ):
                attach_tag(db, "stock", stock.id, name)
            stock.stock_name = name
        before = stock.status
        for key, value in values.items():
            setattr(stock, key, value)
        refresh_participation(db, "stock", stock.id, before, stock.status)
    return stock
