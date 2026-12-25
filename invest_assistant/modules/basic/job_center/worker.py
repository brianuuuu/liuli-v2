import time
from datetime import datetime, timedelta

from apscheduler.triggers.cron import CronTrigger
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from invest_assistant.bootstrap.database import SessionLocal, create_all_tables
from invest_assistant.modules.basic.job_center.dispatcher import execute_job
from invest_assistant.modules.basic.job_center.models import JobConfig, JobRunRequest
from invest_assistant.modules.basic.job_center.registry import JOB_REGISTRY
from invest_assistant.modules.basic.job_center.scheduler import build_job_scheduler
from invest_assistant.modules.basic.job_center.service import sync_job_definitions
from invest_assistant.shared.db_types import loads_json
from invest_assistant.shared.time_utils import BEIJING_TZ, utc_now

SCHEDULE_JOB_PREFIX = "job-center:"
DEFAULT_REQUEST_TIMEOUT_SECONDS = 300


def _scheduled_job_id(job_name: str) -> str:
    return f"{SCHEDULE_JOB_PREFIX}{job_name}"


def _schedule_signature(config: JobConfig) -> str | None:
    runtime_config = config.config_json
    cron_expr = runtime_config.get("cron_expr")
    if (
        runtime_config.get("enabled") is not True
        or runtime_config.get("execution_mode") != "schedule"
        or not isinstance(cron_expr, str)
        or not cron_expr.strip()
    ):
        return None
    return cron_expr.strip()


def _scheduler_now(scheduler) -> datetime:
    timezone = scheduler.timezone
    if isinstance(timezone, str):
        return datetime.now(BEIJING_TZ)
    return datetime.now(timezone)


def _next_run_time(job, trigger, scheduler) -> datetime | None:
    next_run_time = getattr(job, "next_run_time", None)
    if next_run_time is not None:
        return _as_beijing(next_run_time)
    try:
        value = trigger.get_next_fire_time(None, _scheduler_now(scheduler))
    except Exception:
        return None
    return _as_beijing(value) if value is not None else None


def execute_scheduled_job(job_name: str) -> None:
    db = SessionLocal()
    try:
        execute_job(db, job_name, {}, "schedule")
    finally:
        db.close()


def _as_beijing(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=BEIJING_TZ)
    return value.astimezone(BEIJING_TZ)


def _request_timeout_seconds(configs: dict[str, JobConfig], job_name: str) -> int:
    config = configs.get(job_name)
    if config is None:
        return DEFAULT_REQUEST_TIMEOUT_SECONDS
    try:
        return max(int(config.config_json.get("timeout_seconds") or DEFAULT_REQUEST_TIMEOUT_SECONDS), 1)
    except (TypeError, ValueError):
        return DEFAULT_REQUEST_TIMEOUT_SECONDS


def recover_stale_running_requests(db: Session) -> int:
    running_requests = list(db.scalars(select(JobRunRequest).where(JobRunRequest.status == "running")))
    if not running_requests:
        return 0
    configs = {config.job_name: config for config in db.scalars(select(JobConfig))}
    now = utc_now()
    recovered = 0
    for request in running_requests:
        if request.started_at is None:
            continue
        timeout_seconds = _request_timeout_seconds(configs, request.job_name)
        if now - _as_beijing(request.started_at) <= timedelta(seconds=timeout_seconds):
            continue
        request.status = "failed"
        request.finished_at = now
        request.error_message = f"worker interrupted or timed out after {timeout_seconds} seconds"
        recovered += 1
    if recovered:
        db.commit()
    return recovered


def sync_scheduled_jobs(scheduler, db: Session) -> None:
    configs = list(db.scalars(select(JobConfig)))
    expected_job_ids = set()
    changed = False
    for config in configs:
        if config.job_name not in JOB_REGISTRY:
            continue
        cron_expr = _schedule_signature(config)
        if cron_expr is None:
            if config.next_run_at is not None:
                config.next_run_at = None
                changed = True
            continue
        job_id = _scheduled_job_id(config.job_name)
        expected_job_ids.add(job_id)
        existing_job = scheduler.get_job(job_id)
        if existing_job is not None and existing_job.name == cron_expr:
            next_run_at = _next_run_time(existing_job, getattr(existing_job, "trigger", None), scheduler)
            if config.next_run_at != next_run_at:
                config.next_run_at = next_run_at
                changed = True
            continue
        if existing_job is not None:
            scheduler.remove_job(job_id)
        try:
            trigger = CronTrigger.from_crontab(cron_expr, timezone=scheduler.timezone)
        except ValueError:
            if config.next_run_at is not None:
                config.next_run_at = None
                changed = True
            continue
        scheduler.add_job(
            execute_scheduled_job,
            trigger,
            id=job_id,
            name=cron_expr,
            kwargs={"job_name": config.job_name},
            replace_existing=True,
            max_instances=1,
            coalesce=True,
            misfire_grace_time=60,
        )
        scheduled_job = scheduler.get_job(job_id)
        if scheduled_job is not None:
            next_run_at = _next_run_time(scheduled_job, trigger, scheduler)
            if config.next_run_at != next_run_at:
                config.next_run_at = next_run_at
                changed = True

    for job in scheduler.get_jobs():
        if job.id.startswith(SCHEDULE_JOB_PREFIX) and job.id not in expected_job_ids:
            scheduler.remove_job(job.id)
    if changed:
        db.commit()


def initialize_worker() -> object:
    create_all_tables()
    db = SessionLocal()
    try:
        sync_job_definitions(db)
        scheduler = build_job_scheduler()
        sync_scheduled_jobs(scheduler, db)
        scheduler.start()
        return scheduler
    finally:
        db.close()


def run_once() -> bool:
    db = SessionLocal()
    try:
        recover_stale_running_requests(db)
        request_id = db.scalar(
            select(JobRunRequest.id).where(JobRunRequest.status == "pending")
            .order_by(JobRunRequest.requested_at, JobRunRequest.id).limit(1)
        )
        if request_id is None:
            return False
        # 排队期间回填请求可能合并或扩窗，只执行领取时仍存在的最新参数。
        request = db.scalar(
            update(JobRunRequest)
            .where(JobRunRequest.id == request_id, JobRunRequest.status == "pending")
            .values(status="running", started_at=utc_now())
            .returning(JobRunRequest)
            .execution_options(populate_existing=True)
        )
        if request is None:
            return False
        db.commit()
        try:
            result = execute_job(db, request.job_name, loads_json(request.params_json) or {}, "manual")
            request.status = "success" if result.success else "failed"
            request.error_message = None if result.success else result.message
        except Exception as exc:
            request.status = "failed"
            request.error_message = str(exc)
        request.finished_at = utc_now()
        db.commit()
        return True
    finally:
        db.close()


def run_worker(poll_seconds: int = 5, schedule_sync_seconds: int = 30) -> None:
    scheduler = initialize_worker()
    last_schedule_sync = 0.0
    while True:
        now = time.monotonic()
        if now - last_schedule_sync >= schedule_sync_seconds:
            db = SessionLocal()
            try:
                sync_scheduled_jobs(scheduler, db)
            finally:
                db.close()
            last_schedule_sync = now
        did_work = run_once()
        if not did_work:
            time.sleep(poll_seconds)
