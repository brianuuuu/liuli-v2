-- PostgreSQL 和 SQLite 共用，只读。先处理 block_* 项，再人工核对其余清单。
WITH owners(kind, tag_id, owner_id, state) AS (
    SELECT 'stock', r.tag_id, s.id,
           CASE WHEN p.status IN ('archived', 'disabled') THEN p.status ELSE s.status END
      FROM stock_tag_relation r LEFT JOIN stock s ON s.id = r.stock_id
      LEFT JOIN stock_pool p ON p.stock_id = s.id WHERE r.status = 'active'
    UNION ALL
    SELECT 'track', r.tag_id, t.id, t.status FROM track_tag_relation r
      LEFT JOIN track t ON t.id = r.track_id WHERE r.status = 'active'
    UNION ALL
    SELECT 'hotword', r.tag_id, h.id, h.status FROM hotword_tag_relation r
      LEFT JOIN hotword h ON h.id = r.hotword_id WHERE r.status = 'active'
), names(kind, id, label) AS (
    SELECT 'tag', id, lower(trim(name)) FROM tag
    UNION ALL SELECT 'track', id, lower(trim(name)) FROM track
    UNION ALL SELECT 'hotword', id, lower(trim(name)) FROM hotword
), conflicts AS (
    SELECT kind, tag_id FROM owners GROUP BY kind, tag_id HAVING count(*) > 1
), shared AS (
    SELECT tag_id FROM owners GROUP BY tag_id HAVING count(DISTINCT kind) > 1
)
SELECT 'block_multiple' AS issue, o.kind, o.tag_id AS ref_id, o.owner_id, t.name AS detail
  FROM owners o JOIN conflicts c ON c.kind = o.kind AND c.tag_id = o.tag_id JOIN tag t ON t.id = o.tag_id
UNION ALL
SELECT 'block_name', n.kind, n.id, NULL, n.label FROM names n
 WHERE n.label = '' OR EXISTS (SELECT 1 FROM names x WHERE x.kind = n.kind AND x.label = n.label AND x.id <> n.id)
UNION ALL
SELECT 'block_orphan', o.kind, o.tag_id, o.owner_id, NULL FROM owners o
 WHERE o.owner_id IS NULL OR NOT EXISTS (SELECT 1 FROM tag WHERE id = o.tag_id)
UNION ALL
SELECT 'shared', o.kind, o.tag_id, o.owner_id, t.name FROM owners o JOIN shared s ON s.tag_id = o.tag_id JOIN tag t ON t.id = o.tag_id
UNION ALL
SELECT 'legacy_unowned', t.type, t.id, NULL, t.name FROM tag t
 WHERE t.type IS NOT NULL AND NOT EXISTS (SELECT 1 FROM owners WHERE tag_id = t.id)
UNION ALL
SELECT 'legacy_mismatch', t.type, t.id, NULL, t.name FROM tag t
 WHERE EXISTS (SELECT 1 FROM owners WHERE tag_id = t.id)
   AND NOT EXISTS (SELECT 1 FROM owners WHERE tag_id = t.id AND kind = t.type)
UNION ALL
SELECT 'inactive_owner', kind, tag_id, owner_id, state FROM owners WHERE state IN ('archived', 'disabled')
UNION ALL
SELECT 'alert_mismatch', a.target_type, a.target_id, a.id, 'alert_rule' FROM alert_rule a
 WHERE a.rule_type = 'heat' AND NOT EXISTS (
     SELECT 1 FROM owners o JOIN tag t ON t.id = o.tag_id WHERE o.tag_id = a.target_id
       AND o.kind = a.target_type AND t.status = 'active' AND o.state NOT IN ('archived', 'disabled'))
UNION ALL
SELECT 'queued', status, id, NULL, CAST(params_json AS text) FROM job_run_request
 WHERE job_name = 'market_radar.backfill_source_tags' AND status IN ('pending', 'running')
ORDER BY 1, 2, 3, 4;

-- 迁移前后分别记录。
SELECT (SELECT count(*) FROM tag) AS tags,
       (SELECT count(*) FROM stock_tag_relation) AS stocks,
       (SELECT count(*) FROM track_tag_relation) AS tracks,
       (SELECT count(*) FROM hotword_tag_relation) AS hotwords,
       (SELECT count(*) FROM source_tag) AS hits,
       (SELECT count(*) FROM tag_heat_snapshot) AS heats,
       (SELECT count(*) FROM tag_edge_snapshot) AS edges,
       (SELECT count(*) FROM knowledge_note_tag_relation) AS notes;
