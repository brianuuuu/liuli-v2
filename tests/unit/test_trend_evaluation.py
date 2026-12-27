from datetime import date, timedelta

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from invest_assistant.bootstrap.database import Base
from invest_assistant.modules.basic.report_library.models import Report
from invest_assistant.modules.basic.stock_master.models import Stock
from invest_assistant.modules.knowledge_base.models import KnowledgeResearcher
from invest_assistant.modules.stock_analysis.models import (
    MarketIndexDailyBar,
    StockDailyBar,
    StockPoolItem,
    StockTrendSnapshot,
)
from invest_assistant.modules.stock_analysis.schemas import TrendEvaluationRead
from invest_assistant.modules.stock_analysis.trend_evaluation import (
    BENCHMARK_CODE,
    evaluate_trend_levels,
)
from invest_assistant.modules.track_discovery.models import Track


def _memory_session() -> Session:
    """独立内存库会话：只建空表，不碰任何本地数据库文件。"""
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(
        bind=engine,
        tables=[
            Stock.__table__,
            Track.__table__,
            Report.__table__,
            KnowledgeResearcher.__table__,
            MarketIndexDailyBar.__table__,
            StockDailyBar.__table__,
            StockPoolItem.__table__,
            StockTrendSnapshot.__table__,
        ],
    )
    return Session(bind=engine)


def _add_index_week(db: Session, monday: date, closes: list[float]) -> None:
    for offset, close in enumerate(closes):
        day = monday + timedelta(days=offset)
        db.add(
            MarketIndexDailyBar(
                code=BENCHMARK_CODE,
                name="沪深300",
                trade_date=day,
                open=close,
                high=close,
                low=close,
                close=close,
                source="tushare",
            )
        )


def _add_stock_bars(db: Session, stock_id: int, points: list[tuple[date, float]]) -> None:
    for day, close in points:
        db.add(
            StockDailyBar(
                stock_id=stock_id,
                ts_code=f"{stock_id:06d}.SZ",
                trade_date=day,
                open=close,
                high=close,
                low=close,
                close=close,
                source="tushare",
                adj="qfq",
            )
        )


def test_trend_evaluation_point_in_time_and_4week_expiry():
    with _memory_session() as db:
        db.add(
            KnowledgeResearcher(
                researcher_code="trend_001",
                display_name="趋势投资者",
                profile_path="external/researchers/trend_001/profile.md",
                status="active",
            )
        )
        s_t0 = Stock(stock_code="300866", stock_name="安克创新", market="SZ", status="active")
        s_t4 = Stock(stock_code="002364", stock_name="中恒电气", market="SZ", status="active")
        s_watch = Stock(stock_code="688708", stock_name="佳驰科技", market="SH", status="active")
        s_archived = Stock(stock_code="300999", stock_name="已归档测试", market="SZ", status="active")
        db.add_all([s_t0, s_t4, s_watch, s_archived])
        db.flush()

        # 标的池分组：重点 / 候选 / 观察正常纳入；归档（软删除）必须彻底排除
        db.add_all(
            [
                StockPoolItem(stock_id=s_t0.id, status="focused"),
                StockPoolItem(stock_id=s_t4.id, status="candidate"),
                StockPoolItem(stock_id=s_watch.id, status="watching"),
                StockPoolItem(stock_id=s_archived.id, status="archived"),
            ]
        )

        # 准备 6 个自然周：W0 (11-16) 作期初基点，W1..W5 为待评测交易周
        mondays = [date(2026, 11, 16) + timedelta(weeks=i) for i in range(6)]
        hs300_week_ends = [4000.0, 4040.0, 4000.0, 4040.0, 4000.0, 3920.0]
        for monday, end_close in zip(mondays, hs300_week_ends):
            _add_index_week(db, monday, [end_close, end_close, end_close, end_close, end_close])

        # 每周五收盘价：安克稳定走强，中恒走弱，佳驰微跌，已归档标的剧烈波动（不应污染结果）
        fridays = [m + timedelta(days=4) for m in mondays]
        _add_stock_bars(db, s_t0.id, list(zip(fridays, [100.0, 110.0, 115.5, 121.275, 127.33875, 133.7056875])))
        _add_stock_bars(db, s_t4.id, list(zip(fridays, [100.0, 95.0, 90.25, 85.7375, 81.450625, 77.37809375])))
        _add_stock_bars(db, s_watch.id, list(zip(fridays, [50.0, 49.0, 48.02, 47.0596, 46.1184, 45.1960])))
        _add_stock_bars(db, s_archived.id, list(zip(fridays, [10.0, 20.0, 5.0, 20.0, 5.0, 20.0])))

        # W1 前周日（11-22）出报告：应立刻作用于 W1 (11-23~11-27)，并覆盖 W1..W4，在 W5 (12-21) 自动过期
        db.add(
            StockTrendSnapshot(
                stock_id=s_t0.id,
                research_date=date(2026, 11, 22),
                market_data_date=date(2026, 11, 20),
                researcher_code="trend_001",
                trend_level="T0",
                suggested_group="focused",
                stock_stage="主升初期",
                core_logic="测试龙头逻辑",
            )
        )
        # 已归档标的有有效快照，仍须因软删除被排除
        db.add(
            StockTrendSnapshot(
                stock_id=s_archived.id,
                research_date=date(2026, 11, 22),
                market_data_date=date(2026, 11, 20),
                researcher_code="trend_001",
                trend_level="T0",
            )
        )
        # 同日修订：中恒先 T3 后修订为 T4，应取后者
        db.add(
            StockTrendSnapshot(
                stock_id=s_t4.id,
                research_date=date(2026, 11, 20),
                researcher_code="trend_001",
                trend_level="T3",
            )
        )
        db.add(
            StockTrendSnapshot(
                stock_id=s_t4.id,
                research_date=date(2026, 11, 20),
                researcher_code="trend_001",
                trend_level="T4",
                suggested_group="watching",
                stock_stage="破位",
            )
        )
        # 佳驰在 W1 周中（11-25）打 T5：绝不能前视进入 W1，只在 W2 起生效
        db.add(
            StockTrendSnapshot(
                stock_id=s_watch.id,
                research_date=date(2026, 11, 25),
                researcher_code="trend_001",
                trend_level="T5",
                suggested_group="watching",
            )
        )
        # W5 前仅安克更新了新快照（降为 T1），中恒和佳驰未更新 -> W5 时中恒超过 28 天过期，佳驰仍在 28 天内
        db.add(
            StockTrendSnapshot(
                stock_id=s_t0.id,
                research_date=date(2026, 12, 19),
                market_data_date=date(2026, 12, 18),
                researcher_code="trend_001",
                trend_level="T1",
                suggested_group="focused",
            )
        )
        db.commit()

        result = evaluate_trend_levels(db, researcher_code="trend_001", weeks=8, validity_days=28)
        TrendEvaluationRead.model_validate(result)
        assert result["researcher_name"] == "趋势投资者"
        assert len(result["weeks"]) == 5

        w1, w2, w3, w4, w5 = result["weeks"]
        # W1 (11-23~11-27)：周日报告生效，周中 11-25 的佳驰不前视，已归档标的 300999 不纳入
        assert w1["week_start"] == date(2026, 11, 23)
        assert w1["total_stocks"] == 2
        assert {item["stock_code"]: item["trend_level"] for item in w1["items"]} == {
            "300866": "T0",
            "002364": "T4",
        }
        w1_by_code = {item["stock_code"]: item for item in w1["items"]}
        assert w1_by_code["300866"]["pool_status"] == "focused"
        assert w1_by_code["300866"]["suggested_group"] == "focused"
        assert w1_by_code["002364"]["pool_status"] == "candidate"
        assert w1_by_code["002364"]["suggested_group"] == "watching"
        assert w1["high_mean_return"] == 0.1
        assert w1["low_mean_return"] == -0.05
        assert w1["spread_mean"] == 0.15

        # W2：观察组佳驰开始进入 T5，已归档标的始终不出现，且研究员快照计数同步剔除归档
        assert w2["total_stocks"] == 3
        assert {item["stock_code"]: item["trend_level"] for item in w2["items"]}["688708"] == "T5"
        assert all(item["stock_code"] != "300999" for week in result["weeks"] for item in week["items"])
        assert result["researcher_options"][0]["snapshot_count"] == 5

        # W4 周末安克被调成 T1 -> W4 的 next_trend_level 应反映 T1
        w4_anke = next(item for item in w4["items"] if item["stock_code"] == "300866")
        assert w4_anke["trend_level"] == "T0"
        assert w4_anke["next_trend_level"] == "T1"

        # W5 (12-21)：中恒 11-20 快照距 12-21 已 31 天（>28天）过期被排除；安克新快照 T1 与佳驰 11-25 (26天) 均有效
        assert {item["stock_code"]: item["trend_level"] for item in w5["items"]} == {
            "300866": "T1",
            "688708": "T5",
        }
        assert result["summary"]["positive_spread_weeks_mean"] == 5
        assert result["summary"]["valid_spread_weeks"] == 5


def test_trend_evaluation_market_data_guard_and_missing_bars():
    with _memory_session() as db:
        s1 = Stock(stock_code="600519", stock_name="贵州茅台", market="SH", status="active")
        s2 = Stock(stock_code="000001", stock_name="平安银行", market="SZ", status="active")
        s3 = Stock(stock_code="000002", stock_name="万科A", market="SZ", status="active")
        db.add_all([s1, s2, s3])
        db.flush()

        _add_index_week(db, date(2026, 12, 14), [4000.0] * 5)
        _add_index_week(db, date(2026, 12, 21), [3920.0] * 5)
        _add_stock_bars(db, s1.id, [(date(2026, 12, 18), 100.0), (date(2026, 12, 25), 105.0)])
        # s2 缺少期末日线（只同步到 12-18）
        _add_stock_bars(db, s2.id, [(date(2026, 12, 18), 10.0)])
        _add_stock_bars(db, s3.id, [(date(2026, 12, 18), 10.0), (date(2026, 12, 25), 12.0)])

        db.add(StockTrendSnapshot(stock_id=s1.id, research_date=date(2026, 12, 18), researcher_code="trend_001", trend_level="T0"))
        db.add(StockTrendSnapshot(stock_id=s2.id, research_date=date(2026, 12, 18), researcher_code="trend_001", trend_level="T0"))
        # s3 的 research_date 虽写 12-19，但 market_data_date 为 12-23（周内未来行情），须拦截
        db.add(
            StockTrendSnapshot(
                stock_id=s3.id,
                research_date=date(2026, 12, 19),
                market_data_date=date(2026, 12, 23),
                researcher_code="trend_001",
                trend_level="T0",
            )
        )
        db.commit()

        result = evaluate_trend_levels(db, researcher_code="trend_001", weeks=4, validity_days=28)
        assert len(result["weeks"]) == 1
        week = result["weeks"][0]
        assert week["total_stocks"] == 1
        assert week["excluded_missing_bar_count"] == 1
        assert week["items"][0]["stock_code"] == "600519"
        assert week["items"][0]["weekly_return"] == 0.05
        assert week["items"][0]["excess_return"] == 0.07


def test_trend_evaluation_empty_and_median_vs_mean():
    with _memory_session() as db:
        empty = evaluate_trend_levels(db, researcher_code="trend_001")
        TrendEvaluationRead.model_validate(empty)
        assert empty["weeks"] == []
        assert empty["summary"]["weeks_count"] == 0

        stocks = [Stock(stock_code=f"30000{i}", stock_name=f"测试{i}", market="SZ", status="active") for i in range(3)]
        db.add_all(stocks)
        db.flush()

        _add_index_week(db, date(2026, 12, 14), [4000.0] * 5)
        _add_index_week(db, date(2026, 12, 21), [4000.0] * 5)
        # 3 只 T1 收益分别为 -2%、0%、+32% -> 均值 +10%，中位数 0%
        for stock, end_px in zip(stocks, [98.0, 100.0, 132.0]):
            _add_stock_bars(db, stock.id, [(date(2026, 12, 18), 100.0), (date(2026, 12, 25), end_px)])
            db.add(StockTrendSnapshot(stock_id=stock.id, research_date=date(2026, 12, 18), researcher_code="trend_001", trend_level="T1"))
        db.commit()

        result = evaluate_trend_levels(db, researcher_code="trend_001", weeks=4)
        t1 = next(g for g in result["weeks"][0]["groups"] if g["level"] == "T1")
        assert t1["count"] == 3
        assert t1["mean_return"] == 0.1
        assert t1["median_return"] == 0.0


def test_trend_evaluation_researcher_filter_and_options():
    with _memory_session() as db:
        db.add_all(
            [
                KnowledgeResearcher(
                    researcher_code="trend_001",
                    display_name="趋势投资者",
                    profile_path="external/researchers/trend_001/profile.md",
                    status="active",
                ),
                KnowledgeResearcher(
                    researcher_code="trend_002",
                    display_name="趋势增强版",
                    profile_path="external/researchers/trend_002/profile.md",
                    status="active",
                ),
            ]
        )
        stock = Stock(stock_code="301080", stock_name="百普赛斯", market="SZ", status="active")
        db.add(stock)
        db.flush()

        _add_index_week(db, date(2026, 12, 14), [4000.0] * 5)
        _add_index_week(db, date(2026, 12, 21), [4000.0] * 5)
        _add_stock_bars(db, stock.id, [(date(2026, 12, 18), 80.0), (date(2026, 12, 25), 96.0)])
        db.add(StockTrendSnapshot(stock_id=stock.id, research_date=date(2026, 12, 18), researcher_code="trend_001", trend_level="T1"))
        db.add(StockTrendSnapshot(stock_id=stock.id, research_date=date(2026, 12, 18), researcher_code="trend_002", trend_level="T0"))
        db.commit()

        r1 = evaluate_trend_levels(db, researcher_code="trend_001", weeks=4)
        r2 = evaluate_trend_levels(db, researcher_code="trend_002", weeks=4)
        assert [o["researcher_code"] for o in r1["researcher_options"]] == ["trend_001", "trend_002"]
        assert r1["weeks"][0]["items"][0]["trend_level"] == "T1"
        assert r2["weeks"][0]["items"][0]["trend_level"] == "T0"


def test_trend_evaluation_partial_week_matched_benchmark_excess():
    with _memory_session() as db:
        s_t0 = Stock(stock_code="300866", stock_name="安克创新", market="SZ", status="active")
        s_t5 = Stock(stock_code="600055", stock_name="万东医疗", market="SH", status="active")
        db.add_all([s_t0, s_t5])
        db.flush()

        # W0 基点 100 -> W1 沪深300 +10% -> W2 沪深300 0%
        _add_index_week(db, date(2026, 12, 7), [100.0] * 5)
        _add_index_week(db, date(2026, 12, 14), [110.0] * 5)
        _add_index_week(db, date(2026, 12, 21), [110.0] * 5)
        _add_stock_bars(db, s_t0.id, [(date(2026, 12, 11), 100.0), (date(2026, 12, 18), 110.0), (date(2026, 12, 25), 110.0)])
        _add_stock_bars(db, s_t5.id, [(date(2026, 12, 11), 100.0), (date(2026, 12, 18), 100.0), (date(2026, 12, 25), 105.0)])

        # T0 覆盖 W1+W2；T5 仅在 W2 生效（W2 涨 +5%，W2 沪深300 为 0%）
        db.add(StockTrendSnapshot(stock_id=s_t0.id, research_date=date(2026, 12, 12), researcher_code="trend_001", trend_level="T0"))
        db.add(StockTrendSnapshot(stock_id=s_t5.id, research_date=date(2026, 12, 19), researcher_code="trend_001", trend_level="T5"))
        db.commit()

        result = evaluate_trend_levels(db, researcher_code="trend_001", weeks=4)
        t5_row = next(row for row in result["summary"]["levels"] if row["level"] == "T5")
        # T5 只在 W2 有样本，其超额应对齐 W2 沪深300 (0%) -> +5%，而不是减两周沪深300 (+10%) 变成 -5%
        assert t5_row["cumulative_mean"] == 0.05
        assert t5_row["excess_cumulative_mean"] == 0.05
        assert t5_row["avg_weekly_excess_mean"] == 0.05
        # 累计高低价差仅在强弱双方都有样本的 W2 复利计算：W2 T0=0% vs W2 T5=+5% -> -5%
        assert result["summary"]["spread_cumulative_mean"] == -0.05
        assert result["summary"]["high_matched_benchmark_return"] == 0.1
        assert result["summary"]["high_weeks_count"] == 2


def test_trend_evaluation_t2_counts_as_high_group():
    with _memory_session() as db:
        s_t2 = Stock(stock_code="600036", stock_name="招商银行", market="SH", status="active")
        s_t4 = Stock(stock_code="603160", stock_name="汇顶科技", market="SH", status="active")
        db.add_all([s_t2, s_t4])
        db.flush()

        _add_index_week(db, date(2026, 12, 14), [4000.0] * 5)
        _add_index_week(db, date(2026, 12, 21), [3960.0] * 5)
        _add_stock_bars(db, s_t2.id, [(date(2026, 12, 18), 40.0), (date(2026, 12, 25), 42.0)])
        _add_stock_bars(db, s_t4.id, [(date(2026, 12, 18), 50.0), (date(2026, 12, 25), 45.0)])
        db.add(StockTrendSnapshot(stock_id=s_t2.id, research_date=date(2026, 12, 18), researcher_code="trend_001", trend_level="T2"))
        db.add(StockTrendSnapshot(stock_id=s_t4.id, research_date=date(2026, 12, 18), researcher_code="trend_001", trend_level="T4"))
        db.commit()

        result = evaluate_trend_levels(db, researcher_code="trend_001", weeks=4)
        TrendEvaluationRead.model_validate(result)
        week = result["weeks"][0]
        assert week["high_mean_return"] == 0.05
        assert week["low_mean_return"] == -0.1
        assert week["spread_mean"] == 0.15
        assert result["summary"]["positive_spread_weeks_mean"] == 1
        assert result["summary"]["valid_spread_weeks"] == 1
