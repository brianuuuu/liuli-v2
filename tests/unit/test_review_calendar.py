"""收益分析盈亏日历纯内存单测：不触碰数据库。"""

from invest_assistant.modules.portfolio.service import _review_calendar


def test_first_month_bucket_uses_actual_return_instead_of_zero():
    curve_points = [
        {"date": "2026-06-25", "portfolio_return_pct": 0.0, "daily_return_pct": 0.0},
        {"date": "2026-06-30", "portfolio_return_pct": -2.35, "daily_return_pct": -2.35},
        {"date": "2026-07-31", "portfolio_return_pct": 3.38, "daily_return_pct": 1.1},
        {"date": "2026-08-31", "portfolio_return_pct": 0.01, "daily_return_pct": -0.5},
    ]
    calendar = _review_calendar(curve_points, "year")
    assert calendar["granularity"] == "month"
    by_month = {item["key"]: item["return_pct"] for item in calendar["items"]}
    assert by_month == {"2026-06": -2.35, "2026-07": 5.73, "2026-08": -3.37}
    assert round(sum(by_month.values()), 2) == 0.01


def test_single_day_first_month_still_returns_zero():
    curve_points = [
        {"date": "2026-01-01", "portfolio_return_pct": 0.0, "daily_return_pct": 0.0},
        {"date": "2026-02-01", "portfolio_return_pct": 10.0, "daily_return_pct": 10.0},
    ]
    calendar = _review_calendar(curve_points, "year")
    assert [item["return_pct"] for item in calendar["items"]] == [0.0, 10.0]


def test_all_period_uses_year_buckets_and_preserves_first_year_return():
    curve_points = [
        {"date": "2025-11-01", "portfolio_return_pct": 0.0, "daily_return_pct": 0.0},
        {"date": "2025-12-31", "portfolio_return_pct": 4.2, "daily_return_pct": 0.3},
        {"date": "2026-06-30", "portfolio_return_pct": 9.5, "daily_return_pct": 0.4},
    ]
    calendar = _review_calendar(curve_points, "all")
    assert calendar["granularity"] == "year"
    assert [(item["key"], item["return_pct"]) for item in calendar["items"]] == [
        ("2025", 4.2),
        ("2026", 5.3),
    ]
