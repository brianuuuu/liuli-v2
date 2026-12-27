"""趋势等级 T0–T5 每周收益评测（只读聚合，不改数据库）。

核心防前视口径：
- 交易周按沪深300（000300.SH）日线划分 ISO 自然周；期初基点为该周首个交易日的前一交易日收盘。
- 某交易周 W（首交易日 week_start）仅采用 week_start - validity_days <= research_date < week_start
  （默认 28 天即 4 周）且 market_data_date < week_start 的最新趋势快照，严格隔离周内与周末调级。
- 已排除标的池或主数据中标记为归档/停用（软删除）的标的；未同步到期末日线的标的单独计入缺口。
"""

from bisect import bisect_right
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from statistics import median
from typing import Iterable

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from invest_assistant.modules.basic.stock_master.models import Stock
from invest_assistant.modules.knowledge_base.models import KnowledgeResearcher
from invest_assistant.modules.stock_analysis.models import (
    MarketIndexDailyBar,
    StockDailyBar,
    StockPoolItem,
    StockTrendSnapshot,
)

EXCLUDED_STOCK_STATUSES = frozenset({"archived", "disabled"})

TREND_LEVELS = ("T0", "T1", "T2", "T3", "T4", "T5")
TREND_LEVEL_ORDER = {level: idx for idx, level in enumerate(TREND_LEVELS)}
# 强趋势组取 T0–T2、弱趋势组取 T4–T5：严口径下 T0/T1 稀少，纳入 T2 可覆盖多数交易周
HIGH_LEVELS = frozenset({"T0", "T1", "T2"})
LOW_LEVELS = frozenset({"T4", "T5"})
BENCHMARK_CODE = "000300.SH"
DEFAULT_WEEKS = 8
DEFAULT_VALIDITY_DAYS = 28
MAX_SUSPENSION_LOOKBACK_DAYS = 30


@dataclass(frozen=True)
class _TradingWeek:
    week_key: str
    week_start: date
    week_end: date
    base_date: date
    snapshot_cutoff: date
    trading_days: int
    benchmark_return: float | None


class _CloseSeries:
    def __init__(self, points: list[tuple[date, float]]):
        self.dates = [point[0] for point in points]
        self.closes = [point[1] for point in points]

    @property
    def latest_date(self) -> date | None:
        return self.dates[-1] if self.dates else None

    def close_on_or_before(self, target: date, *, max_lookback_days: int = MAX_SUSPENSION_LOOKBACK_DAYS) -> float | None:
        pos = bisect_right(self.dates, target) - 1
        if pos < 0:
            return None
        bar_date = self.dates[pos]
        if (target - bar_date).days > max_lookback_days:
            return None
        close = self.closes[pos]
        return close if close and close > 0 else None


def _round_rate(value: float | None) -> float | None:
    return round(value, 6) if value is not None else None


def _mean_or_none(values: list[float]) -> float | None:
    return _round_rate(sum(values) / len(values)) if values else None


def _median_or_none(values: list[float]) -> float | None:
    return _round_rate(float(median(values))) if values else None


def _diff_or_none(left: float | None, right: float | None) -> float | None:
    if left is None or right is None:
        return None
    return _round_rate(left - right)


def _load_researcher_options(db: Session) -> tuple[list[dict], dict[str, KnowledgeResearcher]]:
    researchers = list(db.scalars(select(KnowledgeResearcher).order_by(KnowledgeResearcher.researcher_code.asc())))
    by_code = {item.researcher_code: item for item in researchers}
    excluded_pool_ids = select(StockPoolItem.stock_id).where(StockPoolItem.status.in_(EXCLUDED_STOCK_STATUSES))
    excluded_stock_ids = select(Stock.id).where(Stock.status.in_(EXCLUDED_STOCK_STATUSES))
    snapshot_counts = dict(
        db.execute(
            select(StockTrendSnapshot.researcher_code, func.count(StockTrendSnapshot.id))
            .where(
                StockTrendSnapshot.researcher_code.is_not(None),
                StockTrendSnapshot.stock_id.not_in(excluded_pool_ids),
                StockTrendSnapshot.stock_id.not_in(excluded_stock_ids),
            )
            .group_by(StockTrendSnapshot.researcher_code)
        ).all()
    )
    codes = sorted(
        {code for code in snapshot_counts if code}
        | {code for code in by_code if code.startswith("trend_")}
    )
    options = []
    for code in codes:
        profile = by_code.get(code)
        options.append(
            {
                "researcher_code": code,
                "display_name": profile.display_name if profile else code,
                "snapshot_count": int(snapshot_counts.get(code, 0)),
                "updated_at": profile.updated_at if profile else None,
            }
        )
    return options, by_code


def _load_benchmark_bars(db: Session) -> list[tuple[date, float]]:
    rows = db.execute(
        select(MarketIndexDailyBar.trade_date, MarketIndexDailyBar.close, MarketIndexDailyBar.source, MarketIndexDailyBar.id)
        .where(MarketIndexDailyBar.code == BENCHMARK_CODE)
        .order_by(MarketIndexDailyBar.trade_date.asc(), MarketIndexDailyBar.id.asc())
    ).all()
    by_date: dict[date, tuple[float, bool]] = {}
    for trade_date, close, source, _ in rows:
        if close is None or close <= 0:
            continue
        is_tushare = source == "tushare"
        existing = by_date.get(trade_date)
        # 同日存在多源时优先保留 tushare，避免口径混拼
        if existing is None or is_tushare or not existing[1]:
            by_date[trade_date] = (float(close), is_tushare)
    return sorted((trade_date, close) for trade_date, (close, _) in by_date.items())


def _build_trading_weeks(benchmark_bars: list[tuple[date, float]]) -> list[_TradingWeek]:
    if len(benchmark_bars) < 2:
        return []
    grouped: list[list[tuple[date, float]]] = []
    current_iso: tuple[int, int] | None = None
    for bar in benchmark_bars:
        iso = (bar[0].isocalendar().year, bar[0].isocalendar().week)
        if iso != current_iso:
            grouped.append([bar])
            current_iso = iso
        else:
            grouped[-1].append(bar)

    weeks: list[_TradingWeek] = []
    for index in range(1, len(grouped)):
        prev_last_date, prev_last_close = grouped[index - 1][-1]
        week_bars = grouped[index]
        week_start = week_bars[0][0]
        week_end, week_end_close = week_bars[-1]
        benchmark_return = _round_rate(week_end_close / prev_last_close - 1) if prev_last_close > 0 else None
        weeks.append(
            _TradingWeek(
                week_key=f"{week_start.isoformat()}..{week_end.isoformat()}",
                week_start=week_start,
                week_end=week_end,
                base_date=prev_last_date,
                snapshot_cutoff=week_start - timedelta(days=1),
                trading_days=len(week_bars),
                benchmark_return=benchmark_return,
            )
        )
    return weeks


def _load_stock_series(db: Session, stock_ids: Iterable[int], start_date: date, end_date: date) -> dict[int, _CloseSeries]:
    ids = set(stock_ids)
    if not ids:
        return {}
    rows = db.execute(
        select(StockDailyBar.stock_id, StockDailyBar.trade_date, StockDailyBar.close, StockDailyBar.source, StockDailyBar.id)
        .where(
            StockDailyBar.stock_id.in_(ids),
            StockDailyBar.adj == "qfq",
            StockDailyBar.trade_date >= start_date - timedelta(days=MAX_SUSPENSION_LOOKBACK_DAYS),
            StockDailyBar.trade_date <= end_date,
        )
        .order_by(StockDailyBar.stock_id.asc(), StockDailyBar.trade_date.asc(), StockDailyBar.id.asc())
    ).all()
    per_stock: dict[int, dict[date, tuple[float, bool]]] = defaultdict(dict)
    for stock_id, trade_date, close, source, _ in rows:
        if close is None or close <= 0:
            continue
        is_tushare = source == "tushare"
        existing = per_stock[stock_id].get(trade_date)
        if existing is None or is_tushare or not existing[1]:
            per_stock[stock_id][trade_date] = (float(close), is_tushare)
    return {
        stock_id: _CloseSeries(sorted((d, c) for d, (c, _) in day_map.items()))
        for stock_id, day_map in per_stock.items()
    }


def _select_active_snapshot(
    snapshots: list[StockTrendSnapshot],
    *,
    week_start: date,
    validity_days: int,
) -> StockTrendSnapshot | None:
    """选取该周首交易日前生效、且在有效期内的最新快照。"""
    earliest = week_start - timedelta(days=validity_days)
    best: StockTrendSnapshot | None = None
    for snap in snapshots:
        if snap.research_date >= week_start:
            break
        if snap.research_date < earliest:
            continue
        if snap.market_data_date is not None and snap.market_data_date >= week_start:
            continue
        if str(snap.trend_level or "").strip().upper() not in TREND_LEVEL_ORDER:
            continue
        best = snap
    return best


def _select_post_week_level(snapshots: list[StockTrendSnapshot], *, post_cutoff: date) -> str | None:
    """读取截至下周开盘前（含周末与短假调级）的最新等级，便于对照是否调级。"""
    latest_level: str | None = None
    for snap in snapshots:
        if snap.research_date > post_cutoff:
            break
        level = str(snap.trend_level or "").strip().upper()
        if level in TREND_LEVEL_ORDER:
            latest_level = level
    return latest_level


def _build_week_result(
    week: _TradingWeek,
    snapshots_by_stock: dict[int, list[StockTrendSnapshot]],
    stocks_by_id: dict[int, Stock],
    pool_status_by_stock: dict[int, str],
    series_by_stock: dict[int, _CloseSeries],
    *,
    validity_days: int,
    post_cutoff: date,
) -> dict:
    items: list[dict] = []
    returns_by_level: dict[str, list[float]] = {level: [] for level in TREND_LEVELS}
    up_by_level: dict[str, int] = {level: 0 for level in TREND_LEVELS}
    beat_by_level: dict[str, int] = {level: 0 for level in TREND_LEVELS}
    high_returns: list[float] = []
    low_returns: list[float] = []
    excluded_missing_bar = 0

    for stock_id, snaps in snapshots_by_stock.items():
        snap = _select_active_snapshot(snaps, week_start=week.week_start, validity_days=validity_days)
        if snap is None:
            continue
        series = series_by_stock.get(stock_id)
        if series is None or series.latest_date is None or series.latest_date < week.week_end:
            excluded_missing_bar += 1
            continue
        base_close = series.close_on_or_before(week.base_date)
        end_close = series.close_on_or_before(week.week_end)
        if base_close is None or end_close is None:
            excluded_missing_bar += 1
            continue

        weekly_return = round(end_close / base_close - 1, 6)
        excess_return = _diff_or_none(weekly_return, week.benchmark_return)
        level = str(snap.trend_level).strip().upper()
        stock = stocks_by_id.get(stock_id)
        next_level = _select_post_week_level(snaps, post_cutoff=post_cutoff)

        returns_by_level[level].append(weekly_return)
        if weekly_return > 0:
            up_by_level[level] += 1
        if excess_return is not None and excess_return > 0:
            beat_by_level[level] += 1
        if level in HIGH_LEVELS:
            high_returns.append(weekly_return)
        elif level in LOW_LEVELS:
            low_returns.append(weekly_return)

        items.append(
            {
                "stock_id": stock_id,
                "stock_code": stock.stock_code if stock else str(stock_id),
                "stock_name": stock.stock_name if stock else str(stock_id),
                "pool_status": pool_status_by_stock.get(stock_id),
                "suggested_group": snap.suggested_group,
                "main_track": snap.main_track,
                "trend_level": level,
                "next_trend_level": next_level,
                "research_date": snap.research_date,
                "stock_stage": snap.stock_stage,
                "company_position": snap.company_position,
                "weekly_return": weekly_return,
                "excess_return": excess_return,
                "core_logic": snap.core_logic,
                "primary_risk": snap.primary_risk,
                "report_id": snap.report_id,
            }
        )

    items.sort(key=lambda row: (TREND_LEVEL_ORDER[row["trend_level"]], row["weekly_return"]))
    groups = []
    for level in TREND_LEVELS:
        vals = returns_by_level[level]
        mean_ret = _mean_or_none(vals)
        median_ret = _median_or_none(vals)
        groups.append(
            {
                "level": level,
                "count": len(vals),
                "mean_return": mean_ret,
                "median_return": median_ret,
                "excess_mean": _diff_or_none(mean_ret, week.benchmark_return),
                "excess_median": _diff_or_none(median_ret, week.benchmark_return),
                "up_count": up_by_level[level],
                "beat_benchmark_count": beat_by_level[level],
            }
        )

    high_mean = _mean_or_none(high_returns)
    low_mean = _mean_or_none(low_returns)
    high_median = _median_or_none(high_returns)
    low_median = _median_or_none(low_returns)

    return {
        "week_key": week.week_key,
        "week_start": week.week_start,
        "week_end": week.week_end,
        "base_date": week.base_date,
        "snapshot_cutoff": week.snapshot_cutoff,
        "trading_days": week.trading_days,
        "benchmark_return": week.benchmark_return,
        "total_stocks": len(items),
        "excluded_missing_bar_count": excluded_missing_bar,
        "high_mean_return": high_mean,
        "low_mean_return": low_mean,
        "spread_mean": _diff_or_none(high_mean, low_mean),
        "high_median_return": high_median,
        "low_median_return": low_median,
        "spread_median": _diff_or_none(high_median, low_median),
        "groups": groups,
        "items": items,
    }


def _compound_series(rates: list[float | None]) -> tuple[list[float | None], float | None]:
    """按周复利累计；某周无样本时沿用前值保持折线连续，全程无样本返回 None。"""
    acc = 1.0
    started = False
    series: list[float | None] = []
    for rate in rates:
        if rate is not None:
            acc *= 1.0 + rate
            started = True
        series.append(_round_rate(acc - 1.0) if started else None)
    return series, (_round_rate(acc - 1.0) if started else None)


def _build_summary(week_results: list[dict]) -> dict:
    if not week_results:
        return {
            "weeks_count": 0,
            "avg_weekly_stocks": 0.0,
            "total_samples": 0,
            "benchmark_cumulative_return": None,
            "high_matched_benchmark_return": None,
            "high_weeks_count": 0,
            "high_cumulative_mean": None,
            "low_cumulative_mean": None,
            "spread_cumulative_mean": None,
            "excess_high_cumulative_mean": None,
            "high_cumulative_median": None,
            "low_cumulative_median": None,
            "spread_cumulative_median": None,
            "excess_high_cumulative_median": None,
            "positive_spread_weeks_mean": 0,
            "positive_spread_weeks_median": 0,
            "valid_spread_weeks": 0,
            "levels": [
                {
                    "level": level,
                    "weeks_with_data": 0,
                    "total_samples": 0,
                    "cumulative_mean": None,
                    "cumulative_median": None,
                    "excess_cumulative_mean": None,
                    "excess_cumulative_median": None,
                    "avg_weekly_excess_mean": None,
                    "avg_weekly_excess_median": None,
                    "up_rate": None,
                    "beat_benchmark_rate": None,
                }
                for level in TREND_LEVELS
            ],
            "cumulative_series": {
                "week_keys": [],
                "benchmark": [],
                "mean_by_level": {level: [] for level in TREND_LEVELS},
                "median_by_level": {level: [] for level in TREND_LEVELS},
            },
        }

    bench_series, bench_cum = _compound_series([w["benchmark_return"] for w in week_results])
    _, high_cum_mean = _compound_series([w["high_mean_return"] for w in week_results])
    _, low_cum_mean = _compound_series([w["low_mean_return"] for w in week_results])
    _, high_cum_median = _compound_series([w["high_median_return"] for w in week_results])
    _, low_cum_median = _compound_series([w["low_median_return"] for w in week_results])
    _, high_matched_bench = _compound_series(
        [w["benchmark_return"] if w["high_mean_return"] is not None else None for w in week_results]
    )
    high_weeks_count = sum(1 for w in week_results if w["high_mean_return"] is not None)
    # 累计高低价差严格只对强弱两组同时有样本的共同交易周复利，避免跨不同周数相减
    _, shared_high_mean = _compound_series(
        [w["high_mean_return"] if w["spread_mean"] is not None else None for w in week_results]
    )
    _, shared_low_mean = _compound_series(
        [w["low_mean_return"] if w["spread_mean"] is not None else None for w in week_results]
    )
    _, shared_high_median = _compound_series(
        [w["high_median_return"] if w["spread_median"] is not None else None for w in week_results]
    )
    _, shared_low_median = _compound_series(
        [w["low_median_return"] if w["spread_median"] is not None else None for w in week_results]
    )

    valid_spread_weeks = sum(1 for w in week_results if w["spread_mean"] is not None)
    pos_spread_mean = sum(1 for w in week_results if w["spread_mean"] is not None and w["spread_mean"] > 0)
    pos_spread_median = sum(1 for w in week_results if w["spread_median"] is not None and w["spread_median"] > 0)

    mean_series_by_level: dict[str, list[float | None]] = {}
    median_series_by_level: dict[str, list[float | None]] = {}
    level_rows: list[dict] = []

    for idx, level in enumerate(TREND_LEVELS):
        g_list = [w["groups"][idx] for w in week_results]
        mean_series, cum_mean = _compound_series([g["mean_return"] for g in g_list])
        median_series, cum_median = _compound_series([g["median_return"] for g in g_list])
        _, level_matched_bench = _compound_series(
            [w["benchmark_return"] if g["count"] > 0 else None for w, g in zip(week_results, g_list)]
        )
        mean_series_by_level[level] = mean_series
        median_series_by_level[level] = median_series

        weeks_with_data = sum(1 for g in g_list if g["count"] > 0)
        total_samples = sum(g["count"] for g in g_list)
        total_up = sum(g["up_count"] for g in g_list)
        total_beat = sum(g["beat_benchmark_count"] for g in g_list)
        beat_denom = sum(g["count"] for w, g in zip(week_results, g_list) if w["benchmark_return"] is not None)
        weekly_excess_means = [g["excess_mean"] for g in g_list if g["excess_mean"] is not None]
        weekly_excess_medians = [g["excess_median"] for g in g_list if g["excess_median"] is not None]

        level_rows.append(
            {
                "level": level,
                "weeks_with_data": weeks_with_data,
                "total_samples": total_samples,
                "cumulative_mean": cum_mean,
                "cumulative_median": cum_median,
                "excess_cumulative_mean": _diff_or_none(cum_mean, level_matched_bench),
                "excess_cumulative_median": _diff_or_none(cum_median, level_matched_bench),
                "avg_weekly_excess_mean": _mean_or_none(weekly_excess_means),
                "avg_weekly_excess_median": _mean_or_none(weekly_excess_medians),
                "up_rate": _round_rate(total_up / total_samples) if total_samples > 0 else None,
                "beat_benchmark_rate": _round_rate(total_beat / beat_denom) if beat_denom > 0 else None,
            }
        )

    total_samples = sum(w["total_stocks"] for w in week_results)
    return {
        "weeks_count": len(week_results),
        "avg_weekly_stocks": round(total_samples / len(week_results), 1),
        "total_samples": total_samples,
        "benchmark_cumulative_return": bench_cum,
        "high_matched_benchmark_return": high_matched_bench,
        "high_weeks_count": high_weeks_count,
        "high_cumulative_mean": high_cum_mean,
        "low_cumulative_mean": low_cum_mean,
        "spread_cumulative_mean": _diff_or_none(shared_high_mean, shared_low_mean),
        "excess_high_cumulative_mean": _diff_or_none(high_cum_mean, high_matched_bench),
        "high_cumulative_median": high_cum_median,
        "low_cumulative_median": low_cum_median,
        "spread_cumulative_median": _diff_or_none(shared_high_median, shared_low_median),
        "excess_high_cumulative_median": _diff_or_none(high_cum_median, high_matched_bench),
        "positive_spread_weeks_mean": pos_spread_mean,
        "positive_spread_weeks_median": pos_spread_median,
        "valid_spread_weeks": valid_spread_weeks,
        "levels": level_rows,
        "cumulative_series": {
            "week_keys": [w["week_key"] for w in week_results],
            "benchmark": bench_series,
            "mean_by_level": mean_series_by_level,
            "median_by_level": median_series_by_level,
        },
    }


def evaluate_trend_levels(
    db: Session,
    *,
    researcher_code: str | None = None,
    weeks: int = DEFAULT_WEEKS,
    validity_days: int = DEFAULT_VALIDITY_DAYS,
) -> dict:
    """按交易周聚合 T0–T5 收益表现，供「知识库 -> 效果评测」消费。"""
    clean_code = str(researcher_code or "").strip() or None
    researcher_options, researchers_by_code = _load_researcher_options(db)
    selected_profile = researchers_by_code.get(clean_code) if clean_code else None
    researcher_updated_at: datetime | None = selected_profile.updated_at if selected_profile else None

    stmt = select(StockTrendSnapshot).order_by(
        StockTrendSnapshot.stock_id.asc(),
        StockTrendSnapshot.research_date.asc(),
        StockTrendSnapshot.id.asc(),
    )
    if clean_code is not None:
        stmt = stmt.where(StockTrendSnapshot.researcher_code == clean_code)
    snapshots = list(db.scalars(stmt))

    base_meta = {
        "researcher_code": clean_code,
        "researcher_name": selected_profile.display_name if selected_profile else (clean_code or "全部趋势研究员"),
        "researcher_updated_at": researcher_updated_at,
        "benchmark_code": BENCHMARK_CODE,
        "validity_days": validity_days,
        "requested_weeks": weeks,
        "researcher_options": researcher_options,
    }

    if not snapshots:
        return {**base_meta, "summary": _build_summary([]), "weeks": []}

    snapshots_by_stock: dict[int, list[StockTrendSnapshot]] = defaultdict(list)
    for snap in snapshots:
        snapshots_by_stock[snap.stock_id].append(snap)

    stock_ids = list(snapshots_by_stock.keys())
    stocks_by_id = {
        stock.id: stock
        for stock in db.scalars(select(Stock).where(Stock.id.in_(stock_ids)))
    }
    pool_status_by_stock = {
        item.stock_id: item.status
        for item in db.scalars(
            select(StockPoolItem)
            .where(StockPoolItem.stock_id.in_(stock_ids))
            .order_by(StockPoolItem.updated_at.asc(), StockPoolItem.id.asc())
        )
    }
    # 归档视为软删除，排除标的池或主数据已归档/停用的标的
    active_snapshots_by_stock = {
        sid: snaps
        for sid, snaps in snapshots_by_stock.items()
        if pool_status_by_stock.get(sid) not in EXCLUDED_STOCK_STATUSES
        and (stocks_by_id.get(sid) is None or stocks_by_id[sid].status not in EXCLUDED_STOCK_STATUSES)
    }
    if not active_snapshots_by_stock:
        return {**base_meta, "summary": _build_summary([]), "weeks": []}

    benchmark_bars = _load_benchmark_bars(db)
    all_weeks = _build_trading_weeks(benchmark_bars)
    if not all_weeks:
        return {**base_meta, "summary": _build_summary([]), "weeks": []}

    earliest_snap_date = min(snaps[0].research_date for snaps in active_snapshots_by_stock.values())
    candidate_weeks = [w for w in all_weeks if w.snapshot_cutoff >= earliest_snap_date]
    if not candidate_weeks:
        return {**base_meta, "summary": _build_summary([]), "weeks": []}

    # 只加载活跃标的覆盖区间所需的个股前复权日线
    min_base_date = candidate_weeks[0].base_date
    max_end_date = candidate_weeks[-1].week_end
    series_by_stock = _load_stock_series(db, active_snapshots_by_stock.keys(), min_base_date, max_end_date)

    evaluated: list[dict] = []
    for idx, week in enumerate(candidate_weeks):
        post_cutoff = (
            candidate_weeks[idx + 1].snapshot_cutoff
            if idx + 1 < len(candidate_weeks)
            else week.week_end + timedelta(days=3)
        )
        row = _build_week_result(
            week,
            active_snapshots_by_stock,
            stocks_by_id,
            pool_status_by_stock,
            series_by_stock,
            validity_days=validity_days,
            post_cutoff=post_cutoff,
        )
        if row["total_stocks"] > 0:
            evaluated.append(row)

    sliced = evaluated[-weeks:] if weeks > 0 else evaluated
    return {
        **base_meta,
        "summary": _build_summary(sliced),
        "weeks": sliced,
    }
