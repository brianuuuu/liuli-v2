from pathlib import Path
import runpy
import sqlite3

import pytest


migration = runpy.run_path(str(Path(__file__).resolve().parents[2] / "tools/migrations/2026-12-25_shared_tag_identities_sqlite.py"))


@pytest.fixture
def old_db():
    db = sqlite3.connect(":memory:")
    db.executescript("""
        CREATE TABLE tag(id INTEGER PRIMARY KEY, name TEXT UNIQUE, type TEXT, status TEXT);
        CREATE INDEX ix_tag_type ON tag(type);
        CREATE INDEX ix_tag_name ON tag(name);
        CREATE TABLE stock(id INTEGER PRIMARY KEY, status TEXT);
        CREATE TABLE stock_pool(stock_id INTEGER, status TEXT);
        CREATE TABLE track(id INTEGER PRIMARY KEY, name TEXT, status TEXT);
        CREATE TABLE hotword(id INTEGER PRIMARY KEY, name TEXT, status TEXT);
        CREATE TABLE stock_tag_relation(tag_id INTEGER, stock_id INTEGER, status TEXT, UNIQUE(stock_id, tag_id));
        CREATE TABLE track_tag_relation(tag_id INTEGER, track_id INTEGER, status TEXT, UNIQUE(track_id, tag_id));
        CREATE TABLE hotword_tag_relation(tag_id INTEGER, hotword_id INTEGER, status TEXT, UNIQUE(hotword_id, tag_id));
        CREATE TABLE source_tag(tag_id INTEGER REFERENCES tag(id));
        CREATE TABLE tag_heat_snapshot(tag_id INTEGER REFERENCES tag(id));
        CREATE TABLE tag_edge_snapshot(stock_tag_id INTEGER REFERENCES tag(id));
        CREATE TABLE knowledge_note_tag_relation(tag_id INTEGER REFERENCES tag(id));
        CREATE TABLE alert_rule(id INTEGER, rule_type TEXT, target_type TEXT, target_id INTEGER);
        CREATE TABLE job_run_request(id INTEGER, job_name TEXT, status TEXT, params_json TEXT);
        INSERT INTO tag VALUES (1,'AI','stock','active'), (2,'无归属','track','active'), (3,'产业',NULL,'active');
        INSERT INTO track VALUES (1,'AI','candidate'), (2,'产业','archived');
        INSERT INTO hotword VALUES (1,'AI','active');
        INSERT INTO track_tag_relation VALUES (1,1,'active'), (3,2,'active');
        INSERT INTO hotword_tag_relation VALUES (1,1,'active');
        INSERT INTO source_tag VALUES (1);
        INSERT INTO tag_heat_snapshot VALUES (1);
        INSERT INTO tag_edge_snapshot VALUES (1);
        INSERT INTO knowledge_note_tag_relation VALUES (1);
        INSERT INTO alert_rule VALUES (1, 'heat', 'stock', 1);
    """)
    try:
        yield db
    finally:
        db.close()


@pytest.mark.parametrize("state", ["active", "disabled", "archived"])
def test_precheck_stock_pool_participation_matches_alerts(old_db, state):
    old_db.execute("INSERT INTO stock VALUES (1, 'active')")
    old_db.execute("INSERT INTO stock_pool VALUES (1, ?)", (state,))
    old_db.execute("INSERT INTO stock_tag_relation VALUES (1, 1, 'active')")
    issues = {row[0] for row in old_db.execute(migration["REPORT"]) if row[1] == "stock"}
    expected = {"inactive_owner", "alert_mismatch"} if state != "active" else set()
    assert issues & {"inactive_owner", "alert_mismatch"} == expected


def test_migration_preserves_data_and_enforces_only_active_uniqueness(old_db):
    db = old_db
    issues = {row[0] for row in db.execute(migration["REPORT"])}
    assert {"legacy_unowned", "legacy_mismatch", "shared", "inactive_owner", "alert_mismatch"} <= issues
    migration["migrate"](db)
    assert [row[1] for row in db.execute("PRAGMA table_info(tag)")] == ["id", "name", "status"]
    assert db.execute("SELECT id,name FROM tag ORDER BY id").fetchall() == [(1,"AI"), (2,"无归属"), (3,"产业")]
    indexes = {row[1] for row in db.execute("PRAGMA index_list(tag)")}
    assert "ix_tag_type" not in indexes and "ix_tag_name" in indexes
    assert db.execute(migration["COUNTS"]).fetchone() == (3, 0, 2, 1, 1, 1, 1, 1)
    assert not db.execute("PRAGMA foreign_key_check").fetchall()
    for kind in migration["KINDS"]:
        db.execute(f"INSERT INTO {kind}_tag_relation VALUES (2,1,'active'), (2,2,'archived')")
        with pytest.raises(sqlite3.IntegrityError):
            db.execute(f"INSERT INTO {kind}_tag_relation VALUES (2,3,'active')")


@pytest.mark.parametrize("conflict", [
    "INSERT INTO track_tag_relation VALUES (1,2,'active')",
    "INSERT INTO tag VALUES (4,' ai ',NULL,'active')",
    "CREATE INDEX uq_hotword_tag_active ON hotword_tag_relation(status)",
])
def test_precheck_and_transaction_failure_preserve_original_schema(old_db, conflict):
    old_db.execute(conflict)
    old_db.commit()
    with pytest.raises((RuntimeError, sqlite3.OperationalError)):
        migration["migrate"](old_db)
    assert old_db.execute("SELECT type FROM tag WHERE id=1").fetchone() == ("stock",)
    assert "uq_stock_tag_active" not in {row[1] for row in old_db.execute("PRAGMA index_list(stock_tag_relation)")}
    assert "ix_tag_type" in {row[1] for row in old_db.execute("PRAGMA index_list(tag)")}
