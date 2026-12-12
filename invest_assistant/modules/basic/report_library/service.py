from datetime import datetime
from pathlib import Path

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from invest_assistant.modules.basic.report_library.models import Report
from invest_assistant.modules.basic.report_library.schemas import ReportCreate, ReportUpdate
from invest_assistant.shared.pagination import Page, page_from_statement
from invest_assistant.shared.time_utils import beijing_now

ALLOWED_MCP_REPORT_MODULES = {
    "market_radar",
    "track_discovery",
    "stock_analysis",
    "portfolio",
    "knowledge_base",
    "alert_center",
    "report_library",
}
MAX_MCP_MARKDOWN_REPORT_BYTES = 1024 * 1024


def list_reports(db: Session) -> list[Report]:
    return list(db.scalars(select(Report).order_by(Report.created_at.desc(), Report.id.desc())))


def list_reports_page(
    db: Session,
    limit: int | None = 50,
    offset: int = 0,
    report_kind: str | None = None,
    q: str | None = None,
) -> Page[Report]:
    stmt = select(Report).order_by(Report.created_at.desc(), Report.id.desc())
    stmt = _filter_reports_by_kind(stmt, report_kind)
    keyword = str(q or "").strip()
    if keyword:
        stmt = stmt.where(Report.title.ilike(f"%{keyword}%"))
    return page_from_statement(db, stmt, limit=limit, offset=offset)


DEFAULT_TODAY_REPORT_LIMIT = 4


def list_today_reports(db: Session, limit: int = DEFAULT_TODAY_REPORT_LIMIT) -> dict:
    """今日入库的报告，供今日看板用。

    按 created_at（入库时间）而不是 publish_time 切：凌晨 3 点那个定时任务生成的是
    前一自然日的日报，publish_time 是昨天，但它是今天才出现在你面前的东西。

    日界用 beijing_now 取，不用 UTC。utc_now 实际返回的就是北京时间（见 time_utils），
    但这里显式写出来，免得以后有人把它改回真 UTC 时，凌晨入库的日报被算成昨天——
    那恰恰是最该显示的一篇。

    total 单独回一个数：卡片只显示前几条，标题却叫"今日报告"，不把总数带出去就是撒谎。
    """
    start = beijing_now().replace(hour=0, minute=0, second=0, microsecond=0)
    conditions = (Report.created_at >= start,)
    total = int(db.scalar(select(func.count(Report.id)).where(*conditions)) or 0)
    rows = list(
        db.scalars(
            select(Report)
            .where(*conditions)
            .order_by(Report.created_at.desc(), Report.id.desc())
            .limit(max(1, limit))
        )
    )
    return {
        "items": [
            {
                "id": item.id,
                "title": item.title,
                "source_module": item.source_module,
                "report_type": item.report_type,
                "created_at": item.created_at,
                "publish_time": item.publish_time,
            }
            for item in rows
        ],
        "total": total,
        "since": start,
    }


EXPLICIT_REPORT_KIND_MODULES = {
    "market": "market_radar",
    "track": "track_discovery",
    "stock": "stock_analysis",
    "portfolio": "portfolio",
}


def _filter_reports_by_kind(stmt, report_kind: str | None):
    explicit_modules = tuple(EXPLICIT_REPORT_KIND_MODULES.values())
    # 明确归属四大业务模块的报告唯一按 source_module 归类；仅对通用/历史模块走标题与目标类型兜底，避免跨模块关键词串类。
    generic_module = or_(Report.source_module.is_(None), Report.source_module.notin_(explicit_modules))
    fallback_conditions = {
        "market": or_(
            Report.target_type == "market",
            Report.target_type == "market_daily",
            func.lower(Report.report_type).contains("market"),
            func.lower(Report.title).contains("market"),
            func.lower(Report.title).contains("市场日报"),
            func.lower(Report.title).contains("市场雷达日报"),
        ),
        "track": or_(
            Report.target_type == "track",
            func.lower(Report.report_type).contains("track"),
            func.lower(Report.title).contains("track"),
            func.lower(Report.title).contains("赛道"),
        ),
        "stock": or_(
            Report.target_type == "stock",
            func.lower(Report.report_type).contains("stock"),
            func.lower(Report.title).contains("stock"),
            func.lower(Report.title).contains("标的"),
        ),
        "portfolio": or_(
            Report.target_type == "portfolio",
            func.lower(Report.report_type).contains("portfolio"),
            Report.report_type == "微操报告",
            Report.title.endswith("-微操报告"),
        ),
    }
    conditions = {
        kind: or_(
            Report.source_module == module,
            and_(generic_module, fallback_conditions[kind]),
        )
        for kind, module in EXPLICIT_REPORT_KIND_MODULES.items()
    }
    if report_kind == "other":
        # 未命中任一固定分类，包括 target_type 为空的上传报告。
        return stmt.where(or_(*conditions.values()).is_not(True))
    condition = conditions.get(report_kind)
    return stmt.where(condition) if condition is not None else stmt


def get_report(db: Session, report_id: int) -> Report | None:
    return db.get(Report, report_id)


def create_report(db: Session, payload: ReportCreate) -> Report:
    item = Report(**payload.model_dump())
    db.add(item)
    db.commit()
    db.refresh(item)
    return item


def create_markdown_report_file_and_index(
    db: Session,
    *,
    title: str,
    source_module: str,
    markdown: str,
    now: datetime | None = None,
    reports_root: Path | str = Path("var") / "reports",
) -> tuple[Report, int]:
    clean_title = title.strip()
    clean_module = source_module.strip()
    if not clean_title:
        raise ValueError("report title is required")
    if clean_module not in ALLOWED_MCP_REPORT_MODULES:
        raise ValueError("source_module is not allowed")
    if not markdown.strip():
        raise ValueError("markdown content is required")
    if "\x00" in markdown:
        raise ValueError("markdown content contains invalid characters")
    content_size = len(markdown.encode("utf-8"))
    if content_size > MAX_MCP_MARKDOWN_REPORT_BYTES:
        raise ValueError("markdown content exceeds 1MB limit")

    published_at = now or beijing_now()
    report_path = _write_mcp_markdown_report(markdown, clean_module, published_at, Path(reports_root))
    item = Report(
        title=clean_title,
        report_type="mcp_upload",
        source_module=clean_module,
        target_type=None,
        target_id=None,
        summary=_first_non_heading_line(markdown),
        file_format="md",
        file_path=report_path.relative_to(Path("var")).as_posix(),
        generated_by="mcp",
        status="published",
        publish_time=published_at,
    )
    db.add(item)
    db.commit()
    db.refresh(item)
    return item, content_size


def update_report(db: Session, item: Report, payload: ReportUpdate) -> Report:
    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(item, key, value)
    db.commit()
    db.refresh(item)
    return item


def delete_report(db: Session, item: Report) -> None:
    db.delete(item)
    db.commit()


def resolve_report_path(item: Report) -> Path:
    return Path("var") / item.file_path


def _write_mcp_markdown_report(markdown: str, source_module: str, published_at: datetime, reports_root: Path) -> Path:
    folder = reports_root / source_module / published_at.strftime("%Y-%m")
    folder.mkdir(parents=True, exist_ok=True)
    stem = f"mcp-upload-{published_at.strftime('%Y%m%d-%H%M%S')}"
    path = folder / f"{stem}.md"
    suffix = 2
    while path.exists():
        path = folder / f"{stem}-{suffix}.md"
        suffix += 1
    path.write_text(markdown, encoding="utf-8")
    return path


def _first_non_heading_line(markdown: str) -> str | None:
    for line in markdown.splitlines():
        value = line.strip()
        if not value or value.startswith("#"):
            continue
        return value[:500]
    return None
