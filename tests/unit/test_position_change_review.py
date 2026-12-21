"""逐笔成交价复盘：只用内存对象和只读替身，不创建或修改数据库。"""

from datetime import date, timedelta
from types import SimpleNamespace

import pytest

from invest_assistant.modules.portfolio import position_change_review as review
from invest_assistant.modules.portfolio.adjust_advice import _StockSeries


T = date(2026, 11, 4)


def trading_days(count=70):
    days, day = [], T
    while len(days) < count:
        if day.weekday() < 5:
            days.append(day)
        day += timedelta(days=1)
    return days


def series(closes, days=None, raw_closes=None):
    days = days or trading_days(len(closes))
    return _StockSeries([
        review._CloseBar(day, close, raw)
        for day, close, raw in zip(days, closes, closes if raw_closes is None else raw_closes, strict=True)
    ])


def change(day=T, price=193.02, quantity=342, price_source="manual", id=1):
    return SimpleNamespace(
        id=id, stock_id=1, portfolio_id=1, change_date=day, price=price,
        price_source=price_source, quantity_delta=quantity, advice_item_id=None, reason_type="personal",
    )


def test_each_trade_uses_own_execution_price_without_pairing():
    days = trading_days(2)
    bars = series([230, 240], days)
    buy = review._evaluate_change(change(price=193.02), days, bars)
    sell = review._evaluate_change(change(days[1], price=242.22), days, bars)
    assert buy["return_to_date"] == round(240 / 193.02 - 1, 6)
    assert sell["return_to_date"] == round(240 / 242.22 - 1, 6)
    assert buy["to_date_days"] == 1
    assert sell["to_date_days"] == 0


def test_every_horizon_uses_execution_price_and_same_adjustment_scale():
    days = trading_days()
    # 除权后前复权尺度减半，实际成交价 100 对应复权价 50。
    bars = series([55 + i for i in range(70)], days, [110] * 70)
    result = review._evaluate_change(change(price=100), days, bars)
    for horizon in (5, 20, 60):
        assert result[f"return_{horizon}d"] == round((55 + horizon) / 50 - 1, 6)
    assert result["return_to_date"] == result["return_60d"]
    assert result["to_date_days"] == 60
    rescaled = review._evaluate_change(change(price=100), days, series([110 + 2 * i for i in range(70)], days))
    assert rescaled == result


@pytest.mark.parametrize("bad", [0, -1, float("nan"), float("inf")])
@pytest.mark.parametrize("field", ["price", "raw_close", "t_close"])
def test_missing_or_invalid_conversion_never_falls_back_to_close(bad, field):
    days = trading_days(2)
    values = dict(price=100, raw_close=100, t_close=100)
    values[field] = bad
    bars = series([values["t_close"], 110], days, [values["raw_close"], 110])
    result = review._evaluate_change(change(price=values["price"]), days, bars)
    assert all(result[key] is None for key in ("return_5d", "return_20d", "return_60d", "return_to_date", "to_date_days"))


def test_same_day_requires_exact_trade_day_bar():
    days = trading_days(2)
    assert review._evaluate_change(change(price=100), days, series([110]))["return_to_date"] == 0.1
    # 调仓当天停牌没有日线，不评估这笔成交。
    stale = series([100], [T - timedelta(days=1)])
    result = review._evaluate_change(change(price=100), days, stale)
    assert result["price"] == 100 and result["return_to_date"] is None


class ReadOnlyDB:
    def __init__(self, *results):
        self.results = iter(results)

    def scalars(self, statement):
        return iter(next(self.results))

    def execute(self, statement):
        return SimpleNamespace(all=lambda: [(1, "实盘")])


def test_load_stock_series_reads_only_local_dates_and_closes():
    days = trading_days(2)

    class TupleDB:
        def execute(self, statement):
            self.sql = str(statement.compile(compile_kwargs={"literal_binds": True}))
            return SimpleNamespace(all=lambda: [(1, days[0], 100.0, 200.0), (1, days[1], 110.0, None)])

    db = TupleDB()
    loaded = review._load_stock_series(db, {1}, days[0])
    assert loaded[1].bar_on(days[0]).close == 100.0
    assert loaded[1].bar_on(days[0]).raw_close == 200.0
    assert loaded[1].bar_on(days[1]).close == 110.0
    assert loaded[1].bar_on(days[1]).raw_close is None
    assert "stock_daily_bar.adj = 'qfq'" in db.sql and "raw_bar.adj = 'raw'" in db.sql
    assert "stock_daily_bar.vol" not in db.sql and "raw_bar.vol" not in db.sql


def run_review(monkeypatch, changes, closes, raw_closes=None, **filters):
    days = trading_days(len(closes))
    stock = SimpleNamespace(id=1, stock_code="688627", stock_name="精智达", symbol="688627.SH")
    monkeypatch.setattr(review, "_load_stock_series", lambda *args: {1: series(closes, days, raw_closes)})
    monkeypatch.setattr(review, "advice_brief_by_item", lambda *args: {})
    result = review.review_position_changes(ReadOnlyDB(changes, days, [stock]), **filters)
    return result, {row["action"]: row for row in result["rows"]}


def test_review_routes_each_price_and_updates_direction_amount_verdict_and_stats(monkeypatch):
    days = trading_days(22)
    changes = [change(price=100), change(days[1], price=130, quantity=-342, id=2)]
    _, rows = run_review(monkeypatch, changes, [60] * 22, [120] * 22)
    add, reduce = rows["add"], rows["reduce"]
    for row, expected, price in [(add, 0.2, 100), (reduce, round(1 - 120 / 130, 6), 130)]:
        detail = row["changes"][0]
        assert detail["effect_to_date"] == pytest.approx(expected)
        assert detail["effect_20d"] == pytest.approx(expected)
        assert detail["amount"] == 342 * price
        assert detail["impact_20d"] == round(342 * price * expected, 2)
        assert detail["verdict"] == "correct"
        assert row["win_rate"] == 1
        assert row["avg_effect_20d"] == pytest.approx(expected)


@pytest.mark.parametrize("price,source", [(None, None), (40, "estimated")])
def test_missing_and_historical_estimated_price_use_raw_close_without_writes(monkeypatch, price, source):
    item = change(price=price, price_source=source)
    _, rows = run_review(monkeypatch, [item], [50, 55], [100, 55])
    detail = rows["add"]["changes"][0]
    assert detail["price"] == 100
    assert detail["price_source"] == "estimated"
    assert detail["amount"] == 34200
    assert detail["effect_to_date"] == 0.1
    assert item.price == price and item.price_source == source


def test_estimated_price_does_not_use_old_estimate_or_another_days_raw_close(monkeypatch):
    item = change(price=40, price_source="estimated")
    _, rows = run_review(monkeypatch, [item], [50] * 22, [None] + [100] * 21)
    row = rows["add"]
    detail = row["changes"][0]
    assert detail["price"] is None and detail["amount"] is None
    assert detail["return_20d"] is None and row["samples"] == 0
    assert item.price == 40


@pytest.mark.parametrize("days", [0, 22])
def test_missing_conversion_keeps_manual_price_but_excludes_evaluation(monkeypatch, days):
    _, rows = run_review(monkeypatch, [change(price=100)], [120] * days, [None] * days)
    row = rows["add"]
    detail = row["changes"][0]
    assert detail["price"] == 100 and detail["amount"] == 34200
    assert detail["effect_to_date"] is None and detail["impact_20d"] is None
    assert detail["verdict"] is None
    assert row["samples"] == 0 and row["win_rate"] is None


@pytest.mark.parametrize("price,verdict", [(100, "wrong"), (120, "neutral")])
def test_reduce_wrong_and_neutral_use_execution_price(monkeypatch, price, verdict):
    _, rows = run_review(monkeypatch, [change(price=price, quantity=-342)], [120] * 22)
    row = rows["reduce"]
    assert row["changes"][0]["verdict"] == verdict
    assert row[verdict] == 1 and row["win_rate"] == 0


def test_nontrading_date_moves_to_next_session_and_missing_series_stays_empty():
    monday = date(2026, 11, 9)
    days = [monday]
    result = review._evaluate_change(change(date(2026, 11, 8), price=100), days, series([110], days))
    assert result["return_to_date"] == 0.1 and result["to_date_days"] == 0
    empty = review._evaluate_change(change(price=100), [], None)
    assert empty["price"] == 100 and empty["return_to_date"] is None


def test_review_filters_trade_dates_inclusively_without_limiting_evaluation_dates():
    class QueryOnlyDB:
        def scalars(self, statement):
            self.sql = str(statement.compile(compile_kwargs={"literal_binds": True}))
            return []

    db = QueryOnlyDB()
    result = review.review_position_changes(db, start_date=date(2026, 10, 5), end_date=T)
    assert "change_date >= '2026-10-05'" in db.sql
    assert "change_date <= '2026-11-04'" in db.sql
    assert "stock_daily_bar" not in db.sql
    assert result["rows"] == []


def test_review_rejects_reversed_range_before_any_database_access():
    with pytest.raises(ValueError, match="开始日期不能晚于结束日期"):
        review.review_position_changes(object(), start_date=T, end_date=T - timedelta(days=1))


def test_review_end_date_does_not_cap_the_trade_evaluation(monkeypatch):
    _, rows = run_review(monkeypatch, [change(price=100)], [120] * 22, start_date=T, end_date=T)
    detail = rows["add"]["changes"][0]
    assert detail["to_date_days"] == 21
    assert detail["effect_to_date"] == 0.2 and detail["effect_20d"] == 0.2


def test_review_detail_includes_change_note_when_present(monkeypatch):
    item = change(price=100)
    item.note = "回踩支撑位加仓"
    _, rows = run_review(monkeypatch, [item], [110, 115])
    assert rows["add"]["changes"][0]["note"] == "回踩支撑位加仓"

    plain = change(price=100)
    _, plain_rows = run_review(monkeypatch, [plain], [110, 115])
    assert plain_rows["add"]["changes"][0]["note"] is None


def test_review_route_forwards_date_range_and_reports_invalid_range(monkeypatch):
    from fastapi import HTTPException
    from invest_assistant.modules.portfolio import router

    calls = []

    def load(db, **kwargs):
        calls.append(kwargs)
        return {"rows": []}

    monkeypatch.setattr(review, "review_position_changes", load)
    assert router.review_position_changes(portfolio_id=1, start_date=T, end_date=T, db=object()) == {"rows": []}
    assert calls == [{"portfolio_id": 1, "start_date": T, "end_date": T, "researcher_code": None}]

    def invalid(*args, **kwargs):
        raise ValueError("开始日期不能晚于结束日期")

    monkeypatch.setattr(review, "review_position_changes", invalid)
    with pytest.raises(HTTPException) as error:
        router.review_position_changes(start_date=T, end_date=T - timedelta(days=1), db=object())
    assert error.value.status_code == 422
