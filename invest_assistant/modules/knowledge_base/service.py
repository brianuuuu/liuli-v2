import hashlib
import io
import json
import re
import zipfile
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from pathlib import Path
from typing import Any

from sqlalchemy import String, delete, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from invest_assistant.modules.basic.report_library.content import (
    extract_trailing_json_object as _extract_trailing_json_object,
    extract_trailing_json_payload as _extract_trailing_json_payload,
)

from invest_assistant.shared.time_utils import BEIJING_TZ, utc_now
from invest_assistant.modules.basic.report_library import service as report_service
from invest_assistant.modules.basic.stock_master.models import Stock
from invest_assistant.modules.knowledge_base.entity_notes import (
    match_entity_tags_in_text as _match_entity_tags_in_text,
    note_reads as _note_reads,
)
from invest_assistant.modules.knowledge_base.models import (
    KnowledgeNote,
    KnowledgeNoteGroup,
    KnowledgeNoteTagRelation,
    KnowledgePrompt,
    KnowledgeResearchFeedback,
    KnowledgeResearcher,
    ensure_knowledge_base_schema,
)
from invest_assistant.modules.knowledge_base.schemas import (
    KnowledgeExternalSkillFileContent,
    KnowledgeExternalSkillFileNode,
    KnowledgeExternalSkillRead,
    KnowledgeNoteCreate,
    KnowledgeNoteGroupCreate,
    KnowledgeNotePage,
    KnowledgeNoteRead,
    KnowledgePromptCreate,
    KnowledgePromptRead,
    KnowledgeResearchFeedbackCreate,
    KnowledgeResearchFeedbackRead,
    KnowledgeResearcherCreate,
    KnowledgeResearcherRead,
)
from invest_assistant.modules.market_radar.models import Tag
from invest_assistant.modules.portfolio import adjust_advice as adjust_advice_service
from invest_assistant.modules.stock_analysis import service as stock_service
from invest_assistant.modules.stock_analysis.score_continuity import score_number
from invest_assistant.modules.stock_analysis.models import StockTrendSnapshot
from invest_assistant.modules.track_discovery import service as track_service
from invest_assistant.modules.track_discovery.models import Track, TrackTrendSnapshot
from invest_assistant.modules.track_discovery.schemas import (
    INDUSTRY_PHASES,
    MARKET_PHASES,
    TRACK_CYCLES,
    TrackTrendSnapshotCreate,
)
from invest_assistant.modules.track_discovery.scoring import SCORE_MAX, SCORE_MIN, TRACK_SCORE_FIELDS
from invest_assistant.modules.stock_analysis.schemas import (
    StockScoreSnapshotCreate,
    StockTrendSnapshotCreate,
    StockValuationSnapshotCreate,
)

DEEPSEEK_HOTWORD_PROMPT_KEY = "market_radar.extract_daily_hotwords_deepseek"
DEEPSEEK_MARKET_DAILY_REPORT_PROMPT_KEY = "market_radar.generate_daily_report"
DEEPSEEK_STOCK_EVENT_REVIEW_PROMPT_KEY = "stock_analysis.review_stock_events_deepseek"
DEEPSEEK_TRACK_EVENT_REVIEW_PROMPT_KEY = "track_discovery.review_track_events_deepseek"
RETIRED_DEFAULT_PROMPT_KEYS = {"market_radar.suggest_hotword_merges_deepseek"}
SCORE_REPORT_TYPE = "标的评级报告"
VALUATION_REPORT_TYPE = "标的估值报告"
TREND_REPORT_TYPE = "标的趋势研究"
TRACK_TREND_REPORT_TYPE = "赛道趋势研究"
ADJUST_ADVICE_REPORT_TYPE = "微操报告"
# 报告标题：研究对象-YYYY-MM-DD-报告类型。研究对象只是标签，不参与业务解析。
SCORE_REPORT_TITLE_RE = re.compile(r"^(.+)-(\d{4}-\d{2}-\d{2})-(.+)$")
TREND_LEVELS = {"T0", "T1", "T2", "T3", "T4", "T5"}
SUGGESTED_GROUPS = {"focused", "candidate", "watching", "archived"}
# 趋势报告的最终 JSON 永远是数组，元素字段与 stock_trend_snapshot 一一对应。
# 必填只有标的身份（stock_id 或 company_code）加下面两项，其余缺失按 null 落库：
# 报告原文可经 report_id 回溯，不值得为少一个字段让一批里的某条整体失败。
TREND_REQUIRED_FIELDS = ["research_date", "trend_level"]
# 落库前按列宽自查：超长时 PostgreSQL 只会抛一句英文 value too long，
# 定位不到是哪条的哪个字段，这里先换成能直接照着改报告的中文提示。
TREND_COLUMN_LIMITS = {
    column.name: column.type.length
    for column in StockTrendSnapshot.__table__.columns
    if isinstance(column.type, String) and column.type.length
}
TREND_TEXT_FIELDS = [
    "main_track",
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
    "core_logic",
    "primary_risk",
    "next_verification",
    "data_gaps",
]
# 赛道趋势报告的最终 JSON 同样是数组，一份报告可覆盖多条赛道，元素字段与
# track_trend_snapshot 一一对应。评分可以整组省略；缺少评分时须有本次实际判断。
TRACK_TREND_REQUIRED_FIELDS = ["research_date", "headline_cycle"]
TRACK_TREND_COLUMN_LIMITS = {
    column.name: column.type.length
    for column in TrackTrendSnapshot.__table__.columns
    if isinstance(column.type, String) and column.type.length
}
# 报告里写成数组/对象的字段，落库前序列化成 TEXT：SQLite 和 PG 要跑同一套代码，不用 JSONB。
TRACK_TREND_JSON_FIELDS = {
    "segments": "segments_json",
    "scenarios": "scenarios_json",
    "data_sources": "data_sources_json",
    "cycle_views": "cycle_views_json",
}
TRACK_TREND_ENUM_FIELDS = {
    "headline_cycle": TRACK_CYCLES,
    "industry_phase": INDUSTRY_PHASES,
    "market_phase": MARKET_PHASES,
}
TRACK_TREND_TEXT_FIELDS = [
    "core_judgment",
    "demand_space",
    "supply_competition",
    "profit_cashflow",
    "policy_catalyst",
    "market_capital",
    "pricing_expectation_gap",
    "key_contradiction",
    "next_verification",
    "risk_falsification",
    "change_vs_last",
    "data_gaps",
]
SCORE_IMPORT_FIELDS = [
    "company_code",
    "business_moat_score",
    "management_score",
    "governance_score",
    "strategy_score",
    "certainty_score",
    "growth_score",
    "total_score",
    "investment_level",
    "core_logic",
    "primary_risk",
]
VALUATION_IMPORT_FIELDS = [
    "company",
    "company_code",
    "report_period",
    "report_release_date",
    "current_market_value",
    "financial_performance",
    "trend_reference",
    "guidance_check",
    "quarter_performance",
    "quarter_main_reason",
    "profit_model",
    "fcf_model",
    "revenue_model",
    "primary_model",
    "expected_market_value_3y",
    "analysis_date",
]

PROJECT_ROOT = Path(__file__).resolve().parents[3]
KNOWLEDGE_BASE_ROOT = Path(__file__).resolve().parent
PROMPT_ROOT = Path(__file__).resolve().with_name("prompts")
EXTERNAL_ROOT = Path(__file__).resolve().with_name("external")
EXTERNAL_SKILL_ROOT = EXTERNAL_ROOT / "skills"
RESEARCHER_PROFILE_ROOT = EXTERNAL_ROOT / "researchers"
PLACEHOLDER_PATTERN = re.compile(r"\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}")
RESEARCHER_CODE_PATTERN = re.compile(r"^[A-Za-z0-9_-]+$")
RESEARCHER_PROFILE_SECTIONS = {
    "简介 intro": "intro",
    "简介": "intro",
    "价值观 soul": "soul",
    "方法论 method": "method",
}
RESEARCHER_PROFILE_SECTION_PATTERN = re.compile(
    r"^##(?!#)\s*(.+?)\s*$",
    re.MULTILINE,
)


@dataclass(frozen=True)
class ResolvedPrompt:
    id: int | None
    prompt_key: str
    title: str
    target_task: str
    provider: str
    model: str
    system_prompt: str
    user_prompt: str
    response_format: str
    status: str
    created_at: Any = None
    updated_at: Any = None


def _prompt_path(relative_path: str) -> str:
    return (PROMPT_ROOT / relative_path).relative_to(PROJECT_ROOT).as_posix()


def _resolve_prompt_path(stored_path: str) -> Path:
    path = Path(str(stored_path or "").strip())
    if path.is_absolute():
        resolved = path.resolve()
    else:
        resolved = (PROJECT_ROOT / path).resolve()
    if not resolved.is_relative_to(PROMPT_ROOT):
        raise ValueError(f"prompt path must be under {PROMPT_ROOT}: {stored_path}")
    return resolved


def _read_prompt_path(stored_path: str) -> str:
    path = _resolve_prompt_path(stored_path)
    if not path.exists():
        raise ValueError(f"prompt file not found: {stored_path}")
    return path.read_text(encoding="utf-8").strip()


def _is_prompt_path(value: str) -> bool:
    try:
        _resolve_prompt_path(value)
    except ValueError:
        return False
    return True


def _render_prompt_template(template: str, variables: dict[str, Any] | None = None) -> str:
    values = variables or {}

    def replace(match: re.Match) -> str:
        key = match.group(1)
        return str(values.get(key, match.group(0)))

    return PLACEHOLDER_PATTERN.sub(replace, template)


def _prompt_file_pair(prompt_key: str) -> tuple[str, str]:
    parts = [
        re.sub(r"[^a-zA-Z0-9_-]+", "_", part).strip("_") or "prompt"
        for part in str(prompt_key or "custom_prompt").split(".")
    ]
    base = "/".join(parts)
    return _prompt_path(f"{base}/system.md"), _prompt_path(f"{base}/user.md")


def resolve_prompt_content(prompt, variables: dict[str, Any] | None = None) -> ResolvedPrompt:
    return ResolvedPrompt(
        id=getattr(prompt, "id", None),
        prompt_key=prompt.prompt_key,
        title=prompt.title,
        target_task=prompt.target_task,
        provider=prompt.provider,
        model=prompt.model,
        system_prompt=_render_prompt_template(_read_prompt_path(prompt.system_prompt), variables),
        user_prompt=_render_prompt_template(_read_prompt_path(prompt.user_prompt), variables),
        response_format=prompt.response_format,
        status=prompt.status,
        created_at=getattr(prompt, "created_at", None),
        updated_at=getattr(prompt, "updated_at", None),
    )


def _prompt_read(item: KnowledgePrompt) -> KnowledgePromptRead:
    return KnowledgePromptRead.model_validate(resolve_prompt_content(item))


def _write_prompt_files(system_path: str, user_path: str, system_prompt: str, user_prompt: str) -> None:
    system_file = _resolve_prompt_path(system_path)
    user_file = _resolve_prompt_path(user_path)
    system_file.parent.mkdir(parents=True, exist_ok=True)
    user_file.parent.mkdir(parents=True, exist_ok=True)
    system_file.write_text(system_prompt, encoding="utf-8")
    user_file.write_text(user_prompt, encoding="utf-8")


def _prompt_stored_value_content(value: str) -> str:
    return _read_prompt_path(value) if _is_prompt_path(value) else value


def _ensure_custom_prompt_paths(item: KnowledgePrompt) -> bool:
    if _is_prompt_path(item.system_prompt) and _is_prompt_path(item.user_prompt):
        return False
    system_path, user_path = _prompt_file_pair(item.prompt_key)
    system_content = _prompt_stored_value_content(item.system_prompt)
    user_content = _prompt_stored_value_content(item.user_prompt)
    _write_prompt_files(system_path, user_path, system_content, user_content)
    item.system_prompt = system_path
    item.user_prompt = user_path
    return True


def _prompt_paths_for_payload(item: KnowledgePrompt | None, payload: KnowledgePromptCreate) -> tuple[str, str]:
    if item is not None and item.prompt_key == payload.prompt_key:
        try:
            _resolve_prompt_path(item.system_prompt)
            _resolve_prompt_path(item.user_prompt)
            return item.system_prompt, item.user_prompt
        except ValueError:
            pass
    return _prompt_file_pair(payload.prompt_key)


def _resolve_external_skill_path(path: str) -> Path:
    root = EXTERNAL_SKILL_ROOT.resolve()
    raw_path = Path(str(path or "").strip())
    if raw_path.is_absolute():
        resolved = raw_path.resolve()
    else:
        resolved = (root / raw_path).resolve()
    if not resolved.is_relative_to(root):
        raise ValueError("external skill file path is outside root")
    return resolved


def _external_skill_relative_path(path: Path) -> str:
    return path.resolve().relative_to(EXTERNAL_SKILL_ROOT.resolve()).as_posix()


def _file_updated_at(path: Path) -> datetime | None:
    if not path.exists():
        return None
    return datetime.fromtimestamp(path.stat().st_mtime)


def _parse_skill_frontmatter(content: str) -> dict[str, str]:
    if not content.startswith("---"):
        return {}
    lines = content.splitlines()
    if not lines or lines[0].strip() != "---":
        return {}
    metadata: dict[str, str] = {}
    for line in lines[1:]:
        if line.strip() == "---":
            return metadata
        if ":" not in line:
            continue
        key, value = line.split(":", 1)
        clean_key = key.strip()
        clean_value = value.strip().strip("\"'")
        if clean_key:
            metadata[clean_key] = clean_value
    return {}


def _is_visible_skill_entry(path: Path, root: Path | None = None) -> bool:
    rel_parts = path.relative_to(root).parts if root is not None else (path.name,)
    return not any(part.startswith(".") or part == "__pycache__" for part in rel_parts)


def _parse_openai_skill_yaml(skill_dir: Path) -> dict[str, str]:
    yaml_path = skill_dir / "agents" / "openai.yaml"
    if not yaml_path.is_file():
        return {}
    try:
        yaml_text = yaml_path.read_text(encoding="utf-8")
    except OSError:
        return {}
    result: dict[str, str] = {}
    for key in ("display_name", "short_description"):
        match = re.search(rf"^\s*{key}:\s*(.+?)\s*$", yaml_text, re.MULTILINE)
        if match:
            value = match.group(1).strip().strip("\"'")
            if value:
                result[key] = value
    return result


def _extract_skill_display_name(openai_meta: dict[str, str], content: str, fallback: str) -> str:
    if openai_meta.get("display_name"):
        return openai_meta["display_name"]
    body = content
    if body.startswith("---"):
        parts = re.split(r"^---\s*$", body, maxsplit=2, flags=re.MULTILINE)
        if len(parts) == 3:
            body = parts[2]
    heading = re.search(r"^#\s+(.+?)\s*$", body, re.MULTILINE)
    if heading and heading.group(1).strip():
        return heading.group(1).strip()
    return fallback


def _skill_dir_updated_at(skill_dir: Path) -> datetime | None:
    if not skill_dir.exists():
        return None
    latest_mtime: float | None = None
    for path in skill_dir.rglob("*"):
        if not path.is_file() or not _is_visible_skill_entry(path, skill_dir):
            continue
        mtime = path.stat().st_mtime
        if latest_mtime is None or mtime > latest_mtime:
            latest_mtime = mtime
    if latest_mtime is None:
        return _file_updated_at(skill_dir)
    return datetime.fromtimestamp(latest_mtime)


def _external_skill_node(path: Path) -> KnowledgeExternalSkillFileNode:
    stat = path.stat()
    node_type = "directory" if path.is_dir() else "file"
    children: list[KnowledgeExternalSkillFileNode] = []
    if path.is_dir():
        entries = sorted(
            (child for child in path.iterdir() if _is_visible_skill_entry(child)),
            key=lambda item: (not item.is_dir(), item.name.lower()),
        )
        children = [_external_skill_node(child) for child in entries]
    return KnowledgeExternalSkillFileNode(
        name=path.name,
        path=_external_skill_relative_path(path),
        type=node_type,
        size=None if path.is_dir() else stat.st_size,
        updated_at=datetime.fromtimestamp(stat.st_mtime),
        children=children,
    )


def _normalize_researcher_code(value: str) -> str:
    code = str(value or "").strip()
    if not code:
        raise ValueError("researcher_code is required")
    if not RESEARCHER_CODE_PATTERN.fullmatch(code):
        raise ValueError("researcher_code may only contain letters, numbers, underscore, and hyphen")
    return code


def _normalize_researcher_status(value: str) -> str:
    status = str(value or "active").strip()
    if status not in {"active", "archived"}:
        raise ValueError("researcher status must be active or archived")
    return status


def _researcher_profile_path_for_code(researcher_code: str) -> str:
    code = _normalize_researcher_code(researcher_code)
    return f"external/researchers/{code}/profile.md"


def _resolve_researcher_profile_path(stored_path: str) -> Path:
    path = Path(str(stored_path or "").strip())
    if path.is_absolute():
        resolved = path.resolve()
    else:
        resolved = (KNOWLEDGE_BASE_ROOT / path).resolve()
    if not resolved.is_relative_to(RESEARCHER_PROFILE_ROOT.resolve()):
        raise ValueError(f"researcher profile path must be under {RESEARCHER_PROFILE_ROOT}: {stored_path}")
    return resolved


def format_researcher_profile_markdown(
    *,
    researcher_code: str = "",
    display_name: str = "",
    intro: str = "",
    soul: str = "",
    method: str = "",
) -> str:
    return (
        "---\n"
        f"researcher_code: {str(researcher_code or '').strip()}\n"
        f"display_name: {str(display_name or '').strip()}\n"
        "---\n\n"
        "## 简介 intro\n\n"
        f"{str(intro or '').strip()}\n\n"
        "## 价值观 soul\n\n"
        f"{str(soul or '').strip()}\n\n"
        "## 方法论 method\n\n"
        f"{str(method or '').strip()}\n"
    )


def parse_researcher_profile_markdown(content: str) -> dict[str, str]:
    result = {"intro": "", "soul": "", "method": ""}
    matches = list(RESEARCHER_PROFILE_SECTION_PATTERN.finditer(content or ""))
    for index, match in enumerate(matches):
        raw_label = re.sub(r"\s+", " ", match.group(1).strip())
        key = RESEARCHER_PROFILE_SECTIONS.get(raw_label)
        lowered_label = raw_label.lower()
        if key is None and lowered_label.startswith("soul"):
            key = "soul"
        if key is None and lowered_label.startswith("method"):
            key = "method"
        if key is None:
            continue
        start = match.end()
        end = matches[index + 1].start() if index + 1 < len(matches) else len(content or "")
        result[key] = (content or "")[start:end].strip()
    return result


def _write_researcher_profile(stored_path: str, researcher_code: str, display_name: str, intro: str | None, soul: str | None, method: str | None) -> str:
    content = format_researcher_profile_markdown(
        researcher_code=researcher_code,
        display_name=display_name,
        intro=intro,
        soul=soul,
        method=method,
    )
    path = _resolve_researcher_profile_path(stored_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
    return hashlib.sha256(content.encode("utf-8")).hexdigest()


def _read_researcher_profile(stored_path: str) -> str:
    path = _resolve_researcher_profile_path(stored_path)
    if not path.exists():
        return ""
    return path.read_text(encoding="utf-8")


def _researcher_read(item: KnowledgeResearcher) -> KnowledgeResearcherRead:
    profile_content = _read_researcher_profile(item.profile_path)
    sections = parse_researcher_profile_markdown(profile_content)
    return KnowledgeResearcherRead.model_validate(
        {
            "id": item.id,
            "researcher_code": item.researcher_code,
            "display_name": item.display_name,
            "profile_path": item.profile_path,
            "profile_hash": hashlib.sha256(profile_content.encode("utf-8")).hexdigest() if profile_content else item.profile_hash,
            "profile_content": profile_content,
            "status": item.status,
            "intro": sections["intro"],
            "soul": sections["soul"],
            "method": sections["method"],
            "created_at": item.created_at,
            "updated_at": item.updated_at,
        }
    )


def get_researcher_profile_bundle(db: Session, researcher: str) -> dict:
    value = str(researcher or "").strip()
    if not value:
        raise ValueError("researcher is required")
    item = db.scalar(
        select(KnowledgeResearcher).where(
            or_(
                KnowledgeResearcher.display_name == value,
                KnowledgeResearcher.researcher_code == value,
            )
        )
    )
    if item is None and value.isdigit():
        item = db.get(KnowledgeResearcher, int(value))
    if item is None:
        raise FileNotFoundError("researcher not found")
    return _researcher_read(item).model_dump(mode="json")
DEFAULT_KNOWLEDGE_PROMPTS = [
    KnowledgePromptCreate(
        prompt_key=DEEPSEEK_HOTWORD_PROMPT_KEY,
        title="DeepSeek 新闻热词候选",
        target_task=DEEPSEEK_HOTWORD_PROMPT_KEY,
        provider="deepseek",
        model="deepseek-v4-flash",
        system_prompt=_prompt_path("market_radar/extract_daily_hotwords_deepseek/system.md"),
        user_prompt=_prompt_path("market_radar/extract_daily_hotwords_deepseek/user.md"),
        response_format="json_object",
        status="active",
    ),
    KnowledgePromptCreate(
        prompt_key=DEEPSEEK_MARKET_DAILY_REPORT_PROMPT_KEY,
        title="DeepSeek 市场雷达日报",
        target_task=DEEPSEEK_MARKET_DAILY_REPORT_PROMPT_KEY,
        provider="deepseek",
        model="deepseek-v4-pro",
        system_prompt=_prompt_path("market_radar/generate_daily_report/system.md"),
        user_prompt=_prompt_path("market_radar/generate_daily_report/user.md"),
        response_format="text",
        status="active",
    ),
    KnowledgePromptCreate(
        prompt_key=DEEPSEEK_STOCK_EVENT_REVIEW_PROMPT_KEY,
        title="DeepSeek 标的事件审核",
        target_task=DEEPSEEK_STOCK_EVENT_REVIEW_PROMPT_KEY,
        provider="deepseek",
        model="deepseek-v4-pro",
        system_prompt=_prompt_path("stock_analysis/review_stock_events_deepseek/system.md"),
        user_prompt=_prompt_path("stock_analysis/review_stock_events_deepseek/user.md"),
        response_format="json_object",
        status="active",
    ),
    KnowledgePromptCreate(
        prompt_key=DEEPSEEK_TRACK_EVENT_REVIEW_PROMPT_KEY,
        title="DeepSeek 赛道事件审核",
        target_task=DEEPSEEK_TRACK_EVENT_REVIEW_PROMPT_KEY,
        provider="deepseek",
        model="deepseek-v4-pro",
        system_prompt=_prompt_path("track_discovery/review_track_events_deepseek/system.md"),
        user_prompt=_prompt_path("track_discovery/review_track_events_deepseek/user.md"),
        response_format="json_object",
        status="active",
    ),
]


def create_note_group(db: Session, payload: KnowledgeNoteGroupCreate) -> KnowledgeNoteGroup:
    item = KnowledgeNoteGroup(**payload.model_dump())
    db.add(item)
    db.commit()
    db.refresh(item)
    return item


def list_note_groups(db: Session, status: str | None = "active") -> list[KnowledgeNoteGroup]:
    stmt = select(KnowledgeNoteGroup).order_by(KnowledgeNoteGroup.sort_order.asc(), KnowledgeNoteGroup.id.asc())
    if status:
        stmt = stmt.where(KnowledgeNoteGroup.status == status)
    return list(db.scalars(stmt))


def reorder_note_groups(db: Session, ordered_ids: list[int]) -> list[KnowledgeNoteGroup]:
    if len(ordered_ids) != len(set(ordered_ids)):
        raise ValueError("ordered_ids must not contain duplicates")

    active_groups = list(db.scalars(
        select(KnowledgeNoteGroup)
        .where(KnowledgeNoteGroup.status == "active")
        .order_by(KnowledgeNoteGroup.sort_order.asc(), KnowledgeNoteGroup.id.asc())
    ))
    active_by_id = {item.id: item for item in active_groups}
    requested_ids = set(ordered_ids)
    active_ids = set(active_by_id)
    if requested_ids != active_ids:
        existing_ids = set(db.scalars(
            select(KnowledgeNoteGroup.id).where(KnowledgeNoteGroup.id.in_(requested_ids))
        )) if requested_ids else set()
        unknown_ids = requested_ids - existing_ids
        if unknown_ids:
            raise LookupError(f"note group not found: {min(unknown_ids)}")
        raise ValueError("ordered_ids must contain every active note group exactly once")

    reordered = [active_by_id[group_id] for group_id in ordered_ids]
    for sort_order, item in enumerate(reordered):
        item.sort_order = sort_order
    db.commit()
    return reordered


def get_note_group(db: Session, group_id: int) -> KnowledgeNoteGroup | None:
    return db.get(KnowledgeNoteGroup, group_id)


def update_note_group(db: Session, item: KnowledgeNoteGroup, payload: KnowledgeNoteGroupCreate) -> KnowledgeNoteGroup:
    for key, value in payload.model_dump().items():
        setattr(item, key, value)
    db.commit()
    db.refresh(item)
    return item


def archive_note_group(db: Session, item: KnowledgeNoteGroup) -> KnowledgeNoteGroup:
    """归档分组保留成员笔记的 group_id。

    以前这里把成员笔记的 group_id 置 NULL，有两个问题：归档不可逆，分组恢复回来笔记
    也回不去；未分组现在是收件箱，一次归档会把整组历史笔记倒灌进待办。归档只是让分组
    不再出现在页签里，不改笔记归属。
    """
    item.status = "archived"
    db.commit()
    db.refresh(item)
    return item


def create_note(db: Session, payload: KnowledgeNoteCreate) -> KnowledgeNote:
    tags_by_id = _active_tags_by_id_or_raise(db, payload.tag_ids)
    raw_title = str(payload.title or "").strip()
    content = str(payload.content or "")
    match_text = f"{raw_title}\n{content}" if raw_title else content
    matched_tags = _match_entity_tags_in_text(db, match_text)
    merged_tag_ids = list(dict.fromkeys([*payload.tag_ids, *(tag.id for tag in matched_tags)]))
    merged_tags_by_id = {**tags_by_id, **{tag.id: tag for tag in matched_tags}}
    data = _note_payload_data(payload, merged_tags_by_id, tag_ids=merged_tag_ids)
    item = KnowledgeNote(**data)
    db.add(item)
    db.flush()
    for tag_id in merged_tag_ids:
        db.add(KnowledgeNoteTagRelation(note_id=item.id, tag_id=tag_id))
    db.commit()
    db.refresh(item)
    return item


def _parse_iso_date(value: date | str, field: str) -> date:
    if isinstance(value, date) and not isinstance(value, datetime):
        return value
    if isinstance(value, str):
        text = value.strip()
        if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", text):
            try:
                return date.fromisoformat(text)
            except ValueError:
                pass
    raise ValueError(f"{field} must be YYYY-MM-DD")


def list_group_notes(
    db: Session, *, start_date: date | str, end_date: date | str,
    group_name: str | None = None, group_id: int | None = None,
    limit: int = 50, offset: int = 0,
) -> KnowledgeNotePage:
    """按唯一的有效分组查询，未命中时不能退回全部笔记。"""
    if (group_name is None) == (group_id is None):
        raise ValueError("provide exactly one of group_name or group_id")
    parsed_start = _parse_iso_date(start_date, "start_date")
    parsed_end = _parse_iso_date(end_date, "end_date")
    if parsed_start > parsed_end:
        raise ValueError("start_date must not be after end_date")
    if offset < 0:
        raise ValueError("offset must be non-negative")
    stmt = select(KnowledgeNoteGroup.id).where(KnowledgeNoteGroup.status == "active")
    if group_name is not None:
        if not group_name.strip():
            raise ValueError("group_name must not be blank")
        stmt = stmt.where(KnowledgeNoteGroup.name == group_name.strip())
    else:
        stmt = stmt.where(KnowledgeNoteGroup.id == group_id)
    ids = db.scalars(stmt.limit(2)).all()
    if not ids:
        raise FileNotFoundError("active note group not found")
    if len(ids) > 1:
        raise ValueError("ambiguous group_name, use group_id")
    return list_notes(db, group_id=ids[0], created_range=(parsed_start, parsed_end), limit=limit, offset=offset)


def list_notes(
    db: Session,
    status: str | None = "active",
    group_id: int | None = None,
    tag_id: int | None = None,
    q: str | None = None,
    limit: int = 20,
    offset: int = 0,
    ungrouped: bool = False,
    note_type: str | None = None,
    created_range: tuple[date, date] | None = None,
) -> KnowledgeNotePage:
    """ungrouped 单独一个参数，不能靠 group_id=None 表达。

    group_id=None 的语义已经被"不按分组过滤"占住了，未分组是另一回事：
    它是收件箱，笔记页的未分组页签和待办的笔记子模块都查这一条。
    """
    safe_limit = max(1, min(limit, 100))
    safe_offset = max(0, offset)
    stmt = select(KnowledgeNote)
    count_stmt = select(func.count(KnowledgeNote.id))
    conditions = []
    if status:
        conditions.append(KnowledgeNote.status == status)
    if group_id is not None:
        conditions.append(KnowledgeNote.group_id == group_id)
    if created_range is not None:
        start, end = created_range
        start_at = datetime.combine(start, time.min, tzinfo=BEIJING_TZ)
        end_before = datetime.combine(end + timedelta(days=1), time.min, tzinfo=BEIJING_TZ)
        conditions.append(KnowledgeNote.created_at >= start_at)
        conditions.append(KnowledgeNote.created_at < end_before)
    if ungrouped:
        conditions.append(KnowledgeNote.group_id.is_(None))
    if note_type:
        conditions.append(KnowledgeNote.note_type == note_type)
    if tag_id is not None:
        note_ids_for_tag = select(KnowledgeNoteTagRelation.note_id).where(KnowledgeNoteTagRelation.tag_id == tag_id)
        conditions.append(KnowledgeNote.id.in_(note_ids_for_tag))
    if q:
        pattern = f"%{q.strip()}%"
        conditions.append(or_(KnowledgeNote.title.like(pattern), KnowledgeNote.content.like(pattern), KnowledgeNote.tags.like(pattern)))
    for condition in conditions:
        stmt = stmt.where(condition)
        count_stmt = count_stmt.where(condition)
    total = db.scalar(count_stmt) or 0
    order_by = (
        (KnowledgeNote.created_at.desc(), KnowledgeNote.id.desc())
        if created_range is not None
        else (KnowledgeNote.id.desc(),)
    )
    rows = list(db.scalars(stmt.order_by(*order_by).limit(safe_limit).offset(safe_offset)))
    return KnowledgeNotePage(
        items=_note_reads(db, rows),
        total=total,
        limit=safe_limit,
        offset=safe_offset,
        has_more=safe_offset + len(rows) < total,
    )


def get_note(db: Session, note_id: int) -> KnowledgeNote | None:
    return db.get(KnowledgeNote, note_id)


def read_note(db: Session, item: KnowledgeNote) -> KnowledgeNoteRead:
    return _note_reads(db, [item])[0]


def update_note(db: Session, item: KnowledgeNote, payload: KnowledgeNoteCreate) -> KnowledgeNote:
    tags_by_id = _active_tags_by_id_or_raise(db, payload.tag_ids)
    data = _note_payload_data(payload, tags_by_id)
    for key, value in data.items():
        setattr(item, key, value)
    db.commit()
    db.refresh(item)
    _replace_note_tags(db, item, payload.tag_ids)
    db.refresh(item)
    return item


def archive_note(db: Session, item: KnowledgeNote) -> KnowledgeNote:
    item.status = "archived"
    db.commit()
    db.refresh(item)
    return item


def delete_note(db: Session, item: KnowledgeNote) -> KnowledgeNote:
    item.status = "deleted"
    db.commit()
    db.refresh(item)
    return item


def restore_note(db: Session, item: KnowledgeNote) -> KnowledgeNote:
    item.status = "active"
    db.commit()
    db.refresh(item)
    return item


def _iter_external_skill_dirs(root: Path) -> list[Path]:
    # 兼容平铺 <slug>/SKILL.md 与按客户端分组 <group>/<slug>/SKILL.md；命中技能目录后不再下钻。
    skill_dirs: list[Path] = []
    for entry in sorted((item for item in root.iterdir() if item.is_dir() and not item.name.startswith(".")), key=lambda item: item.name.lower()):
        if (entry / "SKILL.md").is_file():
            skill_dirs.append(entry)
            continue
        for child in sorted((item for item in entry.iterdir() if item.is_dir() and not item.name.startswith(".")), key=lambda item: item.name.lower()):
            if (child / "SKILL.md").is_file():
                skill_dirs.append(child)
    return skill_dirs


def scan_external_skills() -> list[KnowledgeExternalSkillRead]:
    if not EXTERNAL_SKILL_ROOT.exists():
        return []
    skills: list[KnowledgeExternalSkillRead] = []
    for skill_dir in _iter_external_skill_dirs(EXTERNAL_SKILL_ROOT):
        skill_file = skill_dir / "SKILL.md"
        content = skill_file.read_text(encoding="utf-8")
        frontmatter = _parse_skill_frontmatter(content)
        openai_meta = _parse_openai_skill_yaml(skill_dir)
        slug = _external_skill_relative_path(skill_dir)
        name = frontmatter.get("name") or skill_dir.name
        skills.append(
            KnowledgeExternalSkillRead(
                slug=slug,
                name=name,
                display_name=_extract_skill_display_name(openai_meta, content, fallback=name),
                client=slug.split("/", 1)[0] if "/" in slug else None,
                description=openai_meta.get("short_description") or frontmatter.get("description") or "",
                status=frontmatter.get("status") or "active",
                version=frontmatter.get("version") or None,
                skill_path=_external_skill_relative_path(skill_file),
                updated_at=_skill_dir_updated_at(skill_dir),
            )
        )
    return skills


def build_external_skill_archive(skill_slug: str) -> tuple[str, bytes]:
    clean_slug = str(skill_slug or "").strip()
    if not clean_slug:
        raise ValueError("external skill slug is required")
    skill_dir = _resolve_external_skill_path(clean_slug)
    if not skill_dir.exists():
        raise ValueError("external skill path not found")
    if not skill_dir.is_dir() or not (skill_dir / "SKILL.md").is_file():
        raise ValueError("external skill path is not a valid skill directory")
    buf = io.BytesIO()
    resolved_skill_dir = skill_dir.resolve()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        files = sorted(
            (p for p in skill_dir.rglob("*") if p.is_file() and _is_visible_skill_entry(p, skill_dir)),
            key=lambda item: item.relative_to(skill_dir).as_posix().lower(),
        )
        for file_path in files:
            if not file_path.resolve().is_relative_to(resolved_skill_dir):
                continue
            arcname = f"{skill_dir.name}/{file_path.relative_to(skill_dir).as_posix()}"
            archive.write(file_path, arcname=arcname)
    return f"{skill_dir.name}.zip", buf.getvalue()


def list_external_skill_files(skill_slug: str | None = None) -> KnowledgeExternalSkillFileNode:
    path = _resolve_external_skill_path(skill_slug or "")
    if not path.exists():
        raise ValueError("external skill path not found")
    if not path.is_dir():
        raise ValueError("external skill path is not a directory")
    return _external_skill_node(path)


def read_external_skill_file(path: str) -> KnowledgeExternalSkillFileContent:
    resolved = _resolve_external_skill_path(path)
    if not resolved.exists():
        raise ValueError("external skill file not found")
    if not resolved.is_file():
        raise ValueError("external skill path is not a file")
    try:
        content = resolved.read_text(encoding="utf-8")
    except UnicodeDecodeError as exc:
        raise ValueError("external skill file is not text") from exc
    stat = resolved.stat()
    return KnowledgeExternalSkillFileContent(
        name=resolved.name,
        path=_external_skill_relative_path(resolved),
        content=content,
        size=stat.st_size,
        updated_at=datetime.fromtimestamp(stat.st_mtime),
    )


def _ensure_unique_researcher_code(db: Session, researcher_code: str, current_id: int | None = None) -> None:
    stmt = select(KnowledgeResearcher.id).where(KnowledgeResearcher.researcher_code == researcher_code)
    if current_id is not None:
        stmt = stmt.where(KnowledgeResearcher.id != current_id)
    if db.scalar(stmt.limit(1)):
        raise ValueError("researcher_code already exists")


def create_researcher(db: Session, payload: KnowledgeResearcherCreate) -> KnowledgeResearcherRead:
    researcher_code = _normalize_researcher_code(payload.researcher_code)
    _ensure_unique_researcher_code(db, researcher_code)
    status = _normalize_researcher_status(payload.status)
    display_name = payload.display_name.strip()
    if not display_name:
        raise ValueError("display_name is required")
    profile_path = _researcher_profile_path_for_code(researcher_code)
    profile_hash = _write_researcher_profile(profile_path, researcher_code, display_name, payload.intro, payload.soul, payload.method)
    item = KnowledgeResearcher(
        researcher_code=researcher_code,
        display_name=display_name,
        profile_path=profile_path,
        profile_hash=profile_hash,
        status=status,
    )
    db.add(item)
    db.commit()
    db.refresh(item)
    return _researcher_read(item)


def list_researchers(db: Session) -> list[KnowledgeResearcherRead]:
    rows = db.scalars(select(KnowledgeResearcher).order_by(KnowledgeResearcher.updated_at.desc(), KnowledgeResearcher.id.desc()))
    return [_researcher_read(item) for item in rows]


def get_researcher(db: Session, researcher_id: int) -> KnowledgeResearcher | None:
    return db.get(KnowledgeResearcher, researcher_id)


def update_researcher(db: Session, item: KnowledgeResearcher, payload: KnowledgeResearcherCreate) -> KnowledgeResearcherRead:
    researcher_code = _normalize_researcher_code(payload.researcher_code)
    if researcher_code != item.researcher_code:
        raise ValueError("researcher_code cannot be changed")
    _ensure_unique_researcher_code(db, researcher_code, item.id)
    display_name = payload.display_name.strip()
    if not display_name:
        raise ValueError("display_name is required")
    item.display_name = display_name
    item.status = _normalize_researcher_status(payload.status)
    existing = parse_researcher_profile_markdown(_read_researcher_profile(item.profile_path))
    sections = {key: (existing[key] if getattr(payload, key) is None else getattr(payload, key)) for key in ("intro", "soul", "method")}
    item.profile_hash = _write_researcher_profile(item.profile_path, item.researcher_code, display_name, sections["intro"], sections["soul"], sections["method"])
    db.commit()
    db.refresh(item)
    return _researcher_read(item)


def delete_researcher(db: Session, item: KnowledgeResearcher) -> KnowledgeResearcherRead:
    result = _researcher_read(item)
    db.delete(item)
    db.commit()
    return result


def create_prompt(db: Session, payload: KnowledgePromptCreate) -> KnowledgePromptRead:
    system_path, user_path = _prompt_paths_for_payload(None, payload)
    _write_prompt_files(system_path, user_path, payload.system_prompt, payload.user_prompt)
    data = payload.model_dump()
    data["system_prompt"] = system_path
    data["user_prompt"] = user_path
    item = KnowledgePrompt(**data)
    db.add(item)
    db.commit()
    db.refresh(item)
    return _prompt_read(item)


def ensure_default_prompts(db: Session) -> int:
    changed = 0
    default_keys = {payload.prompt_key for payload in DEFAULT_KNOWLEDGE_PROMPTS}
    retired_prompts = db.scalars(
        select(KnowledgePrompt).where(
            KnowledgePrompt.prompt_key.in_(RETIRED_DEFAULT_PROMPT_KEYS),
            KnowledgePrompt.status != "deleted",
        )
    )
    for item in retired_prompts:
        item.status = "deleted"
        changed += 1
    for payload in DEFAULT_KNOWLEDGE_PROMPTS:
        existing = db.scalar(select(KnowledgePrompt).where(KnowledgePrompt.prompt_key == payload.prompt_key))
        if existing is not None:
            if existing.system_prompt != payload.system_prompt or existing.user_prompt != payload.user_prompt:
                existing.system_prompt = payload.system_prompt
                existing.user_prompt = payload.user_prompt
                changed += 1
            continue
        db.add(KnowledgePrompt(**payload.model_dump()))
        changed += 1
    custom_prompts = db.scalars(
        select(KnowledgePrompt).where(
            KnowledgePrompt.prompt_key.not_in(default_keys | RETIRED_DEFAULT_PROMPT_KEYS),
            KnowledgePrompt.status != "deleted",
        )
    )
    for item in custom_prompts:
        if _ensure_custom_prompt_paths(item):
            changed += 1
    if changed:
        db.commit()
    return changed


def list_prompts(db: Session) -> list[KnowledgePromptRead]:
    rows = list(
        db.scalars(
            select(KnowledgePrompt)
            .where(
                KnowledgePrompt.status != "deleted",
                KnowledgePrompt.prompt_key.not_in(RETIRED_DEFAULT_PROMPT_KEYS),
            )
            .order_by(KnowledgePrompt.id.desc())
        )
    )
    return [_prompt_read(item) for item in rows]


def get_prompt(db: Session, prompt_id: int) -> KnowledgePrompt | None:
    return db.get(KnowledgePrompt, prompt_id)


def get_active_prompt_by_key(
    db: Session,
    prompt_key: str,
    variables: dict[str, Any] | None = None,
) -> ResolvedPrompt | None:
    if prompt_key in RETIRED_DEFAULT_PROMPT_KEYS:
        return None
    item = db.scalar(select(KnowledgePrompt).where(KnowledgePrompt.prompt_key == prompt_key, KnowledgePrompt.status == "active"))
    return resolve_prompt_content(item, variables=variables) if item is not None else None


def update_prompt(db: Session, item: KnowledgePrompt, payload: KnowledgePromptCreate) -> KnowledgePromptRead:
    system_path, user_path = _prompt_paths_for_payload(item, payload)
    _write_prompt_files(system_path, user_path, payload.system_prompt, payload.user_prompt)
    data = payload.model_dump()
    data["system_prompt"] = system_path
    data["user_prompt"] = user_path
    for key, value in data.items():
        setattr(item, key, value)
    db.commit()
    db.refresh(item)
    return _prompt_read(item)


def delete_prompt(db: Session, item: KnowledgePrompt) -> KnowledgePromptRead:
    item.status = "deleted"
    db.commit()
    db.refresh(item)
    return _prompt_read(item)


def _normalize_optional_text(value: str | None) -> str | None:
    cleaned = str(value or "").strip()
    return cleaned or None


def _research_feedback_payload_data(payload: KnowledgeResearchFeedbackCreate) -> dict:
    data = payload.model_dump()
    data["title"] = str(data.get("title") or "").strip()
    if not data["title"]:
        raise ValueError("research feedback title is required")
    data["researcher_code"] = _normalize_optional_text(payload.researcher_code)
    data["skill_name"] = _normalize_optional_text(payload.skill_name)
    data["business_module"] = _normalize_optional_text(payload.business_module)
    data["report_path"] = _normalize_optional_text(payload.report_path)
    data["source"] = str(payload.source or "mcp").strip() or "mcp"
    data["status"] = str(payload.status or "received").strip() or "received"
    if data.get("returned_at") is None:
        data.pop("returned_at", None)
    return data


def create_research_feedback(db: Session, payload: KnowledgeResearchFeedbackCreate) -> KnowledgeResearchFeedback:
    data = _research_feedback_payload_data(payload)
    item = KnowledgeResearchFeedback(**data)
    db.add(item)
    db.commit()
    db.refresh(item)
    return item


RESEARCH_FEEDBACK_SOURCES = {"mcp"}
RESEARCH_FEEDBACK_STATUSES = {"received", "parsed", "imported"}


# MCP 写进来的笔记：正文就是标题，一条笔记只放一个观点。
MCP_NOTE_TYPE = "mcp"
# 80 不是拍的，是 _derive_note_title 的既有边界：首行 <=80 时标题原样等于正文，
# 超过就截断加省略号，title 和 content 分家，正好是"标题就是正文"不想要的状态。
MCP_NOTE_MAX_LENGTH = 80
# 幂等窗口：模型超时重发、重试会把同一个想法写进来好几遍。
MCP_NOTE_DEDUPE_WINDOW = timedelta(minutes=5)


def create_note_from_mcp(db: Session, *, content: str, client_name: str, now: datetime | None = None) -> tuple[KnowledgeNote, bool]:
    """MCP 写入一条短笔记，返回 (笔记, 是否命中幂等)。

    入参不收分组和标签，笔记固定落到未分组并由笔记页和待办接手；
    新建时由平台按正文自动匹配已绑定标的/赛道的活跃标签，只关联命中的标签本身。

    长度和换行的限制只作用在这条 MCP 入口上，不加到通用的 create_note 上——
    H5 的笔记编辑器不限长度也允许多行，那是另一回事。
    """
    text = (content or "").strip()
    if not text:
        raise ValueError("content must not be empty")
    if "\n" in text or "\r" in text:
        raise ValueError("content must be a single line: one note holds one idea, split it into two calls")
    if len(text) > MCP_NOTE_MAX_LENGTH:
        raise ValueError(
            f"content must be at most {MCP_NOTE_MAX_LENGTH} characters, got {len(text)}; "
            "use knowledge_base.upload_research_feedback for anything longer"
        )

    moment = now or utc_now()
    existing = db.scalars(
        select(KnowledgeNote)
        .where(
            KnowledgeNote.note_type == MCP_NOTE_TYPE,
            KnowledgeNote.related_module == client_name,
            KnowledgeNote.content == text,
            KnowledgeNote.created_at >= moment - MCP_NOTE_DEDUPE_WINDOW,
        )
        .order_by(KnowledgeNote.id.desc())
        .limit(1)
    ).first()
    if existing is not None:
        return existing, True

    matched_tags = _match_entity_tags_in_text(db, text)
    matched_tag_ids = [tag.id for tag in matched_tags]
    matched_tags_by_id = {tag.id: tag for tag in matched_tags}

    # 这几个字段由平台写死，不经参数：即使以后有人给工具签名加了参数，
    # MCP 笔记也必须落在未分组并且带着来源，否则分不清哪条是模型写的。
    item = KnowledgeNote(
        title=_derive_note_title(text),
        content=text,
        note_type=MCP_NOTE_TYPE,
        group_id=None,
        related_module=client_name,
        tags=_tags_text(matched_tag_ids, matched_tags_by_id) if matched_tag_ids else None,
        status="active",
    )
    db.add(item)
    db.flush()
    for tag_id in matched_tag_ids:
        db.add(KnowledgeNoteTagRelation(note_id=item.id, tag_id=tag_id))
    db.commit()
    db.refresh(item)
    return item, False


def upload_research_feedback(
    db: Session,
    *,
    title: str,
    markdown: str,
    researcher_code: str | None = None,
    skill_name: str | None = None,
    business_module: str | None = None,
    source: str = "mcp",
    status: str = "received",
    now: datetime | None = None,
) -> tuple[KnowledgeResearchFeedback, int, int]:
    if source not in RESEARCH_FEEDBACK_SOURCES:
        raise ValueError(f"source is not allowed: {source}")
    if status not in RESEARCH_FEEDBACK_STATUSES:
        raise ValueError(f"status is not allowed: {status}")
    code = _normalize_optional_text(researcher_code)
    if code is not None and db.scalar(select(KnowledgeResearcher).where(KnowledgeResearcher.researcher_code == code)) is None:
        raise ValueError(f"researcher_code not found: {code}")
    researcher_code = code
    if title.strip().endswith("-微操报告"):
        payload = _extract_trailing_json_object(markdown)
        researcher_code = adjust_advice_service.resolve_researcher_code(db, payload.get("researcher_code"), code)
    module_name = _normalize_optional_text(business_module) or "knowledge_base"
    report, content_size = report_service.create_markdown_report_file_and_index(
        db,
        title=title,
        source_module=module_name,
        markdown=markdown,
        now=now,
    )
    feedback = create_research_feedback(
        db,
        KnowledgeResearchFeedbackCreate(
            title=title,
            report_id=report.id,
            report_path=report.file_path,
            researcher_code=researcher_code,
            skill_name=skill_name,
            business_module=business_module,
            source=source,
            status=status,
        ),
    )
    return feedback, report.id, content_size


IMPORTABLE_REPORT_TYPES = {
    SCORE_REPORT_TYPE,
    VALUATION_REPORT_TYPE,
    TREND_REPORT_TYPE,
    TRACK_TREND_REPORT_TYPE,
    ADJUST_ADVICE_REPORT_TYPE,
}


# 末尾 JSON 是数组的报告类型，其余可导入类型都是对象
JSON_ARRAY_REPORT_TYPES = {TREND_REPORT_TYPE, TRACK_TREND_REPORT_TYPE}


def is_pending_import_feedback(db: Session, item: KnowledgeResearchFeedback) -> bool:
    """待导入 = 收到后还没解析过、标题能落到一种可导入的报告类型上，且正文末尾带着能解析的 JSON。

    没有 JSON 的报告导入必然失败，留在安卓待办和 Web 一键导入里只是干扰；
    它仍在研究回流列表里，可以阅读、删除，单独点导入会提示缺 JSON。"""
    if item.status != "received" or not item.report_id:
        return False
    try:
        _, _, report_type = _parse_feedback_report_title(item.title)
    except ValueError:
        return False
    return report_type in IMPORTABLE_REPORT_TYPES and _has_trailing_json(db, item.report_id, report_type)


def _has_trailing_json(db: Session, report_id: int, report_type: str) -> bool:
    report = report_service.get_report(db, report_id)
    if report is None:
        return False
    path = report_service.resolve_report_path(report)
    try:
        payload = _extract_trailing_json_payload(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    expected = list if report_type in JSON_ARRAY_REPORT_TYPES else dict
    return isinstance(payload, expected)


def list_research_feedback(db: Session, *, pending_import: bool = False) -> list[KnowledgeResearchFeedback]:
    stmt = select(KnowledgeResearchFeedback).order_by(KnowledgeResearchFeedback.returned_at.desc(), KnowledgeResearchFeedback.id.desc())
    if not pending_import:
        return list(db.scalars(stmt))
    # 先用索引列筛掉已处理的，再逐条读报告文件判断末尾 JSON
    received = db.scalars(stmt.where(KnowledgeResearchFeedback.status == "received"))
    return [item for item in received if is_pending_import_feedback(db, item)]


def pending_import_feedback_summary(db: Session) -> dict:
    """待办计数：口径与 list_research_feedback(pending_import=True) 一致。"""
    items = list_research_feedback(db, pending_import=True)
    times = [item.returned_at or item.created_at for item in items]
    return {"count": len(items), "oldest_at": min(times) if times else None}


def _inbox_note_conditions() -> tuple:
    """待办里的笔记：MCP 写入、尚未分组的有效笔记。自己随手记的未分组笔记在笔记页整理，不算待办。"""
    return (KnowledgeNote.status == "active", KnowledgeNote.group_id.is_(None), KnowledgeNote.note_type == "mcp")


def inbox_notes_summary(db: Session) -> dict:
    count, oldest_at = db.execute(select(func.count(KnowledgeNote.id), func.min(KnowledgeNote.created_at)).where(*_inbox_note_conditions())).one()
    return {"count": int(count or 0), "oldest_at": oldest_at}


def get_research_feedback(db: Session, feedback_id: int) -> KnowledgeResearchFeedback | None:
    return db.get(KnowledgeResearchFeedback, feedback_id)


def update_research_feedback(
    db: Session,
    item: KnowledgeResearchFeedback,
    payload: KnowledgeResearchFeedbackCreate,
) -> KnowledgeResearchFeedback:
    data = _research_feedback_payload_data(payload)
    for key, value in data.items():
        setattr(item, key, value)
    db.commit()
    db.refresh(item)
    return item


def delete_research_feedback(db: Session, item: KnowledgeResearchFeedback) -> KnowledgeResearchFeedback:
    """只删除回流索引记录，报告本身仍留在报告库，由报告库自行管理。"""
    db.delete(item)
    db.commit()
    return item


def import_research_feedback(db: Session, feedback_id: int) -> dict:
    feedback = get_research_feedback(db, feedback_id)
    if feedback is None:
        raise ValueError("research feedback not found")
    company_name, report_time, report_type = _parse_feedback_report_title(feedback.title)
    if not feedback.report_id:
        raise ValueError("research feedback report_id is required")
    if report_type == SCORE_REPORT_TYPE:
        existing = stock_service.get_score_by_report(db, feedback.report_id)
        if existing is not None:
            stock_service.ensure_score_import_enabled(db, {"continuity": True} if existing.continuity_json else {})
            return _complete_score_feedback(db, feedback, company_name, existing)
    report = report_service.get_report(db, feedback.report_id)
    if report is None:
        raise ValueError("report not found")
    report_path = report_service.resolve_report_path(report)
    if not report_path.exists():
        raise ValueError("report file not found")
    content = report_path.read_text(encoding="utf-8")
    if report_type == TREND_REPORT_TYPE:
        return _import_trend_feedback(db, feedback, report_time, _extract_trailing_json_array(content))
    if report_type == TRACK_TREND_REPORT_TYPE:
        return _import_track_trend_feedback(db, feedback, report_time, _extract_trailing_json_array(content))
    payload = _extract_trailing_json_object(content)
    if report_type == ADJUST_ADVICE_REPORT_TYPE:
        return _import_adjust_advice_feedback(db, feedback, payload)
    if report_type == SCORE_REPORT_TYPE:
        return _import_score_feedback(db, feedback, company_name, report_time, payload)
    if report_type == VALUATION_REPORT_TYPE:
        return _import_valuation_feedback(db, feedback, company_name, payload)
    raise ValueError("未识别可导入的报告类型")


def _import_score_feedback(
    db: Session,
    feedback: KnowledgeResearchFeedback,
    company_name: str,
    report_time: date,
    raw_payload: dict,
) -> dict:
    stock_service.ensure_score_import_enabled(db, raw_payload)
    payload = _normalize_score_import_payload(raw_payload)
    stock = _resolve_score_import_stock(db, payload["company_code"])
    if "report_time" in raw_payload and _import_date_field(raw_payload["report_time"], "report_time") != report_time:
        raise ValueError("JSON report_time 与报告标题日期不一致")
    if {"previous_snapshot_id", "previous_report_id"} & raw_payload.keys():
        raise ValueError("比较来源须使用 continuity.previous_report_id")
    new_fields = {"continuity": raw_payload["continuity"]} if "continuity" in raw_payload else {}
    if new_fields and payload.get("researcher_code") != feedback.researcher_code:
        raise ValueError("新格式 researcher_code 与回流研究员不一致")
    values = {key: payload[key] for key in SCORE_IMPORT_FIELDS if key != "company_code"}
    values.update(report_time=report_time, researcher_code=payload.get("researcher_code") or feedback.researcher_code, **new_fields)
    try:
        score = stock_service.create_score(
            db, stock.id, StockScoreSnapshotCreate(**values), report_id=feedback.report_id, commit=False,
        )
        return _complete_score_feedback(db, feedback, company_name, score)
    except IntegrityError as exc:
        db.rollback()
        constraint = getattr(getattr(exc.orig, "diag", None), "constraint_name", None)
        duplicate = constraint == "uq_stock_score_snapshot_report_id" or "UNIQUE constraint failed: stock_score_snapshot.report_id" in str(exc.orig)
        existing = stock_service.get_score_by_report(db, feedback.report_id) if duplicate else None
        if existing is None:
            raise
        return _complete_score_feedback(db, feedback, company_name, existing)
    except Exception:
        db.rollback()
        raise


def _complete_score_feedback(db: Session, feedback: KnowledgeResearchFeedback, company_name: str, score) -> dict:
    result = {
        "target": "stock_score_snapshot",
        "message": "评分导入成功",
        "company_name": company_name,
        "score": stock_service.read_score_rows(db, [score])[0],
    }
    feedback.status = "parsed"
    db.commit()
    return result


def _import_valuation_feedback(
    db: Session,
    feedback: KnowledgeResearchFeedback,
    company_name: str,
    raw_payload: dict,
) -> dict:
    payload = _normalize_valuation_import_payload(raw_payload, feedback)
    stock = _resolve_import_stock(db, payload["company_code"], target="估值")
    valuation = stock_service.create_valuation(
        db,
        stock.id,
        StockValuationSnapshotCreate(
            company=payload["company"],
            company_code=payload["company_code"],
            report_period=payload["report_period"],
            report_release_date=payload["report_release_date"],
            current_market_value=payload["current_market_value"],
            financial_performance_json=_json_text(payload["financial_performance"]),
            trend_reference_json=_json_text(payload["trend_reference"]),
            guidance_check_json=_json_text(payload["guidance_check"]),
            quarter_performance=payload["quarter_performance"],
            quarter_main_reason=payload["quarter_main_reason"],
            profit_model_json=_json_text(payload["profit_model"]),
            fcf_model_json=_json_text(payload["fcf_model"]),
            revenue_model_json=_json_text(payload["revenue_model"]),
            valuation_assumptions_json=(
                _json_text(payload["valuation_assumptions"]) if payload["valuation_assumptions"] else None
            ),
            primary_model=payload["primary_model"],
            expected_market_value_3y=payload["expected_market_value_3y"],
            expectation_gap_rate=payload["expectation_gap_rate"],
            analysis_date=payload["analysis_date"],
            researcher=payload["researcher_code"],
        ),
    )
    feedback.status = "parsed"
    db.commit()
    db.refresh(feedback)
    return {
        "target": "stock_valuation_snapshot",
        "message": "估值导入成功",
        "company_name": company_name,
        "valuation": stock_service._valuation_snapshot_dict(valuation),
    }


def _import_trend_feedback(
    db: Session,
    feedback: KnowledgeResearchFeedback,
    report_time: date,
    items: list,
) -> dict:
    """趋势报告的最终 JSON 永远是数组，单标的就是长度 1 的数组，因此只有这一条导入路径。"""
    if not items:
        raise ValueError("趋势报告末尾的 JSON 数组为空")
    trends: list[dict] = []
    failures: list[dict] = []
    for index, item in enumerate(items):
        if not isinstance(item, dict):
            failures.append({"index": index, "error": "数组元素必须是 JSON 对象"})
            continue
        try:
            payload = _normalize_trend_import_payload(db, item, feedback, report_time)
            stock = _resolve_trend_stock(db, item)
            trend = stock_service.create_trend(db, stock.id, StockTrendSnapshotCreate(**payload))
        except Exception as exc:  # 单条失败不影响其余条目
            db.rollback()
            failures.append({"index": index, "stock": _trend_item_label(item), "error": str(exc)})
            continue
        trends.append(stock_service._trend_snapshot_dict(trend))
    if not trends:
        detail = "；".join(f"第 {row['index'] + 1} 条 {row.get('stock') or ''}：{row['error']}" for row in failures[:5])
        raise ValueError(f"趋势报告全部导入失败：{detail}")
    feedback.status = "parsed"
    db.commit()
    db.refresh(feedback)
    return {
        "target": "stock_trend_snapshot",
        "message": f"趋势导入完成：成功 {len(trends)} 个，失败 {len(failures)} 个",
        "success_count": len(trends),
        "failure_count": len(failures),
        "failures": failures,
        "trends": trends,
    }


def _import_adjust_advice_feedback(db: Session, feedback: KnowledgeResearchFeedback, payload: dict) -> dict:
    """微操报告整份成功或整份失败：持仓判断是一个整体，缺一只就没法复盘组合层面的取舍。"""
    try:
        advice = adjust_advice_service.import_advice(
            db,
            payload,
            feedback_id=feedback.id,
            report_id=feedback.report_id,
            researcher_code=feedback.researcher_code,
        )
        feedback.researcher_code = advice.researcher_code
        feedback.status = "parsed"
        db.commit()
    except Exception:
        db.rollback()
        raise
    db.refresh(feedback)
    result = adjust_advice_service.advice_dict(db, advice)
    alert_count = sum(1 for item in result["items"] if item["risk_level"] in adjust_advice_service.ALERT_RISK_LEVELS)
    return {
        "target": "portfolio_adjust_advice",
        "message": f"微操报告导入成功：{len(result['items'])} 只持仓，{alert_count} 条风险警示",
        "advice": result,
    }


def _import_track_trend_feedback(
    db: Session,
    feedback: KnowledgeResearchFeedback,
    report_time: date,
    items: list,
) -> dict:
    """赛道趋势报告的最终 JSON 永远是数组，单赛道就是长度 1 的数组，因此只有这一条导入路径。"""
    if not items:
        raise ValueError("赛道趋势报告末尾的 JSON 数组为空")
    snapshots: list[dict] = []
    failures: list[dict] = []
    for index, item in enumerate(items):
        if not isinstance(item, dict):
            failures.append({"index": index, "error": "数组元素必须是 JSON 对象"})
            continue
        try:
            track = _resolve_track_trend_track(db, item)
            payload = _normalize_track_trend_import_payload(item, feedback, report_time)
            snapshot = track_service.create_trend_snapshot(db, track.id, TrackTrendSnapshotCreate(**payload))
        except Exception as exc:  # 单条失败不影响其余条目
            db.rollback()
            failures.append({"index": index, "track": _track_trend_item_label(item), "error": str(exc)})
            continue
        snapshots.append(track_service._trend_snapshot_dict(snapshot))
    if not snapshots:
        detail = "；".join(f"第 {row['index'] + 1} 条 {row.get('track') or ''}：{row['error']}" for row in failures[:5])
        raise ValueError(f"赛道趋势报告全部导入失败：{detail}")
    feedback.status = "parsed"
    db.commit()
    db.refresh(feedback)
    return {
        "target": "track_trend_snapshot",
        "message": f"赛道趋势导入完成：成功 {len(snapshots)} 条，失败 {len(failures)} 条",
        "success_count": len(snapshots),
        "failure_count": len(failures),
        "failures": failures,
        "snapshots": snapshots,
    }


def _track_trend_item_label(item: dict) -> str | None:
    return _normalize_optional_text(str(item.get("track_name") or item.get("track_id") or ""))


def _resolve_track_trend_track(db: Session, item: dict) -> Track:
    """赛道是快照的身份，解析不到必须报错：这里和 stock_trend_snapshot 的 track_id 不同，
    那边赛道只是附属标签，匹配不上留空即可，这里留空整条快照就没有归属。也不自动建赛道。"""
    track_id = item.get("track_id")
    if track_id is not None and not (isinstance(track_id, str) and not track_id.strip()):
        try:
            resolved_id = int(track_id)
        except Exception as exc:
            raise ValueError("track_id 必须是整数") from exc
        track = db.get(Track, resolved_id)
        if track is None:
            raise ValueError(f"未找到赛道: track_id={resolved_id}")
        return track
    name = _normalize_optional_text(str(item.get("track_name") or ""))
    if not name:
        raise ValueError("赛道导入缺少字段: track_id 或 track_name")
    track = db.scalar(select(Track).where(Track.name == name))
    if track is None:
        raise ValueError(f"未找到赛道: {name}（赛道需先在平台建好，导入不会自动创建）")
    return track


def _normalize_track_trend_import_payload(payload: dict, feedback: KnowledgeResearchFeedback, report_time: date) -> dict:
    for field in TRACK_TREND_REQUIRED_FIELDS:
        value = payload.get(field)
        if value is None or (isinstance(value, str) and not value.strip()):
            raise ValueError(f"赛道趋势导入缺少字段: {field}")

    research_date = _import_date_field(payload.get("research_date"), "research_date")
    if research_date != report_time:
        raise ValueError(f"research_date 与报告标题日期不一致: {research_date} != {report_time}")

    normalized: dict[str, Any] = {
        "research_date": research_date,
        "researcher_code": _normalize_optional_text(str(payload.get("researcher_code") or feedback.researcher_code or "")),
        "report_id": feedback.report_id,
    }
    present_scores = [field for field in TRACK_SCORE_FIELDS if payload.get(field) is not None]
    if present_scores and len(present_scores) != len(TRACK_SCORE_FIELDS):
        missing_scores = [field for field in TRACK_SCORE_FIELDS if payload.get(field) is None]
        raise ValueError(f"赛道六维评分必须全部提供或全部省略/null，缺少评分字段: {', '.join(missing_scores)}")
    for field in TRACK_SCORE_FIELDS:
        normalized[field] = _track_trend_import_score(payload[field], field) if present_scores else None
    for field, allowed in TRACK_TREND_ENUM_FIELDS.items():
        value = str(payload.get(field) or "").strip().lower()
        if not value:
            normalized[field] = None
            continue
        if value not in allowed:
            raise ValueError(f"{field} 必须是 {'、'.join(sorted(allowed))}")
        normalized[field] = value
    for field in TRACK_TREND_REQUIRED_FIELDS:
        if field in TRACK_TREND_ENUM_FIELDS and normalized.get(field) is None:
            raise ValueError(f"赛道趋势导入缺少字段: {field}")
    for field in TRACK_TREND_TEXT_FIELDS:
        normalized[field] = _normalize_optional_text(str(payload.get(field) or ""))
    for source_field, column in TRACK_TREND_JSON_FIELDS.items():
        value = payload.get(source_field)
        if source_field == "cycle_views" and value is not None and not isinstance(value, dict):
            raise ValueError("cycle_views 必须是包含 short/mid/long 周期判断的对象")
        if value is None or value == [] or value == {}:
            normalized[column] = None
            continue
        normalized[column] = _json_text(value)
    verification_date = payload.get("next_verification_date")
    normalized["next_verification_date"] = (
        _import_date_field(verification_date, "next_verification_date") if verification_date is not None else None
    )
    _assert_track_trend_field_lengths(normalized)
    return normalized


def _track_trend_import_score(value: Any, field: str) -> float:
    """六维评分必须是 0—10 的数字。

    超范围直接报错而不是夹到边界：分数越界说明研究员用的是别的量纲，静默夹到 10 会把
    这条误差原样写进评级和角标，人却看不出来。
    """
    if isinstance(value, bool):
        raise ValueError(f"{field} 必须是数字，不能是布尔值")
    try:
        score = float(value)
    except (TypeError, ValueError):
        raise ValueError(f"{field} 必须是 {SCORE_MIN:.0f}—{SCORE_MAX:.0f} 的数字，收到：{value!r}") from None
    if not SCORE_MIN <= score <= SCORE_MAX:
        raise ValueError(f"{field} 超出范围：{score}，应在 {SCORE_MIN:.0f}—{SCORE_MAX:.0f} 之间")
    return round(score, 2)


def _assert_track_trend_field_lengths(normalized: dict) -> None:
    for field, limit in TRACK_TREND_COLUMN_LIMITS.items():
        value = normalized.get(field)
        if isinstance(value, str) and len(value) > limit:
            raise ValueError(f"{field} 超长：{len(value)} 字，上限 {limit} 字")


def _trend_item_label(item: dict) -> str | None:
    return _normalize_optional_text(str(item.get("company_code") or item.get("stock_id") or ""))


def _resolve_trend_stock(db: Session, item: dict) -> Stock:
    """报告直接带 stock_id 时优先用它，缺失时再按 company_code 反查。"""
    stock_id = item.get("stock_id")
    if stock_id is not None and not (isinstance(stock_id, str) and not stock_id.strip()):
        try:
            resolved_id = int(stock_id)
        except Exception as exc:
            raise ValueError("stock_id 必须是整数") from exc
        stock = db.get(Stock, resolved_id)
        if stock is None:
            raise ValueError(f"未找到股票: stock_id={resolved_id}")
        return stock
    return _resolve_import_stock(db, item.get("company_code"), target="趋势")


def _normalize_trend_import_payload(db: Session, payload: dict, feedback: KnowledgeResearchFeedback, report_time: date) -> dict:
    for field in TREND_REQUIRED_FIELDS:
        value = payload.get(field)
        if value is None or (isinstance(value, str) and not value.strip()):
            raise ValueError(f"趋势导入缺少字段: {field}")

    research_date = _import_date_field(payload.get("research_date"), "research_date")
    if research_date != report_time:
        raise ValueError(f"research_date 与报告标题日期不一致: {research_date} != {report_time}")

    trend_level = str(payload.get("trend_level") or "").strip().upper()
    if trend_level not in TREND_LEVELS:
        raise ValueError(f"trend_level 必须是 {'、'.join(sorted(TREND_LEVELS))}")

    suggested_group = str(payload.get("suggested_group") or "").strip().lower()
    if suggested_group and suggested_group not in SUGGESTED_GROUPS:
        raise ValueError(f"suggested_group 必须是 {'、'.join(sorted(SUGGESTED_GROUPS))}")

    market_data_date = payload.get("market_data_date")
    normalized: dict[str, Any] = {
        "research_date": research_date,
        "trend_level": trend_level,
        "suggested_group": suggested_group or None,
        "priority_rank": _trend_import_priority_rank(payload.get("priority_rank")),
        "researcher_code": _normalize_optional_text(str(payload.get("researcher_code") or feedback.researcher_code or "")),
        "market_data_date": None
        if market_data_date is None or (isinstance(market_data_date, str) and not market_data_date.strip())
        else _import_date_field(market_data_date, "market_data_date"),
        "report_id": feedback.report_id,
    }
    for field in TREND_TEXT_FIELDS:
        normalized[field] = _normalize_optional_text(str(payload.get(field) or ""))
    normalized["track_id"] = _resolve_trend_track_id(db, normalized["main_track"])
    _assert_trend_field_lengths(normalized)
    return normalized


def _assert_trend_field_lengths(normalized: dict) -> None:
    for field, limit in TREND_COLUMN_LIMITS.items():
        value = normalized.get(field)
        if isinstance(value, str) and len(value) > limit:
            raise ValueError(f"{field} 超长：{len(value)} 字，上限 {limit} 字")


def _resolve_trend_track_id(db: Session, main_track: str | None) -> int | None:
    """赛道按名称精确匹配；匹配不到只留 main_track 文本，不报错也不新建赛道。"""
    if not main_track:
        return None
    return db.scalar(select(Track.id).where(Track.name == main_track))


def _trend_import_priority_rank(value: Any) -> int | None:
    """priority_rank 只在做过全池排名时才有值，未排名时为 null。"""
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    if isinstance(value, bool):
        raise ValueError("priority_rank 必须是正整数或 null")
    try:
        rank = int(value)
    except Exception as exc:
        raise ValueError("priority_rank 必须是正整数或 null") from exc
    if rank <= 0:
        raise ValueError("priority_rank 必须是正整数或 null")
    return rank


def _parse_feedback_report_title(title: str) -> tuple[str, date, str]:
    """标题格式 研究对象-YYYY-MM-DD-报告类型。研究对象只是标签，标的一律从正文 JSON 解析。"""
    match = SCORE_REPORT_TITLE_RE.match(str(title or "").strip())
    if not match:
        raise ValueError("未识别可导入的报告类型")
    subject, report_date, report_type = match.groups()
    try:
        parsed_date = date.fromisoformat(report_date)
    except ValueError as exc:
        raise ValueError("报告标题日期格式必须为 YYYY-MM-DD") from exc
    report_type = report_type.strip()
    if report_type == "趋势研究":
        report_type = TREND_REPORT_TYPE
    return subject.strip(), parsed_date, report_type


def _extract_trailing_json_array(markdown: str) -> list:
    payload = _extract_trailing_json_payload(markdown)
    if not isinstance(payload, list):
        raise ValueError("趋势报告末尾的 JSON 必须是数组")
    return payload


def _normalize_score_import_payload(payload: dict) -> dict:
    normalized: dict[str, Any] = {}
    for field in SCORE_IMPORT_FIELDS:
        value = payload.get(field)
        if value is None or (isinstance(value, str) and not value.strip()):
            raise ValueError(f"评分导入缺少字段: {field}")
        normalized[field] = value
    for field in [
        "business_moat_score",
        "management_score",
        "governance_score",
        "strategy_score",
        "certainty_score",
        "growth_score",
        "total_score",
    ]:
        normalized[field] = _score_import_float(payload.get(field), field)
    normalized["company_code"] = _bare_company_code(payload.get("company_code"))
    normalized["investment_level"] = str(payload.get("investment_level") or "").strip()
    normalized["core_logic"] = str(payload.get("core_logic") or "").strip()
    normalized["primary_risk"] = str(payload.get("primary_risk") or "").strip()
    normalized["researcher_code"] = _normalize_optional_text(str(payload.get("researcher_code") or ""))
    return normalized


def _normalize_valuation_import_payload(payload: dict, feedback: KnowledgeResearchFeedback) -> dict:
    if payload.get("error"):
        raise ValueError(str(payload["error"]))
    normalized: dict[str, Any] = {}
    for field in VALUATION_IMPORT_FIELDS:
        value = payload.get(field)
        if value is None or (isinstance(value, str) and not value.strip()):
            raise ValueError(f"估值导入缺少字段: {field}")
        normalized[field] = value
    normalized["company"] = str(payload.get("company") or "").strip()
    normalized["company_code"] = _normalize_company_code(payload.get("company_code"))
    normalized["report_period"] = str(payload.get("report_period") or "").strip()
    normalized["report_release_date"] = _import_date_field(payload.get("report_release_date"), "report_release_date")
    normalized["current_market_value"] = _valuation_import_positive_float(payload.get("current_market_value"), "current_market_value")
    normalized["financial_performance"] = _valuation_import_object(payload.get("financial_performance"), "financial_performance")
    normalized["trend_reference"] = _valuation_import_object(payload.get("trend_reference"), "trend_reference")
    normalized["guidance_check"] = _valuation_import_object(payload.get("guidance_check"), "guidance_check")
    normalized["quarter_performance"] = str(payload.get("quarter_performance") or "").strip()
    normalized["quarter_main_reason"] = str(payload.get("quarter_main_reason") or "").strip()
    normalized["profit_model"] = _valuation_import_object(payload.get("profit_model"), "profit_model")
    normalized["fcf_model"] = _valuation_import_object(payload.get("fcf_model"), "fcf_model")
    normalized["revenue_model"] = _valuation_import_object(payload.get("revenue_model"), "revenue_model")
    primary_model = str(payload.get("primary_model") or "").strip()
    if primary_model not in {"profit", "fcf", "revenue"}:
        raise ValueError("primary_model 必须是 profit、fcf 或 revenue")
    normalized["primary_model"] = primary_model
    normalized["expected_market_value_3y"] = _valuation_import_float(payload.get("expected_market_value_3y"), "expected_market_value_3y")
    normalized["expectation_gap_rate"] = round(normalized["expected_market_value_3y"] / normalized["current_market_value"] - 1, 6)
    normalized["valuation_assumptions"] = _valuation_import_assumptions(payload.get("valuation_assumptions"))
    normalized["analysis_date"] = _import_date_field(payload.get("analysis_date"), "analysis_date")
    normalized["researcher_code"] = _normalize_optional_text(str(payload.get("researcher_code") or feedback.researcher_code or "")) or "valuator_001"
    return normalized


# 报告里的 company_code 可能带交易所后缀（601689.SH）：研究侧的书写习惯不统一，
# 后缀只是同一只股票的另一种写法，不该在导入口被拒。落库和反查一律用纯数字代码。
EXCHANGE_CODE_SUFFIXES = frozenset({"SH", "SZ", "BJ"})


def _bare_company_code(value: Any) -> str:
    code = str(value or "").strip().upper()
    prefix, separator, suffix = code.partition(".")
    return prefix if separator and suffix in EXCHANGE_CODE_SUFFIXES else code


def _normalize_company_code(value: Any) -> str:
    code = _bare_company_code(value)
    if not code:
        raise ValueError("估值导入缺少字段: company_code")
    if not code.isdigit():
        raise ValueError("company_code 必须为纯数字，或纯数字加 .SH/.SZ/.BJ 后缀")
    return code


def _import_date_field(value: Any, field: str) -> date:
    if isinstance(value, date) and not isinstance(value, datetime):
        return value
    try:
        return date.fromisoformat(str(value or "").strip())
    except ValueError as exc:
        raise ValueError(f"{field} 必须是 YYYY-MM-DD") from exc


VALUATION_ASSUMPTION_RESULTS = {"超预期", "符合预期", "不如预期"}


def _valuation_import_assumptions(value: Any) -> dict | None:
    """估值假设：选填，缺失返回 None。

    不进 VALUATION_IMPORT_FIELDS 的必填校验——这个字段是后加的，老的执行方式不带它，
    当成必填会把整份报告的导入一起打挂。缺失和结构不对都退化成 None，正文照样入库，
    只是这一期没有可供下一期对照的假设。

    填了就按最小结构裁一遍：只收认识的键，result 限定三档，避免研究员自由发挥出
    第四种说法，下一期没法比较。
    """
    if not isinstance(value, dict):
        return None
    previous_period = _normalize_optional_text(value.get("previous_period"))
    last_assumptions_vs_actual = []
    for item in value.get("last_assumptions_vs_actual") or []:
        if not isinstance(item, dict):
            continue
        metric = _normalize_optional_text(item.get("metric"))
        if not metric:
            continue
        result = _normalize_optional_text(item.get("result"))
        last_assumptions_vs_actual.append(
            {
                "metric": metric,
                "assumed": _normalize_optional_text(item.get("assumed")),
                "actual": _normalize_optional_text(item.get("actual")),
                "result": result if result in VALUATION_ASSUMPTION_RESULTS else None,
            }
        )
    current_assumptions = []
    for item in value.get("current_assumptions") or []:
        if not isinstance(item, dict):
            continue
        metric = _normalize_optional_text(item.get("metric"))
        if not metric:
            continue
        current_assumptions.append({"metric": metric, "assumed": _normalize_optional_text(item.get("assumed"))})
    if not last_assumptions_vs_actual and not current_assumptions and previous_period is None:
        return None
    return {
        "previous_period": previous_period,
        "last_assumptions_vs_actual": last_assumptions_vs_actual,
        "current_assumptions": current_assumptions,
    }


def _valuation_import_float(value: Any, field: str) -> float:
    if isinstance(value, bool):
        raise ValueError(f"{field} 必须是数值")
    try:
        return float(value)
    except Exception as exc:
        raise ValueError(f"{field} 必须是数值") from exc


def _valuation_import_positive_float(value: Any, field: str) -> float:
    number = _valuation_import_float(value, field)
    if number <= 0:
        raise ValueError(f"{field} 必须大于 0")
    return number


def _valuation_import_object(value: Any, field: str) -> dict:
    if not isinstance(value, dict):
        raise ValueError(f"{field} 必须是 JSON 对象")
    return value


def _json_text(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False)


def _score_import_float(value: Any, field: str) -> float:
    try:
        return round(score_number(value), 4)
    except ValueError as exc:
        raise ValueError(f"{field} 必须是 0-10 数值") from exc


def _resolve_score_import_stock(db: Session, company_code: str) -> Stock:
    return _resolve_import_stock(db, company_code, target="评分")


def _resolve_import_stock(db: Session, company_code: str, *, target: str) -> Stock:
    code = _bare_company_code(company_code)
    if not code:
        raise ValueError(f"{target}导入缺少字段: company_code")
    rows = list(db.scalars(select(Stock).where(Stock.stock_code == code).order_by(Stock.id.asc())))
    if not rows:
        raise ValueError(f"未找到股票: {code}")
    if len(rows) > 1:
        raise ValueError(f"匹配到多个股票: {code}")
    return rows[0]


def _note_payload_data(
    payload: KnowledgeNoteCreate,
    tags_by_id: dict[int, Tag],
    *,
    tag_ids: list[int] | None = None,
) -> dict:
    data = payload.model_dump(exclude={"tag_ids"})
    content = str(data.get("content") or "")
    data["content"] = content
    title = str(data.get("title") or "").strip()
    data["title"] = title or _derive_note_title(content)
    effective_tag_ids = payload.tag_ids if tag_ids is None else tag_ids
    data["tags"] = _tags_text(effective_tag_ids, tags_by_id) if effective_tag_ids else data.get("tags")
    return data


def _derive_note_title(content: str) -> str:
    first_line = next((line.strip() for line in content.splitlines() if line.strip()), "未命名笔记")
    return f"{first_line[:80]}..." if len(first_line) > 80 else first_line


def _replace_note_tags(db: Session, item: KnowledgeNote, tag_ids: list[int]) -> None:
    unique_tag_ids = list(dict.fromkeys(tag_ids))
    db.execute(delete(KnowledgeNoteTagRelation).where(KnowledgeNoteTagRelation.note_id == item.id))
    for tag_id in unique_tag_ids:
        db.add(KnowledgeNoteTagRelation(note_id=item.id, tag_id=tag_id))
    db.commit()


def _active_tags_by_id_or_raise(db: Session, tag_ids: list[int]) -> dict[int, Tag]:
    unique_tag_ids = list(dict.fromkeys(tag_ids))
    if not unique_tag_ids:
        return {}
    tags = list(db.scalars(select(Tag).where(Tag.id.in_(unique_tag_ids), Tag.status == "active")))
    by_id = {tag.id: tag for tag in tags}
    missing_ids = [tag_id for tag_id in unique_tag_ids if tag_id not in by_id]
    if missing_ids:
        raise ValueError(f"tag not found or inactive: {missing_ids[0]}")
    return by_id


def _tags_text(tag_ids: list[int], by_id: dict[int, Tag]) -> str:
    unique_tag_ids = list(dict.fromkeys(tag_ids))
    return " ".join(f"#{by_id[tag_id].name}" for tag_id in unique_tag_ids if tag_id in by_id)
