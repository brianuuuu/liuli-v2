from collections import defaultdict
from datetime import timedelta

from sqlalchemy import func, select, tuple_, update
from sqlalchemy.orm import Session

from invest_assistant.modules.alert_center.models import AlertEvent, AlertRule
from invest_assistant.modules.alert_center.schemas import AlertRuleCreate
from invest_assistant.modules.basic.job_center.models import JobConfig, JobRunLog
from invest_assistant.modules.basic.job_center.types import JobResult
from invest_assistant.modules.market_radar.service import (
    latest_heat_stat_time, latest_tag_heats, min_ranking_hits, rank_change_reference_stat_time, tag_rank_positions,
)
from invest_assistant.modules.market_radar.tag_identities import OWNERS, id_batches
from invest_assistant.shared.db_types import loads_json
from invest_assistant.shared.pagination import Page, page_from_statement
from invest_assistant.shared.time_utils import utc_now

JOB_FAILURE_STARTUP_LOOKBACK_MINUTES = 15

# 任务失败水位线只存在进程内存里：worker 重启即清空，停机期间积压的失败不会被补报。
_JOB_FAILURE_WATERMARKS: dict[int, int] = {}


def reset_job_failure_watermarks() -> None:
    _JOB_FAILURE_WATERMARKS.clear()


def create_rule(db: Session, payload: AlertRuleCreate, user_id: int | None) -> AlertRule:
    item = AlertRule(**payload.model_dump(), user_id=user_id, status="active")
    db.add(item)
    db.commit()
    db.refresh(item)
    return item


def list_rules(db: Session) -> list[AlertRule]:
    return list(db.scalars(select(AlertRule).where(AlertRule.status == "active").order_by(AlertRule.id.desc())))


def list_events(db: Session) -> list[AlertEvent]:
    return list(db.scalars(select(AlertEvent).order_by(AlertEvent.event_time.desc(), AlertEvent.id.desc())))


def list_events_page(
    db: Session,
    limit: int | None = 50,
    offset: int = 0,
    statuses: list[str] | None = None,
) -> Page[AlertEvent]:
    stmt = select(AlertEvent).order_by(AlertEvent.event_time.desc(), AlertEvent.id.desc())
    if statuses:
        stmt = stmt.where(AlertEvent.status.in_(statuses))
    return page_from_statement(db, stmt, limit=limit, offset=offset)


def event_stats(db: Session) -> dict[str, int]:
    rows = db.execute(select(AlertEvent.status, func.count(AlertEvent.id)).group_by(AlertEvent.status)).all()
    stats = {"total": 0, "unread": 0, "read": 0, "handled": 0}
    for status, count in rows:
        value = int(count or 0)
        stats["total"] += value
        if status in stats:
            stats[str(status)] += value
    stats["unhandled"] = stats["unread"] + stats["read"]
    return stats


def create_event(db: Session, *, title: str, message: str, event_level: str = "warning") -> AlertEvent:
    """供其他模块直接发出一条未读预警（不挂规则），提交交给调用方，与业务写入同一事务。"""
    event = AlertEvent(rule_id=None, event_level=event_level, title=title[:255], message=message, status="unread")
    db.add(event)
    db.flush()
    return event


def get_event(db: Session, event_id: int) -> AlertEvent | None:
    return db.get(AlertEvent, event_id)


def mark_event(db: Session, event: AlertEvent, status: str) -> AlertEvent:
    event.status = status
    db.commit()
    db.refresh(event)
    return event


def delete_event(db: Session, event: AlertEvent) -> None:
    db.delete(event)
    db.commit()


def mark_all_unread_events_read(db: Session) -> int:
    result = db.execute(update(AlertEvent).where(AlertEvent.status == "unread").values(status="read"))
    db.commit()
    return int(result.rowcount or 0)


def set_rule_enabled(db: Session, rule: AlertRule, enabled: bool) -> AlertRule:
    rule.enabled = enabled
    db.commit()
    db.refresh(rule)
    return rule


def delete_rule(db: Session, rule: AlertRule) -> AlertRule:
    rule.status = "deleted"
    rule.enabled = False
    db.commit()
    db.refresh(rule)
    return rule


def evaluate_rules(db: Session) -> JobResult:
    rules = list(db.scalars(select(AlertRule).where(AlertRule.enabled.is_(True), AlertRule.status == "active")))
    events = _heat_events(db, rules)
    skipped = len(rules) - len(events)
    for rule in rules:
        if rule.rule_type == "job_failure":
            failures = _evaluate_job_failure_rule(db, rule)
            if failures:
                skipped -= 1
                events.extend(failures)
    db.add_all(events)
    db.commit()
    return JobResult(
        success=True,
        message=f"evaluated {len(rules)} alert rules",
        processed_count=len(rules),
        inserted_count=len(events),
        skipped_count=skipped,
    )


def _heat_events(db: Session, rules: list[AlertRule]) -> list[AlertEvent]:
    groups = defaultdict(list)
    for rule in rules:
        if rule.rule_type == "heat" and rule.target_type in OWNERS and rule.target_id is not None:
            condition = loads_json(rule.condition_json) or {}
            groups[rule.target_type, str(condition.get("window") or "24h")].append((rule, condition))

    stat = latest_heat_stat_time(db) if groups else None
    if stat is None:
        return []
    events = []
    for (kind, window), group in groups.items():
        rows = latest_tag_heats(db, kind, window, {rule.target_id for rule, _ in group}, stat)
        candidates = []
        for rule, condition in group:
            row = rows.get(rule.target_id)
            if row is None or row.heat_score < float(condition.get("min_heat") or 0):
                continue
            if row.trigger_count < int(condition.get("min_trigger_count") or 0):
                continue
            title = f"{row.name} 热度达到 {row.heat_score:.1f}"
            candidates.append((rule, condition, row, title))

        open_events = {
            (rule_id, title)
            for batch in id_batches((rule.id, title) for rule, _, _, title in candidates)
            for rule_id, title in db.execute(select(AlertEvent.rule_id, AlertEvent.title).where(
                tuple_(AlertEvent.rule_id, AlertEvent.title).in_(batch), AlertEvent.status.in_(("unread", "read"))
            ))
        }
        pending = [item for item in candidates if (item[0].id, item[3]) not in open_events]
        ids = {row.tag_id for _, _, row, _ in pending if row.trigger_count >= min_ranking_hits(window)}
        previous = rank_change_reference_stat_time(db, window, stat) if ids else None
        ranks = tag_rank_positions(db, kind, window, ids, [stat, previous] if previous else [stat])
        for rule, condition, row, title in pending:
            rank = ranks.get((row.tag_id, stat))
            before = ranks.get((row.tag_id, previous))
            change = before - rank if before is not None and rank is not None else None
            minimum = condition.get("min_rank_change")
            if minimum is not None and (change is None or change < int(minimum)):
                continue

            message = f"{row.name} 在 {window} 窗口热度 {row.heat_score:.1f}，标签命中 {row.trigger_count} 次"
            if rank is not None:
                category = {"stock": "标的", "track": "赛道", "hotword": "热词"}[kind]
                message += f"，{category}排名 {rank}"
            if change is not None:
                message += f"，排名变化 {change:+d}"
            events.append(AlertEvent(
                rule_id=rule.id, event_level=str(condition.get("event_level") or "warning"),
                title=title, message=message + "。", status="unread",
            ))
    return events


def _initial_job_failure_watermark(db: Session) -> int:
    """worker 启动后的首个水位线：只回看最近一小段时间，既不补报停机期间的积压，也保得住崩溃前后的失败。"""
    cutoff = utc_now() - timedelta(minutes=JOB_FAILURE_STARTUP_LOOKBACK_MINUTES)
    return int(db.scalar(select(func.max(JobRunLog.id)).where(JobRunLog.finished_at < cutoff)) or 0)


def _evaluate_job_failure_rule(db: Session, rule: AlertRule) -> list[AlertEvent]:
    condition = loads_json(rule.condition_json) or {}
    job_name = str(condition.get("job_name") or "").strip()
    min_log_id = int(condition.get("min_log_id") or 0)
    watermark = _JOB_FAILURE_WATERMARKS.get(rule.id)
    if watermark is None:
        watermark = _initial_job_failure_watermark(db)
        _JOB_FAILURE_WATERMARKS[rule.id] = watermark
    since_log_id = max(watermark, min_log_id)
    stmt = (
        select(JobRunLog)
        .where(JobRunLog.status.in_(("failed", "error")), JobRunLog.id > since_log_id)
        .order_by(JobRunLog.finished_at.asc(), JobRunLog.id.asc())
    )
    if job_name:
        stmt = stmt.where(JobRunLog.job_name == job_name)
    rows = list(db.scalars(stmt))
    if not rows:
        return []
    _JOB_FAILURE_WATERMARKS[rule.id] = max(log.id for log in rows)
    configs = {
        item.job_name: item
        for item in db.scalars(select(JobConfig).where(JobConfig.job_name.in_({row.job_name for row in rows})))
    }
    events = []
    for log in rows:
        title = f"任务失败：{configs.get(log.job_name).display_name if log.job_name in configs else log.job_name} #{log.id}"
        if _has_event(db, rule.id, title):
            continue
        error_text = str(log.error_message or "任务返回失败状态").strip()
        message = (
            f"任务 {log.job_name} 在 {log.finished_at.isoformat()} 执行失败。"
            f"触发方式：{log.trigger_type}。错误：{error_text}"
        )
        events.append(
            AlertEvent(
                rule_id=rule.id,
                event_level=str(condition.get("event_level") or "warning"),
                title=title,
                message=message,
                status="unread",
            )
        )
    return events


def _has_event(db: Session, rule_id: int, title: str) -> bool:
    existing = db.scalar(
        select(AlertEvent.id).where(
            AlertEvent.rule_id == rule_id,
            AlertEvent.title == title,
        )
    )
    return existing is not None
