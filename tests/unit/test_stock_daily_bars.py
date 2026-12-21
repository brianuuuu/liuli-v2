from datetime import date, timedelta
import json
from types import SimpleNamespace
from unittest.mock import Mock

import pandas as pd
import pytest
import requests
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from invest_assistant.bootstrap.database import Base
from invest_assistant.modules.basic.stock_master.models import Stock
from invest_assistant.modules.stock_analysis import service
from invest_assistant.modules.stock_analysis.models import MarketIndexDailyBar, StockDailyBar, StockPoolItem
from invest_assistant.services.tushare import client as tushare_client


@pytest.fixture(autouse=True)
def _fixed_daily_bar_date(monkeypatch):
    class FixedDate(date):
        @classmethod
        def today(cls):
            return cls(2026, 6, 10)

    monkeypatch.setattr(service, "date", FixedDate)
    monkeypatch.setattr(tushare_client, "date", FixedDate)


def make_session(tmp_path):
    db_path = tmp_path / "stock_daily_bars.sqlite3"
    engine = create_engine(f"sqlite:///{db_path.as_posix()}", connect_args={"check_same_thread": False})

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
    return sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def _bar(day, price):
    return {
        "ts_code": "000001.SZ", "trade_date": day.strftime("%Y%m%d"),
        "open": price, "high": price + 0.5, "low": price - 0.5, "close": price,
        "pre_close": price - 1, "change": 1.0, "pct_chg": 2.0, "vol": 100, "amount": 1000,
    }


def _mock_daily_api(monkeypatch, daily, factors):
    """使用真实 SDK 的复权和均线算法，只替换 HTTP 数据源。"""
    import tushare as ts

    pro = SimpleNamespace(daily=daily, adj_factor=factors)
    monkeypatch.setattr(ts, "pro_api", lambda token: pro)
    monkeypatch.setattr(tushare_client, "get_tushare_token", lambda: "token")


def test_tushare_daily_bars_use_pro_bar_with_qfq_and_ma(monkeypatch):
    last = date(2026, 6, 5)
    original = [_bar(last - timedelta(days=i), price) for i, price in enumerate([54, 53, 52, 51, 100])]
    calls = []

    def daily(**kwargs):
        calls.append(("daily", kwargs["ts_code"]))
        return pd.DataFrame(original)

    def adj_factor(**kwargs):
        calls.append(("adj_factor", kwargs["ts_code"]))
        return pd.DataFrame({"ts_code": kwargs["ts_code"], "trade_date": [r["trade_date"] for r in original],
                             "adj_factor": [2, 2, 2, 2, 1]})

    _mock_daily_api(monkeypatch, daily, adj_factor)

    rows = tushare_client.fetch_a_stock_daily_bar_rows(
        "000001.SZ", start_date="20260601", end_date="20260605", adj="qfq", ma=[5, 20, 60, 250],
    )
    assert calls == [("daily", "000001.SZ"), ("adj_factor", "000001.SZ")]
    assert [row["raw"] for row in rows] == original
    assert [row["close"] for row in rows] == [54, 53, 52, 51, 50]
    assert {"ma5", "ma20", "ma60", "ma250"} <= rows[0].keys()
    assert rows[0]["ma5"] == 52 and "ma5" not in rows[0]["raw"]
    assert rows[-2]["raw"]["pre_close"] == 50  # 除权日的昨收不能用昨日未复权收盘 100 替代。


@pytest.mark.parametrize("adj, close", [(None, 100), ("hfq", 200)])
def test_tushare_preserves_other_pro_bar_modes(monkeypatch, adj, close):
    def daily(**kwargs):
        return pd.DataFrame([_bar(date(2026, 6, 1), 100)])

    def factors(**kwargs):
        assert adj == "hfq" and kwargs["end_date"] == "20260601"
        return pd.DataFrame({"ts_code": kwargs["ts_code"], "trade_date": ["20260601"], "adj_factor": [2]})

    _mock_daily_api(monkeypatch, daily, factors)
    rows = tushare_client.fetch_a_stock_daily_bar_rows("000001.SZ", start_date="20260601", end_date="20260601", adj=adj)
    assert len(rows) == 1 and rows[0]["close"] == close and "raw" not in rows[0]


@pytest.mark.parametrize("invalid", [0, -1, None, float("inf"), float("nan")])
def test_invalid_factor_rejects_the_whole_stock(monkeypatch, invalid):
    bars = [_bar(date(2026, 6, day), 100) for day in (3, 2, 1)]
    factors = pd.DataFrame({
        "ts_code": "000001.SZ",
        "trade_date": [bar["trade_date"] for bar in bars],
        "adj_factor": [2, invalid, 1],
    })
    _mock_daily_api(monkeypatch, lambda **kw: pd.DataFrame(bars), lambda **kw: factors)
    with pytest.raises(RuntimeError, match=r"000001\.SZ.*20260602"):
        tushare_client.fetch_a_stock_daily_bar_rows("000001.SZ", start_date="20260601", end_date="20260603")


@pytest.mark.parametrize("day, code", [
    ("20260602", "600000.SH"),  # 同日混入其他股票的因子
    ("20260603", "600000.SH"),  # 区间后的最新因子也必须同股
    ("20260602", None),
    ("20260601", "000001.SZ"),  # 重复日期
    ("20260631", "000001.SZ"),
    ("20990101", "000001.SZ"),
])
def test_bad_factor_identity_or_date_aborts_without_sdk_retries(monkeypatch, day, code):
    calls = []

    def factors(**kwargs):
        calls.append(kwargs["ts_code"])
        return pd.DataFrame({"ts_code": ["000001.SZ", code], "trade_date": ["20260601", day], "adj_factor": [1, 2]})

    bars = [_bar(date(2026, 6, 1), 100)]
    if day == "20260602":
        bars.insert(0, _bar(date(2026, 6, 2), 100))
    _mock_daily_api(monkeypatch, lambda **kw: pd.DataFrame(bars), factors)
    with pytest.raises(RuntimeError, match=day):
        tushare_client.fetch_a_stock_daily_bar_rows("000001.SZ", start_date="20260601", end_date="20260602")
    assert calls == ["000001.SZ"]


def test_empty_factors_fail_without_retry_and_empty_daily_skips_factor_call(monkeypatch):
    factor_calls = []
    bars = pd.DataFrame([_bar(date(2026, 6, day), 100) for day in range(7, 0, -1)])

    def factors(**kwargs):
        factor_calls.append(kwargs["ts_code"])
        return pd.DataFrame(columns=["ts_code", "trade_date", "adj_factor"])

    _mock_daily_api(monkeypatch, lambda **kw: bars, factors)

    def fetch():
        return tushare_client.fetch_a_stock_daily_bar_rows("000001.SZ", start_date="20260601", end_date="20260608")

    with pytest.raises(RuntimeError, match=r"20260601.*\(7 dates\)"):
        fetch()
    assert factor_calls == ["000001.SZ"]
    bars = bars.iloc[:0]
    assert fetch() == []
    assert factor_calls == ["000001.SZ"]


@pytest.mark.parametrize("raw_changes, count", [
    (None, 1),
    ({"trade_date": "20260602"}, 1),
    ({"ts_code": "600000.SH"}, 1),
    ({"close": float("nan")}, 1),
    ({"low": -1}, 1),
    ({}, 2),
])
def test_invalid_daily_pair_is_rejected_before_writing(monkeypatch, raw_changes, count):
    stock = SimpleNamespace(symbol="000001.SZ")
    day = date(2026, 6, 1)
    row = _bar(day, 50)
    if raw_changes is not None:
        row["raw"] = {**_bar(day, 100), **raw_changes}
    other_day = day + timedelta(days=1)
    valid = {**_bar(other_day, 50), "raw": _bar(other_day, 100)}
    monkeypatch.setattr(tushare_client, "fetch_a_stock_daily_bar_rows", lambda *a, **kw: [valid] + [row] * count)
    with pytest.raises(RuntimeError, match=r"000001\.SZ"):
        service.refresh_stock_daily_bars(object(), stock)


@pytest.fixture
def daily_stock(tmp_path):
    with make_session(tmp_path)() as db:
        stock = Stock(stock_code="000001", stock_name="平安银行", exchange="SZSE", symbol="000001.SZ")
        db.add(stock)
        db.commit()
        yield db, stock


@pytest.mark.parametrize("status", [429, 502])
@pytest.mark.parametrize("fail_api", ["daily", "adj_factor"])
def test_daily_http_error_fails_sync_after_sdk_retries(monkeypatch, daily_stock, status, fail_api):
    db, stock = daily_stock
    row = _bar(date(2026, 6, 1), 100)
    ok_daily = requests.Response()
    ok_daily.status_code = 200
    ok_daily._content = json.dumps({"code": 0, "data": {"fields": list(row.keys()), "items": [list(row.values())]}}).encode("utf-8")
    error_response = requests.Response()
    error_response.status_code = status

    def fake_post(url, **kwargs):
        return error_response if kwargs["json"]["api_name"] == fail_api else ok_daily

    post = Mock(side_effect=fake_post)
    monkeypatch.setattr(requests, "post", post)
    monkeypatch.setattr(tushare_client, "get_tushare_token", lambda: "token")

    result = service.sync_daily_bars(db, stock_code=stock.stock_code)

    assert not result.success and result.extra["failed_count"] == 1
    assert "请重新执行同步任务" in result.message
    expected = ["daily"] * 3 if fail_api == "daily" else ["daily", "adj_factor"] * 3
    assert [call.kwargs["json"]["api_name"] for call in post.call_args_list] == expected
    assert "failed to fetch daily bars" in result.extra["per_stock"][0]["error"]
    assert db.scalar(select(StockDailyBar.id)) is None


def test_history_sync_uses_latest_factor_but_only_writes_requested_days(monkeypatch, daily_stock):
    db, stock = daily_stock
    first = date(2026, 6, 1)
    last = date(2026, 6, 2)
    calls = []
    latest = 2

    def daily(**kwargs):
        calls.append(("daily", kwargs["start_date"], kwargs["end_date"]))
        return pd.DataFrame([_bar(last, 100), _bar(first, 90)])

    def factors(**kwargs):
        calls.append(("adj_factor", kwargs["start_date"], kwargs["end_date"]))
        # 6 月 3 日不是请求的日线，也不是最新基准，缺值不影响换算。
        return pd.DataFrame({
            "ts_code": kwargs["ts_code"], "trade_date": ["20260602", "20260604", "20260603", "20260601"],
            "adj_factor": [1, latest, None, 1],
        })

    _mock_daily_api(monkeypatch, daily, factors)
    result = service.refresh_stock_daily_bars(db, stock, start_date=first, end_date=last)
    assert calls == [
        ("daily", "20260601", "20260602"),
        ("adj_factor", "20260601", "20260610"),
    ]
    assert result.inserted_count == 2
    assert {(b.trade_date, b.adj, b.close) for b in db.scalars(select(StockDailyBar))} == {
        (first, "qfq", 45), (first, "raw", 90),
        (last, "qfq", 50), (last, "raw", 100),
    }
    latest = None
    with pytest.raises(RuntimeError, match="20260604"):
        service.refresh_stock_daily_bars(db, stock, start_date=first, end_date=last)


def test_suspended_day_needs_no_factor_and_still_uses_last_close(monkeypatch, daily_stock):
    from invest_assistant.modules.portfolio import position_change_review as review

    db, stock = daily_stock
    days = pd.bdate_range("2026-06-01", periods=7).date.tolist()
    # T+5 没有成交日线，T+6 已复牌，沿用 T+4 的收盘价。
    bars = [_bar(days[6], 110), _bar(days[4], 103), _bar(days[0], 100)]
    factors = pd.DataFrame({"ts_code": stock.symbol, "trade_date": [bar["trade_date"] for bar in bars], "adj_factor": 1})
    _mock_daily_api(monkeypatch, lambda **kw: pd.DataFrame(bars), lambda **kw: factors)
    result = service.refresh_stock_daily_bars(db, stock)
    assert result.inserted_count == 3
    series = review._load_stock_series(db, {stock.id}, days[0])[stock.id]
    change = SimpleNamespace(change_date=days[0], price=100, price_source="manual")
    assert review._evaluate_change(change, days, series)["return_5d"] == 0.03


@pytest.mark.parametrize("missing_on", ["evaluation_day", "cached_trade_day"])
@pytest.mark.parametrize("defect", ["missing_factor", "zero_open", "missing_high"])
def test_bad_bar_preserves_snapshot_and_does_not_freeze_wrong_verdict(monkeypatch, daily_stock, missing_on, defect):
    from invest_assistant.modules.portfolio import adjust_advice, position_change_review
    from invest_assistant.modules.portfolio.models import (
        Portfolio, PortfolioAdjustAdvice, PortfolioAdjustAdviceItem, PortfolioPositionChange,
    )

    db, stock = daily_stock
    days = pd.bdate_range("2026-05-11", periods=23).date.tolist()
    trade_day = days[1]
    db.add_all([
        Portfolio(id=1, name="实盘"),
        PortfolioPositionChange(portfolio_id=1, stock_id=stock.id, change_date=trade_day, quantity_before=0,
                                quantity_after=100, quantity_delta=100, price=100, price_source="manual", reason_type="personal"),
        PortfolioAdjustAdvice(id=1, feedback_id=1, data_as_of_date=days[0], target_trade_date=trade_day),
        PortfolioAdjustAdviceItem(id=1, advice_id=1, stock_id=stock.id, action="add", price_low=95, price_high=102, detail_json="{}"),
    ])
    db.add_all(MarketIndexDailyBar(code=adjust_advice.BENCHMARK_CODE, name="沪深300", trade_date=day,
                                   open=4000, high=4000, low=4000, close=4000) for day in days)
    db.commit()

    if missing_on == "evaluation_day":
        # T+19 跌 3%，T+20 涨 3%。跳过 T+20 而写入 T+21 会让评估误用 T+19。
        prices, ratios = [100] * 20 + [97, 103, 102], [1] * 23
        cutoff, gap, expected, verdict = 21, 21, 0.03, "correct"
    else:
        # T 已缓存旧价 100，除权后全窗应为 50，不能只留下 T 的旧价。
        prices, ratios = [100] * 10 + [50] * 13, [1] * 10 + [2] * 13
        cutoff, gap, expected, verdict = 10, 1, 0.0, "neutral"

    bars = [_bar(day, price) for day, price in zip(days, prices, strict=True)]
    limit, missing = cutoff, None

    def factors(**kwargs):
        return pd.DataFrame([
            {"ts_code": stock.symbol, "trade_date": bars[i]["trade_date"], "adj_factor": ratios[i]}
            for i in range(limit) if i != missing
        ])

    _mock_daily_api(monkeypatch, lambda **kw: pd.DataFrame(bars[:limit][::-1]), factors)

    def review():
        return position_change_review.review_position_changes(db)["rows"][0]["changes"][0]

    snapshot = select(StockDailyBar.__table__).order_by(StockDailyBar.id)
    service.refresh_stock_daily_bars(db, stock)
    before = db.execute(snapshot).all()
    assert len(before) == 2 * cutoff

    limit = len(days)
    original = bars[gap]
    if defect == "missing_factor":
        missing = gap
    elif defect == "zero_open":
        bars[gap] = {**original, "open": 0}
    else:
        bars[gap] = {**original, "high": None}
    failed = service.sync_daily_bars(db, stock_code=stock.stock_code)
    assert not failed.success and failed.extra["failed_count"] == 1
    assert failed.inserted_count == failed.updated_count == 0
    assert bars[gap]["trade_date"] in failed.extra["per_stock"][0]["error"].replace("-", "")
    assert db.execute(snapshot).all() == before
    assert review()["return_20d"] is None
    adjust_advice.evaluate_adjust_advice(db)
    db.expire_all()
    pending = db.get(PortfolioAdjustAdviceItem, 1)
    assert pending.return_20d is None and pending.verdict is None

    missing = None
    bars[gap] = original
    repaired = service.sync_daily_bars(db, stock_code=stock.stock_code)
    assert repaired.success and repaired.inserted_count == len(days) - cutoff
    assert review()["return_20d"] == expected
    adjust_advice.evaluate_adjust_advice(db)
    db.expire_all()
    assert pending.return_20d == expected and pending.verdict == verdict


def test_refresh_stock_daily_bars_upserts_and_computes_missing_ma(monkeypatch, daily_stock):
    db, stock = daily_stock
    rows = []
    for index in range(250):
        day = date(2025, 1, 1) + timedelta(days=index)
        rows.append({**_bar(day, index + 1), "raw": _bar(day, (index + 1) * 2)})
    monkeypatch.setattr(tushare_client, "fetch_a_stock_daily_bar_rows", lambda *a, **kw: rows)

    first = service.refresh_stock_daily_bars(db, stock, years=3)
    second = service.refresh_stock_daily_bars(db, stock, years=3)
    bars = service.list_stock_daily_bars(db, stock.id)
    raw = service.list_cached_stock_daily_bars(db, stock.id, adj="raw", limit=250)

    assert first.inserted_count == 250
    assert first.extra["by_adj"]["raw"] == {"inserted": 250, "updated": 0, "unchanged": 0}
    assert second.inserted_count == second.updated_count == 0
    for adj in ("qfq", "raw"):
        assert second.extra["by_adj"][adj] == {"inserted": 0, "updated": 0, "unchanged": 250}
    assert len(bars) == len(raw) == 250
    assert raw[0].close == 2 and raw[-1].close == 500
    assert raw[-1].ma5 is None and raw[-1].ma250 is None
    assert bars[-1].ma5 == 248.0
    assert bars[-1].ma20 == 240.5
    assert bars[-1].ma60 == 220.5
    assert bars[-1].ma250 == 125.5

    # 仅重取最后一天，SDK 和本地都无法从一根 K 线计算均线。
    day = bars[-1].trade_date
    rows = [rows[-1]]
    single = service.refresh_stock_daily_bars(db, stock, start_date=day, end_date=day)
    assert single.fetched_count == 1 and single.updated_count == 0
    assert single.extra["by_adj"]["qfq"]["unchanged"] == 1
    db.expire_all()
    latest = service.list_cached_stock_daily_bars(db, stock.id, limit=1)[0]
    assert (latest.ma5, latest.ma20, latest.ma60, latest.ma250) == (248, 240.5, 220.5, 125.5)

    rows[0].update(ma5=249, ma20=241, ma60=float("nan"))
    refreshed = service.refresh_stock_daily_bars(db, stock, start_date=day, end_date=day)
    assert refreshed.updated_count == 1
    assert refreshed.extra["by_adj"]["raw"]["unchanged"] == 1
    db.expire_all()
    assert (latest.ma5, latest.ma20, latest.ma60, latest.ma250) == (249, 241, 220.5, 125.5)


def test_rolling_sync_after_ex_rights_does_not_keep_stale_ma(monkeypatch, daily_stock):
    db, stock = daily_stock
    ex_day = date(2026, 6, 10)

    def sync(end):
        days = pd.bdate_range(end - timedelta(days=3 * 366), end).date[::-1]
        bars = pd.DataFrame([_bar(day, 50 if day == ex_day else 100) for day in days])
        factors = bars[["ts_code", "trade_date"]].assign(adj_factor=[2 if day == ex_day else 1 for day in days])
        _mock_daily_api(monkeypatch, lambda **kw: bars, lambda **kw: factors)
        service.refresh_stock_daily_bars(db, stock, end_date=end)
        return service.list_stock_daily_bars(db, stock.id)

    before = sync(ex_day - timedelta(days=1))
    for window in (5, 20, 60, 250):
        assert getattr(before[window - 1], f"ma{window}") == 100

    # 三年窗口向前滚动一天，每条均线原来的第一个有效点都少了一天历史。
    after = sync(ex_day)
    for window in (5, 20, 60, 250):
        assert after[window - 1].close == 50
        assert getattr(after[window - 1], f"ma{window}") is None
        assert getattr(after[window], f"ma{window}") == 50


def test_sync_counts_only_real_changes_per_stock_and_adjustment(monkeypatch, daily_stock):
    db, stock = daily_stock
    second = Stock(stock_code="600000", stock_name="浦发银行", exchange="SSE", symbol="600000.SH")
    db.add(second)
    db.commit()
    monkeypatch.setattr(service, "_daily_bar_target_stocks", lambda *a, **kw: [stock, second])
    day = date(2026, 6, 1)
    data = {
        code: {**_bar(day, 50), "ts_code": code, "raw": {**_bar(day, 100), "ts_code": code}}
        for code in (stock.symbol, second.symbol)
    }
    monkeypatch.setattr(tushare_client, "fetch_a_stock_daily_bar_rows", lambda code, **kw: [data[code]])
    service.sync_daily_bars(db)
    data[stock.symbol].update(open=51, high=52)
    data[second.symbol]["raw"].update(open=101, high=102)
    changed = service.sync_daily_bars(db)
    assert changed.updated_count == 1 and changed.inserted_count == 0
    for adj in ("qfq", "raw"):
        assert changed.extra["by_adj"][adj] == {"inserted": 0, "updated": 1, "unchanged": 1}
    first_item, second_item = changed.extra["per_stock"]
    assert first_item["updated"] == 1 and first_item["by_adj"]["raw"]["unchanged"] == 1
    assert second_item["updated"] == 0 and second_item["by_adj"]["raw"]["updated"] == 1
    timestamps = select(StockDailyBar.id, StockDailyBar.updated_at).order_by(StockDailyBar.id)
    before = db.execute(timestamps).all()
    repeated = service.sync_daily_bars(db)
    assert repeated.updated_count == 0 and repeated.success
    assert repeated.extra["by_adj"]["raw"] == {"inserted": 0, "updated": 0, "unchanged": 2}
    assert db.execute(timestamps).all() == before


def test_existing_qfq_rows_get_raw_without_changing_business_queries(monkeypatch, daily_stock):
    from invest_assistant.modules.console.router import data_sources
    from invest_assistant.modules.portfolio import adjust_advice, position_change_review, service as portfolio

    db, stock = daily_stock
    start = date(2026, 6, 1)
    end = start + timedelta(days=1)
    old = StockDailyBar(stock_id=stock.id, ts_code=stock.symbol, trade_date=start,
                        open=50, high=51, low=49, close=50)
    db.add_all([
        old,
        StockDailyBar(stock_id=stock.id, ts_code=stock.symbol, trade_date=end,
                      open=55, high=55, low=55, close=55, ma5=54),
        StockDailyBar(stock_id=stock.id, ts_code=stock.symbol, trade_date=start, adj="raw", source="other",
                      open=88, high=88, low=88, close=88),
        StockDailyBar(stock_id=stock.id, ts_code=stock.symbol, trade_date=end + timedelta(days=1), adj="raw",
                      open=99, high=99, low=99, close=99),
    ])
    db.commit()
    calls = []

    def fetch(code, **kwargs):
        calls.append(kwargs)
        return [{**_bar(start, 50), "raw": _bar(start, 100)}, {**_bar(end, 77), "raw": _bar(end, 77)}]

    monkeypatch.setattr(tushare_client, "fetch_a_stock_daily_bar_rows", fetch)
    rows = service.list_stock_daily_bars(db, stock.id, start_date=start, end_date=start, refresh=True)
    assert len(rows) == 1 and rows[0].id == old.id and rows[0].close == 50
    assert len(calls) == 1 and calls[0]["start_date"] == calls[0]["end_date"] == "20260601"
    cached = service.list_cached_stock_daily_bars(db, stock.id)
    assert [r.close for r in cached] == [50, 55] and cached[1].ma5 == 54
    assert portfolio._estimate_change_price(db, stock.id, start, None) == 50
    assert adjust_advice._load_stock_series(db, {stock.id}, start)[stock.id].bar_on(start).close == 50
    valuation = SimpleNamespace(id=1, stock_id=stock.id, analysis_date=start,
                                current_market_value=100, expected_market_value_3y=200)
    assert service._live_valuation_fields(db, [valuation])[1]["current_market_value"] == 110
    source = next(row for row in data_sources(db) if row["key"] == "stock-daily-bars")
    assert source["record_count"] == 2
    series = position_change_review._load_stock_series(db, {stock.id}, start)[stock.id]
    assert series.dates == [start, end]
    assert series.bar_on(start).close == 50 and series.bar_on(start).raw_close == 100
    assert series.bar_on(end).raw_close is None
    assert len(calls) == 1


def test_weekend_cache_miss_does_not_refresh_other_days(monkeypatch, daily_stock):
    db, stock = daily_stock
    friday = date(2026, 6, 5)
    sunday = date(2026, 6, 7)
    calls = []

    def fetch(code, **kwargs):
        calls.append((kwargs["start_date"], kwargs["end_date"]))
        return [{**_bar(friday, 50), "raw": _bar(friday, 100)}]

    monkeypatch.setattr(tushare_client, "fetch_a_stock_daily_bar_rows", fetch)
    assert service.list_stock_daily_bars(db, stock.id, start_date=sunday, end_date=sunday) == []
    assert calls == [("20260607", "20260607")]
    assert db.scalar(select(StockDailyBar.id)) is None


def test_manual_raw_sync_keeps_pair_together_and_hfq_is_independent(monkeypatch, daily_stock):
    db, stock = daily_stock
    day = date(2026, 6, 1)

    def fetch(code, **kwargs):
        if kwargs["adj"] == "hfq":
            return [_bar(day, 200)]
        assert kwargs["adj"] == "qfq"
        return [{**_bar(day, 50), "raw": _bar(day, 100)}]

    monkeypatch.setattr(tushare_client, "fetch_a_stock_daily_bar_rows", fetch)
    result = service.sync_daily_bars(db, stock_code=stock.stock_code, adj="raw")
    assert result.fetched_count == result.inserted_count == 1
    assert set(result.extra["per_stock"][0]["by_adj"]) == {"qfq", "raw"}
    service.refresh_stock_daily_bars(db, stock, adj="hfq")
    assert {row.adj: row.close for row in db.scalars(select(StockDailyBar))} == {"qfq": 50, "raw": 100, "hfq": 200}


def test_failed_raw_write_rolls_back_both_series(monkeypatch, daily_stock):
    db, stock = daily_stock
    day = date(2026, 6, 1)
    rows = [{**_bar(day, 50), "raw": _bar(day, 100)}]
    monkeypatch.setattr(tushare_client, "fetch_a_stock_daily_bar_rows", lambda *a, **kw: rows)
    service.refresh_stock_daily_bars(db, stock)
    rows[0] = {**_bar(day, 55), "raw": _bar(day, 110)}
    save = service._save_stock_daily_bars

    def fail_after_qfq(session, stock_id, adj, bars):
        if adj == "raw":
            session.flush()
            raise RuntimeError("raw write failed")
        return save(session, stock_id, adj, bars)

    monkeypatch.setattr(service, "_save_stock_daily_bars", fail_after_qfq)
    with pytest.raises(RuntimeError, match="raw write failed"):
        service.refresh_stock_daily_bars(db, stock)
    assert service.list_cached_stock_daily_bars(db, stock.id)[0].close == 50
    assert service.list_cached_stock_daily_bars(db, stock.id, adj="raw")[0].close == 100


def test_daily_job_reports_partial_failure_and_manual_retry_keeps_successes(monkeypatch, daily_stock):
    from invest_assistant.modules.basic.job_center import service as job_service, worker
    from invest_assistant.modules.basic.job_center.models import JobConfig, JobRunLog
    from invest_assistant.modules.console.router import workbench_operations
    from invest_assistant.modules.stock_analysis import jobs
    from invest_assistant.shared.db_types import loads_json

    db, good = daily_stock
    sessions = sessionmaker(bind=db.get_bind(), autoflush=False, expire_on_commit=False)
    monkeypatch.setattr(worker, "SessionLocal", sessions)
    monkeypatch.setattr(jobs, "SessionLocal", sessions)
    name = jobs.SYNC_DAILY_BARS_JOB_NAME
    config = JobConfig(job_name=name, module_name="stock_analysis", display_name="同步标的日线行情")
    bad = Stock(stock_code="600000", stock_name="浦发银行", exchange="SSE", symbol="600000.SH")
    db.add_all([config, bad])
    db.flush()
    db.add_all([
        StockPoolItem(stock_id=good.id, status="focused", source="manual"),
        StockPoolItem(stock_id=bad.id, status="watching", source="manual"),
    ])
    db.commit()
    calls, missing = [], True
    start, end = "20230608", "20260610"
    dates = ["20260608", "20260609"]

    def daily(ts_code, **kwargs):
        calls.append((ts_code, kwargs["start_date"], kwargs["end_date"]))
        return pd.DataFrame([{**_bar(date.fromisoformat(day), 100), "ts_code": ts_code} for day in reversed(dates)])

    def factors(ts_code, **kwargs):
        available = dates[:1] if missing and ts_code == bad.symbol else dates
        return pd.DataFrame({"ts_code": ts_code, "trade_date": available, "adj_factor": 1})

    _mock_daily_api(monkeypatch, daily, factors)
    worker.execute_scheduled_job(name)
    db.expire_all()
    expected_calls = [(bad.symbol, start, end), (good.symbol, start, end)]
    assert calls == expected_calls
    log = db.scalar(select(JobRunLog).where(JobRunLog.trigger_type == "schedule"))
    assert log.status == config.last_status == "failed"
    assert log.error_message == "本次同步 2 只股票，成功 1 只，失败 1 只。请重新执行同步任务。"
    assert workbench_operations(db)["failed_jobs"][0]["error_message"] == log.error_message
    assert log.processed_count == 2 and log.inserted_count == 2
    result = loads_json(log.result_json)
    assert result["skipped_count"] == 1 and result["extra"]["failed_count"] == 1
    failed, synced = result["extra"]["per_stock"]
    assert failed["status"] == "failed" and dates[1] in failed["error"]
    assert synced["status"] == "success" and synced["by_adj"] == result["extra"]["by_adj"]
    saved = list(db.scalars(select(StockDailyBar)))
    assert len(saved) == 4 and all(bar.stock_id == good.id for bar in saved)

    request = job_service.create_run_request(db, name, {}, requested_by=None)
    assert worker.run_once()
    db.expire_all()
    assert request.status == "failed" and request.error_message == log.error_message

    missing = False
    retry = job_service.create_run_request(db, name, {}, requested_by=None)
    assert worker.run_once()
    db.expire_all()
    latest = db.scalar(select(JobRunLog).order_by(JobRunLog.id.desc()))
    assert calls == expected_calls * 3
    assert latest.status == config.last_status == retry.status == "success"
    assert latest.error_message is retry.error_message is None
    assert workbench_operations(db)["failed_jobs"] == []
    assert latest.inserted_count == 2 and latest.updated_count == 0
    counts = loads_json(latest.result_json)["extra"]["by_adj"]
    assert counts["qfq"] == counts["raw"] == {"inserted": 2, "updated": 0, "unchanged": 2}
    assert len(list(db.scalars(select(StockDailyBar)))) == 8


@pytest.mark.parametrize("failures", [0, 1, 2])
def test_sync_reports_failures_when_no_stock_was_updated(monkeypatch, failures):
    stocks = [
        Stock(id=1, stock_code="000001", stock_name="平安银行", symbol="000001.SZ"),
        Stock(id=2, stock_code="600000", stock_name="浦发银行", symbol="600000.SH"),
    ]
    monkeypatch.setattr(service, "_daily_bar_target_stocks", lambda *args, **kwargs: stocks)

    def fetch(code, **kwargs):
        if failures and code == "000001.SZ":
            day = date(2026, 6, 1)
            return [{**_bar(day, 50), "raw": {**_bar(day, 100), "close": None}}]
        if failures == 2:
            raise RuntimeError("tushare unavailable")
        return []

    monkeypatch.setattr(tushare_client, "fetch_a_stock_daily_bar_rows", fetch)
    result = service.sync_daily_bars(object())
    assert result.success is (failures == 0)
    assert result.fetched_count == 0 and result.skipped_count == 2
    assert result.extra["failed_count"] == failures
    assert [item["status"] for item in result.extra["per_stock"]] == ["failed"] * failures + ["skipped"] * (2 - failures)
    assert ("请重新执行同步任务" in result.message) is bool(failures)
    if failures:
        assert "2026-06-01" in result.extra["per_stock"][0]["error"]


def test_stock_daily_bars_job_is_registered():
    from invest_assistant.modules.basic.job_center.registry import JOB_REGISTRY

    job = JOB_REGISTRY["stock_analysis.sync_daily_bars"]
    assert job.display_name == "同步标的日线行情"
    assert job.cron_expr == "30 18 * * mon-fri"
    assert job.params_schema["pool_status"]["default"] == "focused,watching,candidate"
    assert job.params_schema["max_stocks"]["default"] == 200


def test_refresh_market_index_daily_bars_upserts_without_stock_row(monkeypatch, tmp_path):
    SessionLocal = make_session(tmp_path)
    db = SessionLocal()
    try:
        rows = [
            {
                "ts_code": "000300.SH",
                "trade_date": "20260102",
                "open": 3900.0,
                "high": 3920.0,
                "low": 3880.0,
                "close": 3910.0,
                "pre_close": 3890.0,
                "change": 20.0,
                "pct_chg": 0.5141,
                "vol": 1000.0,
                "amount": 2000.0,
            },
            {
                "ts_code": "000300.SH",
                "trade_date": "20260105",
                "open": 3910.0,
                "high": 3960.0,
                "low": 3900.0,
                "close": 3950.0,
                "pre_close": 3910.0,
                "change": 40.0,
                "pct_chg": 1.023,
                "vol": 1200.0,
                "amount": 2200.0,
            },
        ]
        captured = {}

        def fake_fetch(code, **kwargs):
            captured["code"] = code
            captured["kwargs"] = kwargs
            return rows

        monkeypatch.setattr(service.tushare_client, "fetch_market_index_daily_bar_rows", fake_fetch)

        first = service.refresh_market_index_daily_bars(
            db,
            "000300.SH",
            name="沪深300",
            start_date=date(2026, 1, 1),
            end_date=date(2026, 1, 31),
        )
        second = service.refresh_market_index_daily_bars(
            db,
            "000300.SH",
            name="沪深300",
            start_date=date(2026, 1, 1),
            end_date=date(2026, 1, 31),
        )
        bars = list(db.scalars(select(MarketIndexDailyBar).order_by(MarketIndexDailyBar.trade_date.asc())))

        assert captured["code"] == "000300.SH"
        assert captured["kwargs"] == {"start_date": "20260101", "end_date": "20260131"}
        assert first.inserted_count == 2
        assert first.updated_count == 0
        assert second.inserted_count == 0
        assert second.updated_count == 2
        assert len(bars) == 2
        assert bars[0].code == "000300.SH"
        assert bars[0].name == "沪深300"
        assert bars[0].close == 3910.0
    finally:
        db.close()
