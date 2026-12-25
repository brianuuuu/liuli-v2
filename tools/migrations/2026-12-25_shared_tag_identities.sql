-- PostgreSQL。先执行同名 _precheck.sql，核对冲突及排队请求，停服并备份后用 psql -v ON_ERROR_STOP=1 执行。
BEGIN;
LOCK TABLE tag, stock_tag_relation, track_tag_relation, hotword_tag_relation, track, hotword
    IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM (
            SELECT 'tag' AS kind, lower(trim(name)) AS label FROM tag
            UNION ALL SELECT 'track', lower(trim(name)) FROM track
            UNION ALL SELECT 'hotword', lower(trim(name)) FROM hotword
        ) names GROUP BY kind, label HAVING count(*) > 1 OR label = ''
    ) THEN
        RAISE EXCEPTION 'Empty or duplicate normalized name. Review precheck results.';
    END IF;
END $$;

-- 保留对象与标签的联合唯一约束。任一同类冲突都会中止整笔迁移。
CREATE UNIQUE INDEX uq_stock_tag_active ON stock_tag_relation(tag_id) WHERE status = 'active';
CREATE UNIQUE INDEX uq_track_tag_active ON track_tag_relation(tag_id) WHERE status = 'active';
CREATE UNIQUE INDEX uq_hotword_tag_active ON hotword_tag_relation(tag_id) WHERE status = 'active';
DROP INDEX IF EXISTS ix_tag_type;
ALTER TABLE tag DROP COLUMN type;
COMMIT;
