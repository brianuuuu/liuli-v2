"""默认只读预检。停服后使用 --apply 备份本机库并在同一事务内复检、建索引、删列。"""

import argparse
from contextlib import closing
from datetime import datetime
from pathlib import Path
import sqlite3


DB = Path(__file__).resolve().parents[2] / "var/db/liuli.sqlite3"
REPORT, COUNTS = Path(__file__).with_name("2026-12-25_shared_tag_identities_precheck.sql").read_text(
    encoding="utf-8"
).split(";", 1)
KINDS = ("stock", "track", "hotword")


def precheck(conn: sqlite3.Connection) -> tuple:
    if "type" not in {row[1] for row in conn.execute("PRAGMA table_info(tag)")}:
        raise RuntimeError("缺少旧列 tag.type，请核对迁移版本")
    issues = conn.execute(REPORT).fetchall()
    for issue in issues:
        print(*issue)
    baseline = conn.execute(COUNTS).fetchone()
    print("tags, stocks, tracks, hotwords, hits, heats, edges, notes =", baseline)
    if any(issue[0].startswith("block_") for issue in issues):
        raise RuntimeError("存在归属或名称冲突，已停止迁移")
    if conn.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise RuntimeError("数据库完整性检查失败")
    return baseline


def migrate(conn: sqlite3.Connection) -> None:
    if sqlite3.sqlite_version_info < (3, 35):
        raise RuntimeError("需要 SQLite 3.35 或更高版本")
    conn.execute("PRAGMA foreign_keys = ON")
    with conn:
        conn.execute("BEGIN IMMEDIATE")
        before = precheck(conn)
        for kind in KINDS:
            conn.execute(f"CREATE UNIQUE INDEX uq_{kind}_tag_active ON {kind}_tag_relation(tag_id) WHERE status = 'active'")
        conn.execute("DROP INDEX IF EXISTS ix_tag_type")
        conn.execute("ALTER TABLE tag DROP COLUMN type")
        after = conn.execute(COUNTS).fetchone()
        if before != after or conn.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise RuntimeError("迁移核验失败")
        print("verified =", after)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--db", type=Path, default=DB, help="仅供只读预检其他副本")
    args = parser.parse_args()
    path = args.db.resolve(strict=True)
    if args.apply and path != DB:
        parser.error("--apply 只允许使用默认本机库")
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as source:
        precheck(source)
        if not args.apply:
            return
        folder = path.parent / "recovery"
        folder.mkdir(exist_ok=True)
        backup = folder / f"liuli-tag-{datetime.now():%Y%m%d-%H%M%S-%f}.sqlite3"
        with closing(sqlite3.connect(backup)) as copy:
            source.backup(copy)
            precheck(copy)
        print("backup =", backup)
    with closing(sqlite3.connect(path.as_uri() + "?mode=rw", uri=True)) as conn:
        migrate(conn)


if __name__ == "__main__":
    main()
