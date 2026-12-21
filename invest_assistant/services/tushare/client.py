from datetime import date, datetime
import math

from invest_assistant.bootstrap.config import get_settings
from invest_assistant.bootstrap.database import SessionLocal
from invest_assistant.modules.basic.system_config.models import SystemConfig

TUSHARE_TOKEN_CONFIG_KEYS = ("tushare-token", "tushare_token", "TUSHARE_TOKEN")


def get_tushare_token() -> str:
    db = SessionLocal()
    try:
        for config_key in TUSHARE_TOKEN_CONFIG_KEYS:
            config = db.query(SystemConfig).filter(SystemConfig.config_key == config_key).one_or_none()
            if config is not None and config.enabled and config.config_value.strip():
                return config.config_value.strip()
    finally:
        db.close()
    return get_settings().tushare_token.strip()


def fetch_a_stock_basic_rows() -> list[dict]:
    token = get_tushare_token()
    if not token:
        raise RuntimeError("tushare token is not configured")

    try:
        import tushare as ts
    except Exception as exc:
        raise RuntimeError(f"tushare is unavailable: {exc}") from exc

    try:
        ts.set_token(token)
        pro = ts.pro_api(token)
        df = pro.stock_basic(exchange="", list_status="L", fields="ts_code,symbol,name")
    except Exception as exc:
        raise RuntimeError(f"failed to fetch A-share stock list from Tushare: {exc}") from exc

    required_columns = {"ts_code", "name"}
    missing_columns = required_columns - set(df.columns)
    if missing_columns:
        raise RuntimeError(f"Tushare stock list missing columns: {', '.join(sorted(missing_columns))}")
    return [dict(row) for _, row in df.iterrows()]


class _DailyBarApi:
    """让 pro_bar 继续计算复权和均线，同时保留本次 daily 的原始日线。"""

    def __init__(self, pro, adj: str):
        self._pro = pro
        self._adj = adj
        self.daily_dates: set[str] = set()
        self.raw_rows: list[dict] = []
        self.invalid_factor_dates: set[str] = set()

    def daily(self, **kwargs):
        frame = self._pro.daily(**kwargs)
        # HTTP 错误时 SDK 可能返回无列空表，抛错交给 pro_bar 重试。正常空行情保留日期列。
        if frame is None or "trade_date" not in frame:
            raise RuntimeError("invalid Tushare daily response: missing trade_date")
        self.daily_dates = set(frame["trade_date"])
        if self._adj == "qfq":
            self.raw_rows = frame.to_dict("records")
        return frame

    def adj_factor(self, **kwargs):
        import pandas as pd

        if not self.daily_dates:
            return pd.DataFrame(columns=["ts_code", "trade_date", "adj_factor"])
        # 历史区间只取所需日线，pro_bar 仍以最新复权因子为基准。
        if self.raw_rows:
            kwargs["end_date"] = date.today().strftime("%Y%m%d")
        frame = self._pro.adj_factor(**kwargs)
        # 与 daily 一致：HTTP 429/502 时 SDK 返回无列空表，抛错交给 pro_bar 重试。
        if frame is None or "trade_date" not in frame:
            raise RuntimeError("invalid Tushare adj_factor response: missing trade_date")
        factors = pd.DataFrame(frame, columns=["ts_code", "trade_date", "adj_factor"])

        # 历史区间只依赖实际日线和最新基准，不因中间无关日期的因子缺损而失败。
        factors["trade_date"] = factors["trade_date"].astype(str)
        required = self.daily_dates
        if self.raw_rows and not factors.empty:
            required = required | {factors["trade_date"].max()}
        factors = factors.loc[factors["trade_date"].isin(required)].copy()
        factors["adj_factor"] = factors["adj_factor"].map(_float_or_none)
        dates = factors["trade_date"]
        wrong_stock = ~factors["ts_code"].eq(kwargs["ts_code"]).fillna(False)
        invalid_value = ~factors["adj_factor"].gt(0).fillna(False)
        invalid = required.difference(dates)
        invalid.update(dates[wrong_stock | invalid_value | dates.duplicated()])
        for day in dates:
            try:
                date.fromisoformat(day)
            except (TypeError, ValueError):
                invalid.add(day)
                continue
            if not day.isdigit() or not kwargs["start_date"] <= day <= kwargs["end_date"]:
                invalid.add(day)
        if invalid:
            # pro_bar 会补填缺失因子且吞掉异常重试。用空表终止计算，在 SDK 外报告原因。
            self.invalid_factor_dates = set(map(str, invalid))
            return factors.iloc[:0]
        # pro_bar 用第 0 行作前复权基准，不能依赖上游的返回顺序。
        return factors.sort_values("trade_date", ascending=False, ignore_index=True)


def fetch_a_stock_daily_bar_rows(
    ts_code: str,
    *,
    start_date: str,
    end_date: str,
    adj: str | None = "qfq",
    ma: list[int] | None = None,
) -> list[dict]:
    """前复权行附带同一交易日的 raw 原始行，不重复请求行情。"""
    token = get_tushare_token()
    if not token:
        raise RuntimeError("tushare token is not configured")

    try:
        import tushare as ts
    except Exception as exc:
        raise RuntimeError(f"tushare is unavailable: {exc}") from exc

    params = dict(ts_code=ts_code, start_date=start_date, end_date=end_date)
    adjusted = adj in ("qfq", "hfq")
    try:
        pro = ts.pro_api(token)
        api = _DailyBarApi(pro, adj) if adjusted else pro
        df = ts.pro_bar(**params, api=api, freq="D", adj=adj, ma=ma or [5, 20, 60, 250])
    except Exception as exc:
        raise RuntimeError(f"failed to fetch daily bars from Tushare for {ts_code}: {exc}") from exc

    if adjusted and api.invalid_factor_dates:
        ordered = sorted(api.invalid_factor_dates)
        dates = ", ".join(ordered[:5])
        if len(ordered) > 5:
            dates += f" ... ({len(ordered)} dates)"
        raise RuntimeError(f"missing or invalid adjustment factors for {ts_code} on {dates}")
    if df is None or getattr(df, "empty", False):
        if adjusted and api.daily_dates:
            raise RuntimeError(f"missing adjusted daily bars for {ts_code}")
        return []

    required_columns = {"trade_date", "open", "high", "low", "close"}
    missing_columns = required_columns - set(df.columns)
    if missing_columns:
        raise RuntimeError(f"Tushare daily bars missing columns: {', '.join(sorted(missing_columns))}")

    rows = df.to_dict("records")
    for row in rows:
        row.setdefault("ts_code", ts_code)
    if adj == "qfq":
        raw_by_date = {row["trade_date"]: row for row in api.raw_rows}
        if len(raw_by_date) != len(api.raw_rows) or len(rows) != len(raw_by_date):
            raise RuntimeError(f"inconsistent daily bar counts for {ts_code}")
        for row in rows:
            raw = raw_by_date.pop(row["trade_date"], None)
            if raw is None:
                raise RuntimeError(f"unmatched daily bar for {ts_code} on {row['trade_date']}")
            row["raw"] = raw
    return rows


def fetch_market_index_daily_bar_rows(
    ts_code: str,
    *,
    start_date: str,
    end_date: str,
) -> list[dict]:
    token = get_tushare_token()
    if not token:
        raise RuntimeError("tushare token is not configured")

    try:
        import tushare as ts
    except Exception as exc:
        raise RuntimeError(f"tushare is unavailable: {exc}") from exc

    try:
        ts.set_token(token)
        pro = ts.pro_api(token)
        df = pro.index_daily(ts_code=ts_code, start_date=start_date, end_date=end_date)
    except Exception as exc:
        raise RuntimeError(f"failed to fetch market index daily bars from Tushare for {ts_code}: {exc}") from exc

    if df is None or getattr(df, "empty", False):
        return []

    required_columns = {"trade_date", "open", "high", "low", "close"}
    missing_columns = required_columns - set(df.columns)
    if missing_columns:
        raise RuntimeError(f"Tushare index daily bars missing columns: {', '.join(sorted(missing_columns))}")

    rows: list[dict] = []
    for _, row in df.iterrows():
        payload = dict(row)
        payload.setdefault("ts_code", ts_code)
        rows.append(payload)
    return rows


def fetch_realtime_quote_rows(symbols: list[str]) -> list[dict]:
    normalized_symbols = [str(symbol or "").strip().upper() for symbol in symbols if str(symbol or "").strip()]
    if not normalized_symbols:
        return []

    try:
        import tushare as ts
    except Exception as exc:
        raise RuntimeError(f"tushare is unavailable: {exc}") from exc

    primary_error: Exception | None = None
    token = get_tushare_token()
    if token and hasattr(ts, "realtime_quote"):
        try:
            ts.set_token(token)
            frame = ts.realtime_quote(ts_code=",".join(normalized_symbols))
            rows = _normalize_realtime_frame(frame, source="tushare.realtime_quote")
            if rows:
                return rows
        except Exception as exc:
            primary_error = exc

    if hasattr(ts, "get_realtime_quotes"):
        try:
            bare_codes = [_bare_stock_code(symbol) for symbol in normalized_symbols]
            frame = ts.get_realtime_quotes(bare_codes)
            rows = _normalize_realtime_frame(frame, source="tushare.get_realtime_quotes")
            if rows:
                return rows
        except Exception as exc:
            if primary_error is not None:
                raise RuntimeError(f"failed to fetch realtime quotes: {primary_error}; fallback failed: {exc}") from exc
            raise RuntimeError(f"failed to fetch realtime quotes: {exc}") from exc

    if primary_error is not None:
        raise RuntimeError(f"failed to fetch realtime quotes: {primary_error}") from primary_error
    raise RuntimeError("tushare realtime quote API is unavailable")


def fetch_realtime_index_quote_rows(ts_codes: list[str]) -> list[dict]:
    normalized_codes = [str(code or "").strip().upper() for code in ts_codes if str(code or "").strip()]
    if not normalized_codes:
        return []

    try:
        import tushare as ts
    except Exception as exc:
        raise RuntimeError(f"tushare is unavailable: {exc}") from exc

    primary_error: Exception | None = None
    token = get_tushare_token()
    if token and hasattr(ts, "realtime_quote"):
        try:
            ts.set_token(token)
            frame = ts.realtime_quote(ts_code=",".join(normalized_codes))
            rows = _normalize_realtime_index_frame(frame, normalized_codes, source="tushare.realtime_quote")
            if rows:
                return rows
        except Exception as exc:
            primary_error = exc

    if hasattr(ts, "get_realtime_quotes"):
        try:
            query_codes = [_index_realtime_code(code) for code in normalized_codes]
            frame = ts.get_realtime_quotes(query_codes)
            rows = _normalize_realtime_index_frame(frame, normalized_codes, source="tushare.get_realtime_quotes")
            if rows:
                return rows
        except Exception as exc:
            if primary_error is not None:
                raise RuntimeError(f"failed to fetch realtime index quotes: {primary_error}; fallback failed: {exc}") from exc
            raise RuntimeError(f"failed to fetch realtime index quotes: {exc}") from exc

    if primary_error is not None:
        raise RuntimeError(f"failed to fetch realtime index quotes: {primary_error}") from primary_error
    raise RuntimeError("tushare realtime index quote API is unavailable")


def _normalize_realtime_frame(frame, *, source: str) -> list[dict]:
    if frame is None or getattr(frame, "empty", False):
        return []
    columns = set(getattr(frame, "columns", []))
    required = {"price", "pre_close"}
    if not required.issubset(columns):
        missing = ", ".join(sorted(required - columns))
        raise RuntimeError(f"Tushare realtime quote missing columns: {missing}")

    rows: list[dict] = []
    for _, row in frame.iterrows():
        payload = dict(row)
        price = _float_or_none(payload.get("price"))
        pre_close = _float_or_none(payload.get("pre_close"))
        stock_code = _bare_stock_code(payload.get("code") or payload.get("ts_code") or payload.get("symbol"))
        if price is None or pre_close is None or not stock_code:
            continue
        rows.append(
            {
                "stock_code": stock_code,
                "price": price,
                "pre_close": pre_close,
                "quote_time": _parse_quote_time(payload.get("date"), payload.get("time")),
                "source": source,
            }
        )
    return rows


def _normalize_realtime_index_frame(frame, requested_codes: list[str], *, source: str) -> list[dict]:
    if frame is None or getattr(frame, "empty", False):
        return []
    columns = set(getattr(frame, "columns", []))
    required = {"price", "pre_close"}
    if not required.issubset(columns):
        missing = ", ".join(sorted(required - columns))
        raise RuntimeError(f"Tushare realtime index quote missing columns: {missing}")

    rows: list[dict] = []
    requested_by_bare = {_bare_stock_code(code): code for code in requested_codes}
    requested_by_query = {_index_realtime_code(code).upper(): code for code in requested_codes}
    for index, (_row_index, row) in enumerate(frame.iterrows()):
        payload = dict(row)
        price = _float_or_none(payload.get("price"))
        pre_close = _float_or_none(payload.get("pre_close"))
        if price is None or pre_close is None:
            continue
        raw_code = str(payload.get("code") or payload.get("ts_code") or payload.get("symbol") or "").strip().lower()
        code = (
            _normalize_requested_index_code(raw_code, requested_by_bare, requested_by_query)
            or (requested_codes[index] if index < len(requested_codes) else None)
        )
        if not code:
            continue
        change_value = _float_or_none(payload.get("change"))
        pct_value = _float_or_none(payload.get("pct_chg") or payload.get("pct_change"))
        if change_value is None:
            change_value = price - pre_close
        if pct_value is None:
            pct_value = change_value / pre_close * 100 if pre_close else None
        rows.append(
            {
                "code": code,
                "price": price,
                "change": change_value,
                "pct_chg": pct_value,
                "quote_time": _parse_quote_time(payload.get("date"), payload.get("time")),
                "source": source,
            }
        )
    return rows


def _normalize_requested_index_code(raw_code: str, requested_by_bare: dict[str, str], requested_by_query: dict[str, str]) -> str | None:
    if not raw_code:
        return None
    upper_code = raw_code.upper()
    if upper_code in requested_by_query:
        return requested_by_query[upper_code]
    bare_code = _bare_stock_code(upper_code)
    return requested_by_bare.get(bare_code)


def _bare_stock_code(value) -> str:
    text = str(value or "").strip().upper()
    if "." in text:
        text = text.split(".", 1)[0]
    return text


def _index_realtime_code(ts_code: str) -> str:
    text = str(ts_code or "").strip().upper()
    if text.endswith(".SH"):
        return f"sh{_bare_stock_code(text)}"
    if text.endswith(".SZ"):
        return f"sz{_bare_stock_code(text)}"
    return text.lower()


def _parse_quote_time(date_value, time_value) -> datetime | None:
    date_text = str(date_value or "").strip()
    time_text = str(time_value or "").strip()
    if not date_text:
        return None
    for fmt, text_value in (
        ("%Y-%m-%d %H:%M:%S", f"{date_text} {time_text or '00:00:00'}"),
        ("%Y%m%d %H:%M:%S", f"{date_text} {time_text or '00:00:00'}"),
        ("%Y-%m-%d", date_text),
        ("%Y%m%d", date_text),
    ):
        try:
            return datetime.strptime(text_value[: len(fmt.replace('%', '')) + 8] if fmt.endswith("%S") else text_value, fmt)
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
