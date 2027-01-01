from datetime import date, datetime
import logging
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from invest_assistant.modules.basic.stock_master.models import Stock
from invest_assistant.modules.portfolio import adjust_advice
from invest_assistant.modules.portfolio.models import (
    Portfolio,
    PortfolioCashBalance,
    PortfolioCashFlow,
    PortfolioGroup,
    PortfolioPosition,
    PortfolioPositionChange,
    PortfolioReview,
    PortfolioValueSnapshot,
)
from invest_assistant.modules.stock_analysis import service as stock_analysis_service
from invest_assistant.modules.stock_analysis.models import StockDailyBar
from invest_assistant.modules.portfolio.schemas import (
    PortfolioCashFlowCreate,
    PortfolioCashFlowRead,
    PortfolioCashUpdate,
    PortfolioCreate,
    PortfolioGroupCreate,
    PortfolioPositionChangeUpdate,
    PortfolioPositionCreate,
    PortfolioReviewCreate,
    PortfolioTradeCreate,
)
from invest_assistant.shared.time_utils import BEIJING_TZ, utc_now
from invest_assistant.services.tushare import client as tushare_client

logger = logging.getLogger(__name__)


def create_portfolio(db: Session, payload: PortfolioCreate, user_id: int | None) -> Portfolio:
    item = Portfolio(**payload.model_dump(), user_id=user_id)
    db.add(item)
    db.commit()
    db.refresh(item)
    return item


def list_portfolios(db: Session) -> list[Portfolio]:
    return list(db.scalars(select(Portfolio).order_by(Portfolio.id.desc())))


def get_portfolio(db: Session, portfolio_id: int) -> Portfolio | None:
    return db.get(Portfolio, portfolio_id)


def update_portfolio(db: Session, portfolio_id: int, payload: PortfolioCreate) -> Portfolio | None:
    item = db.get(Portfolio, portfolio_id)
    if item is None:
        return None
    item.name = payload.name
    item.base_currency = payload.base_currency
    db.commit()
    db.refresh(item)
    return item


def delete_portfolio(db: Session, portfolio_id: int) -> bool:
    item = db.get(Portfolio, portfolio_id)
    if item is None:
        return False
    related_count = _portfolio_related_count(db, portfolio_id)
    if related_count:
        raise ValueError("non-empty portfolio cannot be deleted")
    db.delete(item)
    db.commit()
    return True


def _portfolio_related_count(db: Session, portfolio_id: int) -> int:
    counts = [
        db.scalar(select(func.count(PortfolioGroup.id)).where(PortfolioGroup.portfolio_id == portfolio_id)) or 0,
        db.scalar(select(func.count(PortfolioPosition.id)).where(PortfolioPosition.portfolio_id == portfolio_id)) or 0,
        db.scalar(select(func.count(PortfolioReview.id)).where(PortfolioReview.portfolio_id == portfolio_id)) or 0,
        db.scalar(select(func.count(PortfolioCashBalance.id)).where(PortfolioCashBalance.portfolio_id == portfolio_id)) or 0,
        db.scalar(select(func.count(PortfolioCashFlow.id)).where(PortfolioCashFlow.portfolio_id == portfolio_id)) or 0,
        db.scalar(select(func.count(PortfolioValueSnapshot.id)).where(PortfolioValueSnapshot.portfolio_id == portfolio_id)) or 0,
    ]
    return int(sum(counts))


def create_group(db: Session, portfolio_id: int, payload: PortfolioGroupCreate) -> PortfolioGroup:
    item = PortfolioGroup(portfolio_id=portfolio_id, **payload.model_dump())
    db.add(item)
    db.commit()
    db.refresh(item)
    return item


def list_groups(db: Session, portfolio_id: int) -> list[PortfolioGroup]:
    return list(db.scalars(select(PortfolioGroup).where(PortfolioGroup.portfolio_id == portfolio_id).order_by(PortfolioGroup.sort_order.asc(), PortfolioGroup.id.asc())))


def update_group(db: Session, group_id: int, payload: PortfolioGroupCreate) -> PortfolioGroup | None:
    item = db.get(PortfolioGroup, group_id)
    if item is None:
        return None
    for key, value in payload.model_dump().items():
        setattr(item, key, value)
    db.commit()
    db.refresh(item)
    return item


# 清仓后保留持仓行（分组、目标仓位、备注不丢），列表和统计一律排除
CLOSED_POSITION_STATUS = "closed"

REASON_TYPES = {"ai_advice", "personal", "fund_allocation", "corporate_action", "other"}


def record_position_change(
    db: Session,
    portfolio_id: int,
    stock_id: int,
    *,
    quantity_before: float | None,
    quantity_after: float | None,
    note: str | None = None,
    change_date: date | None = None,
    price: float | None = None,
    reason_type: str | None = None,
    advice_item_id: int | None = None,
    fallback_price: float | None = None,
) -> PortfolioPositionChange | None:
    """数量没变就不留痕；提交交给调用方，保证调仓和持仓在同一个事务里。

    价格留空时按调仓日收盘价估算并标为 estimated，公司行为（送转、配股等）不估价。
    fallback_price 是持仓上的最新报价，调仓日日线还没同步时用它。"""
    before = float(quantity_before or 0)
    after = float(quantity_after or 0)
    if before == after:
        return None
    reason_type = str(reason_type or "").strip() or None
    if reason_type is not None and reason_type not in REASON_TYPES:
        raise ValueError(f"invalid reason_type: {reason_type}")
    change_date = change_date or _today_shanghai()
    if advice_item_id is not None:
        adjust_advice.validate_advice_link(db, advice_item_id, stock_id, portfolio_id)
        reason_type = "ai_advice"
    if price is not None and price <= 0:
        raise ValueError("price must be positive")
    price_source = "manual" if price is not None else None
    if price is None and reason_type != "corporate_action":
        price = _estimate_change_price(db, stock_id, change_date, fallback_price)
        price_source = "estimated" if price is not None else None
    item = PortfolioPositionChange(
        portfolio_id=portfolio_id,
        stock_id=stock_id,
        quantity_before=before,
        quantity_after=after,
        quantity_delta=after - before,
        change_date=change_date,
        price=price,
        price_source=price_source,
        reason_type=reason_type,
        advice_item_id=advice_item_id,
        note=str(note or "").strip() or None,
    )
    db.add(item)
    if advice_item_id is not None:
        db.flush()
        adjust_advice.refresh_item_execution(db, advice_item_id)
    return item


def _estimate_change_price(db: Session, stock_id: int, change_date: date, fallback_price: float | None) -> float | None:
    bar = db.scalar(
        select(StockDailyBar)
        .where(
            StockDailyBar.stock_id == stock_id,
            StockDailyBar.adj == "qfq",
            StockDailyBar.source == "tushare",
            StockDailyBar.trade_date <= change_date,
        )
        .order_by(StockDailyBar.trade_date.desc(), StockDailyBar.id.desc())
        .limit(1)
    )
    # 调仓日当天的日线还没同步时，持仓上的实时报价比更早的收盘价更接近
    if (bar is None or bar.trade_date < change_date) and fallback_price:
        return float(fallback_price)
    return float(bar.close) if bar is not None and bar.close else None


def _pop_change_fields(data: dict) -> dict:
    """PortfolioPositionCreate 里调仓留痕用的字段，不写进 portfolio_position 本身。"""
    return {
        "change_date": data.pop("change_date", None),
        "note": data.pop("change_note", None),
        "price": data.pop("change_price", None),
        "reason_type": data.pop("change_reason_type", None),
        "advice_item_id": data.pop("change_advice_item_id", None),
    }


MANUAL_CASH_FLOW_TYPES = {"deposit", "withdraw", "adjustment", "dividend", "interest"}
# 调仓同步现金写的流水，只由系统生成；金额带符号，买入为负、卖出为正。
TRADE_CASH_FLOW_TYPE = "trade"


def sync_change_cash(db: Session, change: PortfolioPositionChange | None) -> PortfolioCashFlow | None:
    """按 变动股数 × 调仓价格 增减现金，并留一条 trade 流水。

    调仓和现金不强绑定：公司行为（送转、配股）不动现金，价格为空时无从计算也不动；
    手续费、税费等误差仍靠现金校准修正。trade 不算外部资金，日盈亏和复盘收益不受影响。"""
    if change is None or change.price is None or change.reason_type == "corporate_action":
        return None
    amount = -float(change.quantity_delta) * float(change.price)
    if amount == 0:
        return None
    stock = db.get(Stock, change.stock_id)
    stock_label = stock.stock_name if stock is not None else str(change.stock_id)
    delta = float(change.quantity_delta)
    if change.quantity_after == 0:
        action_label = "清仓"
    else:
        action_label = f"{'+' if delta > 0 else '−'}{_format_quantity(abs(delta))} 股"
    balance = _cash_balance_model(db, change.portfolio_id)
    item = PortfolioCashFlow(
        portfolio_id=change.portfolio_id,
        flow_type=TRADE_CASH_FLOW_TYPE,
        amount=amount,
        currency=balance.currency or "CNY",
        flow_date=change.change_date,
        note=f"调仓 {stock_label} {action_label}",
    )
    db.add(item)
    balance.amount = float(balance.amount or 0) + amount
    return item


def _format_quantity(value: float) -> str:
    return str(int(value)) if float(value).is_integer() else f"{value:g}"


def record_trade(db: Session, portfolio_id: int, payload: PortfolioTradeCreate) -> dict:
    """按增量记一笔调仓。

    整条覆盖的持仓接口要求调用方回传全部字段，手机端缓存的股数一旦过期，算出的调整后股数就错；
    这里在同一事务里读最新持仓、只改股数，持仓上的其他字段一律不动。
    client_request_id 是幂等键：网络中断后客户端拿同一个值重试，只返回第一次的结果，不重复记账。"""
    request_id = str(payload.client_request_id or "").strip() or None
    if request_id is not None:
        recorded = _change_by_request_id(db, request_id)
        if recorded is not None:
            return _recorded_trade_result(db, portfolio_id, recorded)
    if db.get(Portfolio, portfolio_id) is None:
        raise ValueError("portfolio not found")
    if db.get(Stock, payload.stock_id) is None:
        raise ValueError("stock not found")
    reason_type = str(payload.reason_type or "").strip() or None
    if reason_type is not None and reason_type not in REASON_TYPES:
        raise ValueError(f"invalid reason_type: {reason_type}")
    trade_date = payload.trade_date or _today_shanghai()
    if trade_date > _today_shanghai():
        raise ValueError("trade_date cannot be in the future")
    if payload.side != "close" and (payload.quantity is None or payload.quantity <= 0):
        raise ValueError("quantity must be positive")
    if payload.advice_item_id is not None:
        expected_action = "add" if payload.side == "buy" else "reduce"
        if adjust_advice.advice_item_action(db, payload.advice_item_id) != expected_action:
            raise ValueError("advice direction does not match trade side")
        adjust_advice.validate_advice_link(db, payload.advice_item_id, payload.stock_id)

    # 清仓只把股数归零、标为 closed，不删行：分组、目标仓位、备注留着，再买入时原样恢复
    position = db.scalar(
        select(PortfolioPosition).where(
            PortfolioPosition.portfolio_id == portfolio_id,
            PortfolioPosition.stock_id == payload.stock_id,
        )
    )
    quantity_before = float(position.quantity or 0) if position is not None else 0.0
    if payload.side == "buy":
        quantity_after = quantity_before + float(payload.quantity)
    elif position is None or quantity_before <= 0:
        raise ValueError("position not found")
    elif payload.side == "sell":
        if float(payload.quantity) > quantity_before:
            raise ValueError("sell quantity exceeds position")
        quantity_after = quantity_before - float(payload.quantity)
    else:
        quantity_after = 0.0

    fallback_price = position.current_price if position is not None else None
    if position is None:
        position = PortfolioPosition(portfolio_id=portfolio_id, stock_id=payload.stock_id, quantity=quantity_after, status="active")
        db.add(position)
    else:
        position.quantity = quantity_after
        position.status = "active" if quantity_after > 0 else CLOSED_POSITION_STATUS
        if position.current_price is not None:
            position.market_value = quantity_after * position.current_price
        elif quantity_after == 0:
            position.market_value = 0.0

    change = record_position_change(
        db,
        portfolio_id,
        payload.stock_id,
        quantity_before=quantity_before,
        quantity_after=quantity_after,
        note=payload.note,
        change_date=trade_date,
        price=payload.price,
        reason_type=reason_type,
        advice_item_id=payload.advice_item_id,
        fallback_price=fallback_price,
    )
    if change is not None:
        change.client_request_id = request_id
    cash_flow = sync_change_cash(db, change) if payload.sync_cash else None
    try:
        db.commit()
    except IntegrityError:
        # 并发的同一次重试或同一条建议被抢先关联，以唯一索引为准
        db.rollback()
        recorded = _change_by_request_id(db, request_id) if request_id is not None else None
        if recorded is not None:
            return _recorded_trade_result(db, portfolio_id, recorded)
        if payload.advice_item_id is not None:
            raise ValueError("advice item already linked") from None
        raise
    if cash_flow is not None:
        try:
            upsert_value_snapshot(db, portfolio_id, source="manual")
        except Exception:
            # 调仓已经提交，快照失败不能让接口报错，否则客户端会当作没记上而重试；定时任务会补快照
            db.rollback()
            logger.exception("调仓后更新组合 %s 市值快照失败", portfolio_id)
    stock = db.get(Stock, payload.stock_id)
    return {
        "change": _position_change_dict(
            change,
            stock,
            db.get(Portfolio, portfolio_id),
            adjust_advice.advice_brief_by_item(db, {change.advice_item_id} if change.advice_item_id else set()),
        )
        if change is not None
        else None,
        "position_quantity_before": quantity_before,
        "position_quantity_after": quantity_after,
        # ORM 对象交给 FastAPI 序列化会在 commit 之后抛 500，前端误以为失败而重复记账
        "cash_flow": PortfolioCashFlowRead.model_validate(cash_flow).model_dump() if cash_flow is not None else None,
        "cash_synced": cash_flow is not None,
        "duplicate": False,
    }


def update_position_change(db: Session, portfolio_id: int, change_id: int, payload: PortfolioPositionChangeUpdate) -> dict | None:
    """修正一笔调仓的日期、价格、理由来源、关联建议和理由，供复盘补标来源、补关联建议。

    股数和标的不能改：它们串着前后调仓的调整前后股数和当前持仓，记错了应再记一笔调仓纠正；
    已同步的现金流水不跟着改，价格或日期改动带来的现金差额靠现金校准。"""
    change = db.get(PortfolioPositionChange, change_id)
    if change is None or change.portfolio_id != portfolio_id:
        return None
    reason_type = str(payload.reason_type or "").strip() or None
    if reason_type is not None and reason_type not in REASON_TYPES:
        raise ValueError(f"invalid reason_type: {reason_type}")
    if payload.change_date > _today_shanghai():
        raise ValueError("change_date cannot be in the future")
    if payload.price is not None and payload.price <= 0:
        raise ValueError("price must be positive")
    advice_item_id = payload.advice_item_id
    if advice_item_id is not None:
        expected_action = "add" if change.quantity_delta > 0 else "reduce"
        if adjust_advice.advice_item_action(db, advice_item_id) != expected_action:
            raise ValueError("advice direction does not match trade side")
        if advice_item_id != change.advice_item_id:
            adjust_advice.validate_advice_link(db, advice_item_id, change.stock_id, portfolio_id)
        reason_type = "ai_advice"

    if payload.price is not None:
        change.price, change.price_source = payload.price, "manual"
    elif reason_type == "corporate_action":
        change.price, change.price_source = None, None
    elif not (change.price_source == "estimated" and change.change_date == payload.change_date):
        # 估算价只在日期变了或原来是手填价时重估，否则保留记录时的估值
        position = db.scalar(
            select(PortfolioPosition).where(
                PortfolioPosition.portfolio_id == portfolio_id,
                PortfolioPosition.stock_id == change.stock_id,
            )
        )
        price = _estimate_change_price(db, change.stock_id, payload.change_date, position.current_price if position else None)
        change.price, change.price_source = price, "estimated" if price is not None else None

    affected_items = {item_id for item_id in (change.advice_item_id, advice_item_id) if item_id is not None}
    change.change_date = payload.change_date
    change.reason_type = reason_type
    change.advice_item_id = advice_item_id
    change.note = str(payload.note or "").strip() or None
    db.flush()
    for item_id in affected_items:
        adjust_advice.refresh_item_execution(db, item_id)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise ValueError("advice item already linked") from None
    return _position_change_dict(
        change,
        db.get(Stock, change.stock_id),
        db.get(Portfolio, portfolio_id),
        adjust_advice.advice_brief_by_item(db, {advice_item_id} if advice_item_id else set()),
    )


def _change_by_request_id(db: Session, request_id: str) -> PortfolioPositionChange | None:
    return db.scalar(select(PortfolioPositionChange).where(PortfolioPositionChange.client_request_id == request_id))


def _recorded_trade_result(db: Session, portfolio_id: int, change: PortfolioPositionChange) -> dict:
    """同一个幂等键再次提交：不再改持仓和现金，原样返回第一次记下的调仓。"""
    if change.portfolio_id != portfolio_id:
        raise ValueError("client_request_id already used by another portfolio")
    return {
        "change": _position_change_dict(
            change,
            db.get(Stock, change.stock_id),
            db.get(Portfolio, change.portfolio_id),
            adjust_advice.advice_brief_by_item(db, {change.advice_item_id} if change.advice_item_id else set()),
        ),
        "position_quantity_before": change.quantity_before,
        "position_quantity_after": change.quantity_after,
        "cash_flow": None,
        "cash_synced": None,
        "duplicate": True,
    }


def list_position_changes(
    db: Session,
    portfolio_id: int | None = None,
    limit: int = 200,
    *,
    start_date: date | None = None,
    end_date: date | None = None,
    stock_id: int | None = None,
    researcher_code: str | None = None,
) -> list[dict]:
    """调仓记录查询。portfolio_id 留空表示跨组合，供复盘按时间段回看。"""
    stmt = (
        select(PortfolioPositionChange, Stock, Portfolio)
        .join(Stock, Stock.id == PortfolioPositionChange.stock_id)
        .join(Portfolio, Portfolio.id == PortfolioPositionChange.portfolio_id)
        .order_by(PortfolioPositionChange.change_date.desc(), PortfolioPositionChange.id.desc())
    )
    if portfolio_id is not None:
        stmt = stmt.where(PortfolioPositionChange.portfolio_id == portfolio_id)
    if stock_id is not None:
        stmt = stmt.where(PortfolioPositionChange.stock_id == stock_id)
    if start_date is not None:
        stmt = stmt.where(PortfolioPositionChange.change_date >= start_date)
    if end_date is not None:
        stmt = stmt.where(PortfolioPositionChange.change_date <= end_date)
    stmt = adjust_advice.changes_by_researcher(stmt, researcher_code)
    rows = db.execute(stmt.limit(max(1, int(limit)))).all()
    advice_by_item = adjust_advice.advice_brief_by_item(db, {change.advice_item_id for change, _, _ in rows if change.advice_item_id})
    return [_position_change_dict(change, stock, portfolio, advice_by_item) for change, stock, portfolio in rows]


def _position_change_dict(
    change: PortfolioPositionChange,
    stock: Stock,
    portfolio: Portfolio,
    advice_by_item: dict[int, dict] | None = None,
) -> dict:
    advice = (advice_by_item or {}).get(change.advice_item_id, {})
    return {
        "id": change.id,
        "portfolio_id": change.portfolio_id,
        "portfolio_name": portfolio.name,
        "stock_id": change.stock_id,
        "stock_code": stock.stock_code,
        "stock_name": stock.stock_name,
        "quantity_before": change.quantity_before,
        "quantity_after": change.quantity_after,
        "quantity_delta": change.quantity_delta,
        "change_date": change.change_date,
        "price": change.price,
        "price_source": change.price_source,
        "reason_type": change.reason_type,
        "advice_item_id": change.advice_item_id,
        "advice_target_trade_date": advice.get("target_trade_date"),
        "advice_action": advice.get("action"),
        "researcher_code": advice.get("researcher_code"),
        "researcher_name": advice.get("researcher_name"),
        "note": change.note,
        "created_at": change.created_at,
    }


def create_position(db: Session, portfolio_id: int, payload: PortfolioPositionCreate) -> PortfolioPosition:
    return create_or_update_position(db, portfolio_id, payload)


def create_or_update_position(db: Session, portfolio_id: int, payload: PortfolioPositionCreate) -> PortfolioPosition:
    if db.get(Portfolio, portfolio_id) is None:
        raise ValueError("portfolio not found")
    if db.get(Stock, payload.stock_id) is None:
        raise ValueError("stock not found")
    data = payload.model_dump()
    change = _pop_change_fields(data)
    if data.get("market_value") is None and data.get("current_price") is not None:
        data["market_value"] = data["quantity"] * data["current_price"]
    item = db.scalar(
        select(PortfolioPosition).where(
            PortfolioPosition.portfolio_id == portfolio_id,
            PortfolioPosition.stock_id == payload.stock_id,
        )
    )
    if item is None:
        quantity_before = 0.0
        fallback_price = None
        item = PortfolioPosition(portfolio_id=portfolio_id, **data)
        db.add(item)
    else:
        quantity_before = float(item.quantity or 0)
        fallback_price = item.current_price
        for key, value in data.items():
            setattr(item, key, value)
    record_position_change(
        db,
        portfolio_id,
        payload.stock_id,
        quantity_before=quantity_before,
        quantity_after=payload.quantity,
        fallback_price=fallback_price,
        **change,
    )
    db.commit()
    db.refresh(item)
    return item


def list_positions(db: Session, portfolio_id: int) -> list[PortfolioPosition]:
    return list(
        db.scalars(
            select(PortfolioPosition)
            .where(PortfolioPosition.portfolio_id == portfolio_id, PortfolioPosition.status != CLOSED_POSITION_STATUS)
            .order_by(PortfolioPosition.id.asc())
        )
    )


def update_position(db: Session, portfolio_id: int, position_id: int, payload: PortfolioPositionCreate) -> PortfolioPosition | None:
    item = db.get(PortfolioPosition, position_id)
    if item is None or item.portfolio_id != portfolio_id:
        return None
    if db.get(Stock, payload.stock_id) is None:
        raise ValueError("stock not found")
    data = payload.model_dump()
    change = _pop_change_fields(data)
    if data.get("market_value") is None and data.get("current_price") is not None:
        data["market_value"] = data["quantity"] * data["current_price"]
    stock_id_before = item.stock_id
    quantity_before = float(item.quantity or 0)
    fallback_price = item.current_price
    for key, value in data.items():
        setattr(item, key, value)
    if stock_id_before != payload.stock_id:
        # 换标的等价于旧标的清零、新标的建仓，分成两条留痕；关联建议和价格只属于新标的
        record_position_change(
            db,
            portfolio_id,
            stock_id_before,
            quantity_before=quantity_before,
            quantity_after=0,
            note=change["note"],
            change_date=change["change_date"],
            reason_type=change["reason_type"] if change["reason_type"] != "ai_advice" else None,
            fallback_price=fallback_price,
        )
        record_position_change(
            db,
            portfolio_id,
            payload.stock_id,
            quantity_before=0,
            quantity_after=payload.quantity,
            **change,
        )
    else:
        record_position_change(
            db,
            portfolio_id,
            payload.stock_id,
            quantity_before=quantity_before,
            quantity_after=payload.quantity,
            fallback_price=fallback_price,
            **change,
        )
    db.commit()
    db.refresh(item)
    return item


def delete_position(db: Session, portfolio_id: int, position_id: int) -> bool:
    item = db.get(PortfolioPosition, position_id)
    if item is None or item.portfolio_id != portfolio_id:
        return False
    record_position_change(
        db,
        portfolio_id,
        item.stock_id,
        quantity_before=item.quantity,
        quantity_after=0,
        note="删除持仓",
        fallback_price=item.current_price,
    )
    db.delete(item)
    db.commit()
    return True


def get_dashboard(db: Session, portfolio_id: int, performance_date: date | None = None) -> dict | None:
    portfolio = db.get(Portfolio, portfolio_id)
    if portfolio is None:
        return None
    rows = _position_rows(db, portfolio_id)
    positions = [_position_dict(position, stock) for position, stock in rows]
    position_summary = _summary(positions)
    cash_amount = float(get_cash_balance(db, portfolio_id)["amount"] or 0)
    performance = _portfolio_daily_performance(
        db,
        portfolio,
        float(position_summary["market_value"] or 0) + cash_amount,
        performance_date,
    )
    return {
        "portfolio": _portfolio_dict(portfolio),
        "summary": {
            **position_summary,
            "cash_amount": cash_amount,
            "day_pnl": performance["day_pnl"],
            "day_pct": performance["day_pct"],
        },
        "positions": positions,
        "warnings": [],
    }


def get_all_dashboard(db: Session) -> dict:
    """所有组合的实盘持仓：持仓逐行列出不合并，当日盈亏沿用组合总览的口径。"""
    positions = [
        _position_dict(position, stock)
        for portfolio in list_portfolios(db)
        for position, stock in _position_rows(db, portfolio.id)
    ]
    overview = get_overview(db)["summary"]
    return {
        "portfolio": None,
        "summary": {
            **_summary(positions),
            "cash_amount": overview["cash_amount"],
            "day_pnl": overview["day_pnl"],
            "day_pct": overview["day_pct"],
        },
        "positions": positions,
        "warnings": [],
    }


def get_cash_balance(db: Session, portfolio_id: int) -> dict:
    portfolio = db.get(Portfolio, portfolio_id)
    if portfolio is None:
        raise ValueError("portfolio not found")
    item = db.scalar(select(PortfolioCashBalance).where(PortfolioCashBalance.portfolio_id == portfolio_id))
    if item is None:
        return {
            "id": None,
            "portfolio_id": portfolio_id,
            "amount": 0.0,
            "currency": portfolio.base_currency or "CNY",
            "note": None,
            "created_at": None,
            "updated_at": None,
        }
    return _cash_balance_dict(item)


def update_cash_balance(db: Session, portfolio_id: int, payload: PortfolioCashUpdate) -> dict:
    if db.get(Portfolio, portfolio_id) is None:
        raise ValueError("portfolio not found")
    item = db.scalar(select(PortfolioCashBalance).where(PortfolioCashBalance.portfolio_id == portfolio_id))
    if item is None:
        item = PortfolioCashBalance(portfolio_id=portfolio_id)
        db.add(item)
    item.amount = float(payload.amount or 0)
    item.currency = payload.currency or "CNY"
    item.note = payload.note
    db.commit()
    db.refresh(item)
    upsert_value_snapshot(db, portfolio_id, source="manual")
    return _cash_balance_dict(item)


def create_cash_flow(db: Session, portfolio_id: int, payload: PortfolioCashFlowCreate) -> PortfolioCashFlow:
    if db.get(Portfolio, portfolio_id) is None:
        raise ValueError("portfolio not found")
    flow_type = str(payload.flow_type or "").strip()
    if flow_type not in MANUAL_CASH_FLOW_TYPES:
        raise ValueError("unsupported cash flow type")
    amount = float(payload.amount or 0)
    flow_date = payload.flow_date or _today_shanghai()
    item = PortfolioCashFlow(
        portfolio_id=portfolio_id,
        flow_type=flow_type,
        amount=amount,
        currency=payload.currency or "CNY",
        flow_date=flow_date,
        note=payload.note,
    )
    db.add(item)
    balance = _cash_balance_model(db, portfolio_id, payload.currency or "CNY")
    if flow_type == "withdraw":
        balance.amount = float(balance.amount or 0) - amount
    elif flow_type == "adjustment":
        balance.amount = amount
    else:
        balance.amount = float(balance.amount or 0) + amount
    balance.currency = payload.currency or balance.currency or "CNY"
    db.commit()
    db.refresh(item)
    upsert_value_snapshot(db, portfolio_id, source="manual")
    return item


def list_cash_flows(db: Session, portfolio_id: int | None) -> list[PortfolioCashFlow]:
    """portfolio_id 为空返回所有组合的流水。"""
    stmt = select(PortfolioCashFlow).order_by(PortfolioCashFlow.flow_date.desc(), PortfolioCashFlow.id.desc())
    if portfolio_id is not None:
        stmt = stmt.where(PortfolioCashFlow.portfolio_id == portfolio_id)
    return list(db.scalars(stmt))


def get_overview(db: Session, portfolio_id: int | None = None) -> dict:
    portfolios = [db.get(Portfolio, portfolio_id)] if portfolio_id else list_portfolios(db)
    portfolios = [portfolio for portfolio in portfolios if portfolio is not None]
    selected_id = portfolio_id if portfolio_id is not None else None
    portfolio_options = [_portfolio_dict(item) for item in list_portfolios(db)]
    allocation: dict[int, dict] = {}
    total_position_value = 0.0
    total_day_pnl = 0.0
    total_adjusted_base = 0.0
    day_pnl_available = True
    day_pct_available = True
    total_position_count = 0
    total_cash = 0.0
    for portfolio in portfolios:
        rows = _position_rows(db, portfolio.id)
        positions = [_position_dict(position, stock) for position, stock in rows]
        for position in positions:
            value = float(position["market_value"] or 0)
            stock_id = int(position["stock_id"])
            item = allocation.setdefault(
                stock_id,
                {
                    "type": "stock",
                    "stock_id": stock_id,
                    "stock_code": position.get("stock_code"),
                    "label": position.get("stock_name") or position.get("stock_code") or position.get("symbol") or str(stock_id),
                    "quantity": 0.0,
                    "market_value": 0.0,
                    "previous_market_value": 0.0,
                    "day_pnl": 0.0,
                    "current_price": None,
                    "quote_time": None,
                },
            )
            item["quantity"] += float(position["quantity"] or 0)
            item["market_value"] += value
            item["previous_market_value"] += float(position["previous_market_value"] or 0)
            item["day_pnl"] += float(position["day_pnl"] or 0)
            candidate_price = position.get("current_price")
            candidate_quote_time = position.get("quote_time")
            if candidate_price is not None and (
                item["current_price"] is None
                or (
                    candidate_quote_time is not None
                    and (item["quote_time"] is None or candidate_quote_time > item["quote_time"])
                )
            ):
                item["current_price"] = float(candidate_price)
                item["quote_time"] = candidate_quote_time
        summary = _summary(positions)
        position_value = float(summary["market_value"] or 0)
        cash_amount = float(get_cash_balance(db, portfolio.id)["amount"] or 0)
        performance = _portfolio_daily_performance(db, portfolio, position_value + cash_amount)
        total_position_value += position_value
        if performance["day_pnl"] is None:
            day_pnl_available = False
            day_pct_available = False
        else:
            total_day_pnl += float(performance["day_pnl"])
        if performance["status"] == "available" and performance["adjusted_base"] is not None:
            total_adjusted_base += float(performance["adjusted_base"])
        elif performance["status"] not in {"inception", "empty"}:
            day_pct_available = False
        total_position_count += int(summary["position_count"] or 0)
        total_cash += cash_amount
    total_value = total_position_value + total_cash
    summary_day_pnl = (
        0.0
        if not portfolios
        else total_day_pnl if day_pnl_available else None
    )
    summary_day_pct = (
        total_day_pnl / total_adjusted_base * 100
        if portfolios and day_pnl_available and day_pct_available and total_adjusted_base > 0
        else None
    )
    tracks_by_stock = stock_analysis_service.active_track_summaries_by_stock(db, list(allocation.keys()))
    allocation_rows = _allocation_rows(allocation, total_position_value, tracks_by_stock=tracks_by_stock)
    return {
        "scope": "single" if portfolio_id else "all",
        "portfolio_id": selected_id,
        "portfolio_options": portfolio_options,
        "summary": {
            "portfolio_count": len(portfolios),
            "position_count": total_position_count,
            "position_market_value": total_position_value,
            "cash_amount": total_cash,
            "total_value": total_value,
            "day_pnl": summary_day_pnl,
            "day_pct": summary_day_pct,
            "month_pnl": _month_pnl(db, [item.id for item in portfolios], total_value),
            "year_pnl": _year_pnl(db, [item.id for item in portfolios], total_value),
        },
        "allocation_rows": allocation_rows,
        "pie_items": [row for row in allocation_rows if row["type"] != "total" and row["market_value"] > 0],
    }


def upsert_value_snapshot(
    db: Session,
    portfolio_id: int,
    snapshot_date: date | None = None,
    source: str = "scheduled",
) -> PortfolioValueSnapshot:
    snapshot_date = snapshot_date or _today_shanghai()
    dashboard = get_dashboard(db, portfolio_id, snapshot_date)
    if dashboard is None:
        raise ValueError("portfolio not found")
    summary = dashboard["summary"]
    cash_amount = float(get_cash_balance(db, portfolio_id)["amount"] or 0)
    position_market_value = float(summary["market_value"] or 0)
    item = db.scalar(
        select(PortfolioValueSnapshot).where(
            PortfolioValueSnapshot.portfolio_id == portfolio_id,
            PortfolioValueSnapshot.snapshot_date == snapshot_date,
        )
    )
    if item is None:
        item = PortfolioValueSnapshot(portfolio_id=portfolio_id, snapshot_date=snapshot_date)
        db.add(item)
    item.position_market_value = position_market_value
    item.cash_amount = cash_amount
    item.total_value = position_market_value + cash_amount
    item.day_pnl = summary["day_pnl"]
    item.day_pct = summary["day_pct"]
    item.position_count = summary["position_count"]
    item.source = source
    item.updated_at = utc_now()
    db.commit()
    db.refresh(item)
    return item


def capture_daily_value_snapshots(
    db: Session,
    snapshot_date: date | None = None,
    source: str = "scheduled",
    refresh_quotes: bool = True,
) -> dict:
    snapshot_date = snapshot_date or _today_shanghai()
    processed_count = 0
    updated_count = 0
    warnings: list[dict] = []
    for portfolio in list_portfolios(db):
        if refresh_quotes and _portfolio_has_positions(db, portfolio.id):
            try:
                refresh_result = refresh_position_quotes(db, portfolio.id)
                warnings.extend(refresh_result.get("warnings") or [])
            except RuntimeError as exc:
                warnings.append({"portfolio_id": portfolio.id, "message": str(exc)})
        before = db.scalar(
            select(PortfolioValueSnapshot).where(
                PortfolioValueSnapshot.portfolio_id == portfolio.id,
                PortfolioValueSnapshot.snapshot_date == snapshot_date,
            )
        )
        upsert_value_snapshot(db, portfolio.id, snapshot_date=snapshot_date, source=source)
        processed_count += 1
        updated_count += 1 if before is not None else 0
    return {
        "processed_count": processed_count,
        "updated_count": updated_count,
        "warnings": warnings,
        "snapshot_date": snapshot_date.isoformat(),
    }


def list_value_snapshots(db: Session, portfolio_id: int | None = None, days: int = 180) -> list[dict]:
    limit = max(int(days or 180), 1)
    stmt = select(PortfolioValueSnapshot).order_by(PortfolioValueSnapshot.snapshot_date.desc(), PortfolioValueSnapshot.id.desc())
    if portfolio_id:
        stmt = stmt.where(PortfolioValueSnapshot.portfolio_id == portfolio_id)
    rows = list(db.scalars(stmt.limit(limit * max(1, len(list_portfolios(db)) or 1))))
    if portfolio_id:
        return [_snapshot_dict(item) for item in reversed(rows[:limit])]
    by_date: dict[date, dict] = {}
    for item in rows:
        bucket = by_date.setdefault(
            item.snapshot_date,
            {
                "portfolio_id": None,
                "snapshot_date": item.snapshot_date,
                "total_value": 0.0,
                "position_market_value": 0.0,
                "cash_amount": 0.0,
                "day_pnl": 0.0,
                "day_pct": None,
                "position_count": 0,
                "source": "aggregate",
            },
        )
        bucket["total_value"] += float(item.total_value or 0)
        bucket["position_market_value"] += float(item.position_market_value or 0)
        bucket["cash_amount"] += float(item.cash_amount or 0)
        bucket["day_pnl"] += float(item.day_pnl or 0)
        bucket["position_count"] += int(item.position_count or 0)
    return list(reversed([by_date[key] for key in sorted(by_date.keys(), reverse=True)[:limit]]))


def get_review_performance(
    db: Session,
    portfolio_id: int | None = None,
    period: str = "year",
    benchmark_code: str = "000300.SH",
    refresh_benchmark: bool = True,
) -> dict:
    normalized_period = period if period in {"month", "year", "all"} else "year"
    today = _today_shanghai()
    portfolio_ids = [portfolio_id] if portfolio_id else [item.id for item in list_portfolios(db)]
    portfolio_ids = [item for item in portfolio_ids if db.get(Portfolio, item) is not None]
    range_start = _review_range_start(db, portfolio_ids, normalized_period, today)
    if range_start is None:
        return _empty_review_performance(db, portfolio_id, normalized_period, benchmark_code, today)

    snapshots = _review_snapshot_points(db, portfolio_ids, range_start, today)
    if not snapshots:
        return _empty_review_performance(db, portfolio_id, normalized_period, benchmark_code, today)

    benchmark_rows = stock_analysis_service.list_market_index_daily_bars(
        db,
        benchmark_code,
        start_date=snapshots[0]["date"],
        end_date=today,
        refresh=refresh_benchmark,
    )
    benchmark_by_date = {item.trade_date: item for item in benchmark_rows}
    curve_points = _review_curve_points(db, portfolio_ids, snapshots, benchmark_by_date)
    if not curve_points:
        return _empty_review_performance(db, portfolio_id, normalized_period, benchmark_code, today)
    calendar = _review_calendar(curve_points, normalized_period)
    last_point = curve_points[-1]
    return {
        "scope": "single" if portfolio_id else "all",
        "portfolio_id": portfolio_id,
        "period": normalized_period,
        "start_date": curve_points[0]["date"],
        "end_date": last_point["date"],
        "portfolio_options": [_portfolio_dict(item) for item in list_portfolios(db)],
        "benchmark": {
            "code": benchmark_code,
            "name": stock_analysis_service._market_index_name(benchmark_code),
        },
        "summary": {
            "portfolio_return_pct": last_point.get("portfolio_return_pct"),
            "benchmark_return_pct": last_point.get("benchmark_return_pct"),
            "excess_return_pct": last_point.get("excess_return_pct"),
            "max_drawdown_pct": _max_drawdown_pct(curve_points),
            "effective_days": len(curve_points),
        },
        "curve_points": curve_points,
        "calendar": calendar,
    }


def _empty_review_performance(db: Session, portfolio_id: int | None, period: str, benchmark_code: str, today: date) -> dict:
    return {
        "scope": "single" if portfolio_id else "all",
        "portfolio_id": portfolio_id,
        "period": period,
        "start_date": today.isoformat(),
        "end_date": today.isoformat(),
        "portfolio_options": [_portfolio_dict(item) for item in list_portfolios(db)],
        "benchmark": {"code": benchmark_code, "name": stock_analysis_service._market_index_name(benchmark_code)},
        "summary": {
            "portfolio_return_pct": None,
            "benchmark_return_pct": None,
            "excess_return_pct": None,
            "max_drawdown_pct": None,
            "effective_days": 0,
        },
        "curve_points": [],
        "calendar": {"granularity": _calendar_granularity(period), "items": []},
    }


def _review_range_start(db: Session, portfolio_ids: list[int], period: str, today: date) -> date | None:
    if period == "month":
        return date(today.year, today.month, 1)
    if period == "year":
        return date(today.year, 1, 1)
    if not portfolio_ids:
        return None
    first_snapshot = db.scalar(
        select(func.min(PortfolioValueSnapshot.snapshot_date)).where(PortfolioValueSnapshot.portfolio_id.in_(portfolio_ids))
    )
    return first_snapshot


def _review_snapshot_points(db: Session, portfolio_ids: list[int], start_date: date, end_date: date) -> list[dict]:
    if not portfolio_ids:
        return []
    rows = list(
        db.scalars(
            select(PortfolioValueSnapshot)
            .where(
                PortfolioValueSnapshot.portfolio_id.in_(portfolio_ids),
                PortfolioValueSnapshot.snapshot_date >= start_date,
                PortfolioValueSnapshot.snapshot_date <= end_date,
            )
            .order_by(PortfolioValueSnapshot.snapshot_date.asc(), PortfolioValueSnapshot.portfolio_id.asc(), PortfolioValueSnapshot.id.asc())
        )
    )
    by_date: dict[date, dict] = {}
    for item in rows:
        bucket = by_date.setdefault(
            item.snapshot_date,
            {
                "date": item.snapshot_date,
                "total_value": 0.0,
                "position_market_value": 0.0,
                "cash_amount": 0.0,
                "position_count": 0,
            },
        )
        bucket["total_value"] += float(item.total_value or 0)
        bucket["position_market_value"] += float(item.position_market_value or 0)
        bucket["cash_amount"] += float(item.cash_amount or 0)
        bucket["position_count"] += int(item.position_count or 0)
    return [by_date[key] for key in sorted(by_date)]


def _review_curve_points(db: Session, portfolio_ids: list[int], snapshots: list[dict], benchmark_by_date: dict[date, object]) -> list[dict]:
    snapshots = [item for item in snapshots if _benchmark_close_for_date(benchmark_by_date, item["date"]) is not None]
    if not snapshots:
        return []
    base_value = float(snapshots[0]["total_value"] or 0)
    if base_value <= 0:
        return []
    base_date = snapshots[0]["date"]
    flow_by_date = _review_external_flows_by_date(db, portfolio_ids, base_date, snapshots[-1]["date"])
    benchmark_base = _benchmark_close_for_date(benchmark_by_date, base_date)
    cumulative_external_flow = 0.0
    previous_value = base_value
    points: list[dict] = []
    for index, item in enumerate(snapshots):
        item_date = item["date"]
        day_external_flow = flow_by_date.get(item_date, 0.0) if item_date > base_date else 0.0
        cumulative_external_flow += day_external_flow
        total_value = float(item["total_value"] or 0)
        portfolio_return = (total_value - base_value - cumulative_external_flow) / base_value * 100
        daily_return = 0.0 if index == 0 or previous_value <= 0 else (total_value - previous_value - day_external_flow) / previous_value * 100
        benchmark_close = _benchmark_close_for_date(benchmark_by_date, item_date)
        benchmark_return = (
            (benchmark_close - benchmark_base) / benchmark_base * 100
            if benchmark_close is not None and benchmark_base
            else None
        )
        excess_return = portfolio_return - benchmark_return if benchmark_return is not None else None
        points.append(
            {
                "date": item_date.isoformat(),
                "total_value": total_value,
                "portfolio_return_pct": portfolio_return,
                "benchmark_return_pct": benchmark_return,
                "excess_return_pct": excess_return,
                "daily_return_pct": daily_return,
                "external_flow": day_external_flow,
                "benchmark_close": benchmark_close,
            }
        )
        previous_value = total_value
    return points


def _review_external_flows_by_date(db: Session, portfolio_ids: list[int], start_date: date, end_date: date) -> dict[date, float]:
    rows = list(
        db.scalars(
            select(PortfolioCashFlow)
            .where(
                PortfolioCashFlow.portfolio_id.in_(portfolio_ids),
                PortfolioCashFlow.flow_date > start_date,
                PortfolioCashFlow.flow_date <= end_date,
            )
            .order_by(PortfolioCashFlow.flow_date.asc(), PortfolioCashFlow.id.asc())
        )
    )
    result: dict[date, float] = {}
    for item in rows:
        amount = _external_flow_amount(item)
        result[item.flow_date] = result.get(item.flow_date, 0.0) + amount
    return result


def _external_flow_amount(item: PortfolioCashFlow) -> float:
    """外部资金流动只认入金和出金。

    现金校准 adjustment 是内部再分配，不是外部资金：配合调仓时现金和持仓市值此消彼长，
    总市值本就守恒；配合除权分红时多出来的现金本身就是真实收益，扣掉会把收益抹平。
    dividend 和 interest 同理，都留在收益里。口径与看板 _portfolio_daily_performance 一致。
    """
    amount = float(item.amount or 0)
    if item.flow_type == "withdraw":
        return -amount
    if item.flow_type == "deposit":
        return amount
    return 0.0


def _benchmark_close_for_date(benchmark_by_date: dict[date, object], target_date: date) -> float | None:
    row = benchmark_by_date.get(target_date)
    return float(row.close) if row is not None and getattr(row, "close", None) is not None else None


def _review_calendar(curve_points: list[dict], period: str) -> dict:
    granularity = _calendar_granularity(period)
    if granularity == "day":
        return {
            "granularity": granularity,
            "items": [
                {
                    "key": point["date"],
                    "label": point["date"][5:],
                    "return_pct": point["daily_return_pct"],
                    "value": point["daily_return_pct"],
                }
                for point in curve_points
            ],
        }

    buckets: dict[str, dict] = {}
    order: list[str] = []
    previous_point: dict | None = None
    for point in curve_points:
        key = point["date"][:7] if granularity == "month" else point["date"][:4]
        if key not in buckets:
            buckets[key] = {"start": previous_point, "end": point}
            order.append(key)
        buckets[key]["end"] = point
        previous_point = point
    items = []
    for key in order:
        bucket = buckets[key]
        start = bucket["start"]
        end = bucket["end"]
        base_pct = 0.0 if start is None else float(start["portfolio_return_pct"] or 0)
        return_pct = round(float(end["portfolio_return_pct"] or 0) - base_pct, 4)
        items.append({"key": key, "label": key, "return_pct": return_pct, "value": return_pct})
    return {"granularity": granularity, "items": items}


def _calendar_granularity(period: str) -> str:
    if period == "month":
        return "day"
    if period == "year":
        return "month"
    return "year"


def _max_drawdown_pct(curve_points: list[dict]) -> float | None:
    if not curve_points:
        return None
    peak = 0.0
    max_drawdown = 0.0
    for point in curve_points:
        value = float(point["portfolio_return_pct"] or 0)
        peak = max(peak, value)
        max_drawdown = min(max_drawdown, value - peak)
    return max_drawdown


def refresh_position_quotes(db: Session, portfolio_id: int) -> dict:
    if db.get(Portfolio, portfolio_id) is None:
        raise ValueError("portfolio not found")
    rows = _position_rows(db, portfolio_id)
    if not rows:
        return {"updated_count": 0, "warnings": [], "dashboard": get_dashboard(db, portfolio_id)}

    result = _refresh_position_rows(rows)
    if result["updated_count"] == 0 and rows:
        raise RuntimeError("no realtime quotes matched portfolio positions")
    db.commit()
    warnings = [
        {"stock_code": item["stock_code"], "message": item["message"]}
        for item in result["warnings"]
    ]
    return {"updated_count": result["updated_count"], "warnings": warnings, "dashboard": get_dashboard(db, portfolio_id)}


def refresh_portfolio_realtime_quotes(db: Session, portfolio_ids: list[int] | None = None) -> dict:
    portfolios = [db.get(Portfolio, portfolio_id) for portfolio_id in portfolio_ids] if portfolio_ids else list_portfolios(db)
    portfolios = [portfolio for portfolio in portfolios if portfolio is not None]
    rows_by_portfolio = {portfolio.id: _position_rows(db, portfolio.id) for portfolio in portfolios}
    rows: list[tuple[PortfolioPosition, Stock]] = []
    for portfolio_rows in rows_by_portfolio.values():
        rows.extend(portfolio_rows)

    if not rows:
        return {
            "processed_count": len(portfolios),
            "updated_count": 0,
            "position_count": 0,
            "warnings": [],
        }

    try:
        result = _refresh_position_rows(rows)
    except RuntimeError as exc:
        warnings = [{"portfolio_id": portfolio.id, "message": str(exc)} for portfolio in portfolios]
        return {
            "processed_count": len(portfolios),
            "updated_count": 0,
            "position_count": len(rows),
            "warnings": warnings,
        }
    db.commit()
    return {
        "processed_count": len(portfolios),
        "updated_count": result["updated_count"],
        "position_count": len(rows),
        "warnings": result["warnings"],
    }


def _refresh_position_rows(rows: list[tuple[PortfolioPosition, Stock]]) -> dict:
    symbols = sorted({_stock_symbol(stock) for _position, stock in rows})
    quote_rows = tushare_client.fetch_realtime_quote_rows(symbols)
    quotes_by_code = {str(row["stock_code"]).strip(): row for row in quote_rows}
    updated_count = 0
    warnings: list[dict[str, str | int]] = []
    for position, stock in rows:
        stock_code = str(stock.stock_code or "").strip()
        quote = quotes_by_code.get(stock_code)
        if quote is None:
            warnings.append({"portfolio_id": position.portfolio_id, "stock_code": stock_code, "message": "quote not found"})
            continue
        position.current_price = quote["price"]
        position.previous_close = quote["pre_close"]
        position.market_value = position.quantity * quote["price"]
        position.quote_time = quote.get("quote_time")
        position.price_source = quote.get("source")
        updated_count += 1
    return {"updated_count": updated_count, "warnings": warnings}


def _position_rows(db: Session, portfolio_id: int) -> list[tuple[PortfolioPosition, Stock]]:
    return list(
        db.execute(
            select(PortfolioPosition, Stock)
            .join(Stock, Stock.id == PortfolioPosition.stock_id)
            .where(PortfolioPosition.portfolio_id == portfolio_id, PortfolioPosition.status != CLOSED_POSITION_STATUS)
            .order_by(PortfolioPosition.id.asc())
        ).all()
    )


def _portfolio_dict(item: Portfolio) -> dict:
    return {
        "id": item.id,
        "user_id": item.user_id,
        "name": item.name,
        "base_currency": item.base_currency,
        "created_at": item.created_at,
        "updated_at": item.updated_at,
    }


def _position_dict(item: PortfolioPosition, stock: Stock) -> dict:
    current_price = item.current_price
    previous_close = item.previous_close
    market_value = item.quantity * current_price if current_price is not None else None
    previous_market_value = item.quantity * previous_close if previous_close is not None else None
    day_pnl = item.quantity * (current_price - previous_close) if current_price is not None and previous_close is not None else None
    day_pct = (day_pnl / previous_market_value * 100) if day_pnl is not None and previous_market_value else None
    return {
        "id": item.id,
        "portfolio_id": item.portfolio_id,
        "group_id": item.group_id,
        "stock_id": item.stock_id,
        "stock_code": stock.stock_code,
        "stock_name": stock.stock_name,
        "symbol": stock.symbol,
        "quantity": item.quantity,
        "current_price": current_price,
        "previous_close": previous_close,
        "market_value": market_value,
        "previous_market_value": previous_market_value,
        "day_pnl": day_pnl,
        "day_pct": day_pct,
        "quote_time": item.quote_time,
        "price_source": item.price_source,
        "target_weight": item.target_weight,
        "note": item.note,
        "status": item.status,
        "created_at": item.created_at,
        "updated_at": item.updated_at,
    }


def _summary(positions: list[dict]) -> dict:
    market_value = sum(float(item["market_value"] or 0) for item in positions)
    previous_market_value = sum(float(item["previous_market_value"] or 0) for item in positions)
    day_pnl = sum(float(item["day_pnl"] or 0) for item in positions)
    quote_times = [item["quote_time"] for item in positions if item.get("quote_time") is not None]
    return {
        "position_count": len(positions),
        "market_value": market_value,
        "previous_market_value": previous_market_value,
        "day_pnl": day_pnl,
        "day_pct": day_pnl / previous_market_value * 100 if previous_market_value else None,
        "latest_quote_time": max(quote_times) if quote_times else None,
    }


def _stock_symbol(stock: Stock) -> str:
    symbol = str(stock.symbol or "").strip().upper()
    if symbol:
        return symbol
    stock_code = str(stock.stock_code or "").strip()
    exchange = str(stock.exchange or "").strip().upper()
    if exchange in {"SSE", "SH", "SHSE", "XSHG"}:
        return f"{stock_code}.SH"
    if exchange in {"BJ", "BSE", "BJS", "XBSE"}:
        return f"{stock_code}.BJ"
    return f"{stock_code}.SZ"


def create_review(db: Session, portfolio_id: int, payload: PortfolioReviewCreate) -> PortfolioReview:
    item = PortfolioReview(portfolio_id=portfolio_id, **payload.model_dump())
    db.add(item)
    db.commit()
    db.refresh(item)
    return item


def list_reviews(db: Session, portfolio_id: int) -> list[PortfolioReview]:
    return list(db.scalars(select(PortfolioReview).where(PortfolioReview.portfolio_id == portfolio_id).order_by(PortfolioReview.id.desc())))


def _cash_balance_model(db: Session, portfolio_id: int, currency: str = "CNY") -> PortfolioCashBalance:
    item = db.scalar(select(PortfolioCashBalance).where(PortfolioCashBalance.portfolio_id == portfolio_id))
    if item is None:
        item = PortfolioCashBalance(portfolio_id=portfolio_id, amount=0, currency=currency or "CNY")
        db.add(item)
        db.flush()
    return item


def _cash_balance_dict(item: PortfolioCashBalance) -> dict:
    return {
        "id": item.id,
        "portfolio_id": item.portfolio_id,
        "amount": item.amount,
        "currency": item.currency,
        "note": item.note,
        "created_at": item.created_at,
        "updated_at": item.updated_at,
    }


def _allocation_rows(
    allocation: dict[int, dict],
    total_value: float,
    tracks_by_stock: dict[int, list[dict]] | None = None,
) -> list[dict]:
    rows = [
        {
            "type": "total",
            "label": "总和",
            "market_value": total_value,
            "weight": 100.0 if total_value else 0.0,
        }
    ]
    for item in sorted(allocation.values(), key=lambda row: float(row["market_value"] or 0), reverse=True):
        value = float(item["market_value"] or 0)
        stock_id = int(item["stock_id"])
        tracks = [
            {"id": int(track["id"]), "name": str(track["name"])}
            for track in (tracks_by_stock or {}).get(stock_id, [])
            if track.get("id") is not None and track.get("name")
        ]
        rows.append(
            {
                "type": "stock",
                "stock_id": stock_id,
                "stock_code": item.get("stock_code"),
                "label": item["label"],
                "quantity": item["quantity"],
                "market_value": value,
                "weight": value / total_value * 100 if total_value else 0.0,
                "current_price": item.get("current_price"),
                "quote_time": item.get("quote_time"),
                "day_pct": (
                    float(item["day_pnl"] or 0) / float(item["previous_market_value"]) * 100
                    if item.get("previous_market_value")
                    else None
                ),
                "tracks": tracks,
            }
        )
    return rows


def _portfolio_has_positions(db: Session, portfolio_id: int) -> bool:
    return bool(
        db.scalar(
            select(func.count(PortfolioPosition.id)).where(
                PortfolioPosition.portfolio_id == portfolio_id, PortfolioPosition.status != CLOSED_POSITION_STATUS
            )
        )
        or 0
    )


def _portfolio_daily_performance(
    db: Session,
    portfolio: Portfolio,
    current_total: float,
    target_date: date | None = None,
) -> dict:
    target_date = target_date or _today_shanghai()
    previous = db.scalar(
        select(PortfolioValueSnapshot)
        .where(
            PortfolioValueSnapshot.portfolio_id == portfolio.id,
            PortfolioValueSnapshot.snapshot_date < target_date,
        )
        .order_by(
            PortfolioValueSnapshot.snapshot_date.desc(),
            PortfolioValueSnapshot.id.desc(),
        )
    )
    if previous is None:
        created_at = portfolio.created_at
        if isinstance(created_at, datetime):
            if created_at.tzinfo is None:
                # 业务时间统一存北京时间；SQLite 读回不带时区，按北京时间解读（PostgreSQL 读回自带时区）
                created_at = created_at.replace(tzinfo=BEIJING_TZ)
            created_date = created_at.astimezone(ZoneInfo("Asia/Shanghai")).date()
            if created_date == target_date:
                return {
                    "day_pnl": 0.0,
                    "day_pct": None,
                    "adjusted_base": None,
                    "status": "inception",
                }
        if float(current_total) == 0:
            return {
                "day_pnl": 0.0,
                "day_pct": None,
                "adjusted_base": None,
                "status": "empty",
            }
        return {
            "day_pnl": None,
            "day_pct": None,
            "adjusted_base": None,
            "status": "missing_baseline",
        }

    flow_rows = db.execute(
        select(PortfolioCashFlow.flow_type, PortfolioCashFlow.amount).where(
            PortfolioCashFlow.portfolio_id == portfolio.id,
            PortfolioCashFlow.flow_date == target_date,
            PortfolioCashFlow.flow_type.in_(("deposit", "withdraw")),
        )
    ).all()
    net_external_flow = sum(
        float(amount or 0) if flow_type == "deposit" else -float(amount or 0)
        for flow_type, amount in flow_rows
    )
    previous_total = float(previous.total_value or 0)
    day_pnl = float(current_total) - previous_total - net_external_flow
    adjusted_base = previous_total + net_external_flow
    if adjusted_base <= 0:
        if adjusted_base == 0 and day_pnl == 0:
            # 空组合：分子分母都不贡献，不能让它把整体涨跌幅拖成不可用
            return {
                "day_pnl": 0.0,
                "day_pct": None,
                "adjusted_base": None,
                "status": "empty",
            }
        return {
            "day_pnl": day_pnl,
            "day_pct": None,
            "adjusted_base": adjusted_base,
            "status": "invalid_base",
        }
    return {
        "day_pnl": day_pnl,
        "day_pct": day_pnl / adjusted_base * 100,
        "adjusted_base": adjusted_base,
        "status": "available",
    }


def _today_shanghai() -> date:
    return utc_now().astimezone(ZoneInfo("Asia/Shanghai")).date()


def _period_pnl(db: Session, portfolio_ids: list[int], current_total_value: float, period_start: date) -> float:
    """区间盈亏 = 当前总市值 - 期初总市值 - 期间入金 + 期间出金。口径与 _external_flow_amount 一致。"""
    if not portfolio_ids:
        return 0.0
    deposits = _cash_flow_sum(db, portfolio_ids, {"deposit"}, period_start)
    withdrawals = _cash_flow_sum(db, portfolio_ids, {"withdraw"}, period_start)
    start_value = _start_value_before(db, portfolio_ids, period_start)
    return current_total_value - start_value - deposits + withdrawals


def _year_pnl(db: Session, portfolio_ids: list[int], current_total_value: float) -> float:
    today = _today_shanghai()
    return _period_pnl(db, portfolio_ids, current_total_value, date(today.year, 1, 1))


def _month_pnl(db: Session, portfolio_ids: list[int], current_total_value: float) -> float:
    today = _today_shanghai()
    return _period_pnl(db, portfolio_ids, current_total_value, date(today.year, today.month, 1))


def _cash_flow_sum(db: Session, portfolio_ids: list[int], flow_types: set[str], start_date: date) -> float:
    return float(
        db.scalar(
            select(func.coalesce(func.sum(PortfolioCashFlow.amount), 0)).where(
                PortfolioCashFlow.portfolio_id.in_(portfolio_ids),
                PortfolioCashFlow.flow_type.in_(flow_types),
                PortfolioCashFlow.flow_date >= start_date,
            )
        )
        or 0
    )


def _start_value_before(db: Session, portfolio_ids: list[int], period_start: date) -> float:
    total = 0.0
    for portfolio_id in portfolio_ids:
        snapshot = db.scalar(
            select(PortfolioValueSnapshot)
            .where(
                PortfolioValueSnapshot.portfolio_id == portfolio_id,
                PortfolioValueSnapshot.snapshot_date <= period_start,
            )
            .order_by(PortfolioValueSnapshot.snapshot_date.desc(), PortfolioValueSnapshot.id.desc())
        )
        total += float(snapshot.total_value or 0) if snapshot is not None else 0.0
    return total


def _snapshot_dict(item: PortfolioValueSnapshot) -> dict:
    return {
        "portfolio_id": item.portfolio_id,
        "snapshot_date": item.snapshot_date,
        "total_value": item.total_value,
        "position_market_value": item.position_market_value,
        "cash_amount": item.cash_amount,
        "day_pnl": item.day_pnl,
        "day_pct": item.day_pct,
        "position_count": item.position_count,
        "source": item.source,
    }
