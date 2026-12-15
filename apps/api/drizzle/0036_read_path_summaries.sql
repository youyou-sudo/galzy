-- 0036：读路径汇总表（发售日 + 统计累计）
--
-- 1) galrc_vn_released_first：每个 vn 的最早发售日。
--    /games/gamelist?sortBy=released 每次请求都要对 releases_vn(24080) ⋈ releases(19332)
--    做 MIN 聚合再 join，实测 20ms；物化后成为 3395 行的主键查表，<1ms。
-- 2) galrc_stat_totals：各 (kind, target_id) 的终身累计值（stat_windows 全窗口求和）。
--    列表排序 views/downloads、搜索文档与卡片计数原先每次都对 stat_windows（2 万行）
--    做 GROUP BY / 相关子查询；物化后按主键点查。
--
-- 两张表都由语句级触发器（transition table）只重算受影响的主键，写路径仍保持一致；
-- 不依赖 Redis 缓存，不存在过期窗口。迁移可重放（IF EXISTS / OR REPLACE / ON CONFLICT）。

CREATE TABLE IF NOT EXISTS "galrc_vn_released_first" (
  "vid" text PRIMARY KEY,
  "released_first" text
);--> statement-breakpoint

CREATE OR REPLACE FUNCTION galrc_recompute_vn_released_first(p_vids text[])
RETURNS void
LANGUAGE sql
AS $$
  INSERT INTO galrc_vn_released_first (vid, released_first)
  SELECT v.vid, (
    SELECT MIN(r.released)
    FROM releases_vn rv
    INNER JOIN releases r ON r.id = rv.id
    WHERE rv.vid = v.vid AND r.released IS NOT NULL
  )
  FROM unnest(p_vids) AS v(vid)
  WHERE v.vid IS NOT NULL
  ON CONFLICT (vid) DO UPDATE SET released_first = EXCLUDED.released_first;
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION galrc_releases_vn_sync_released_first()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  affected text[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT array_agg(DISTINCT vid) INTO affected FROM new_rows WHERE vid IS NOT NULL;
  ELSIF TG_OP = 'DELETE' THEN
    SELECT array_agg(DISTINCT vid) INTO affected FROM old_rows WHERE vid IS NOT NULL;
  ELSE
    SELECT array_agg(DISTINCT vid) INTO affected FROM (
      SELECT vid FROM old_rows WHERE vid IS NOT NULL
      UNION
      SELECT vid FROM new_rows WHERE vid IS NOT NULL
    ) u;
  END IF;
  IF affected IS NOT NULL THEN
    PERFORM galrc_recompute_vn_released_first(affected);
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION galrc_releases_sync_released_first()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  affected text[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT array_agg(DISTINCT rv.vid) INTO affected
    FROM releases_vn rv
    WHERE rv.id IN (SELECT id FROM new_rows);
  ELSIF TG_OP = 'DELETE' THEN
    SELECT array_agg(DISTINCT rv.vid) INTO affected
    FROM releases_vn rv
    WHERE rv.id IN (SELECT id FROM old_rows);
  ELSE
    SELECT array_agg(DISTINCT rv.vid) INTO affected
    FROM releases_vn rv
    WHERE rv.id IN (
      SELECT id FROM old_rows
      UNION
      SELECT id FROM new_rows
    );
  END IF;
  IF affected IS NOT NULL THEN
    PERFORM galrc_recompute_vn_released_first(affected);
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_galrc_releases_vn_released_ins ON releases_vn;--> statement-breakpoint
CREATE TRIGGER trg_galrc_releases_vn_released_ins
AFTER INSERT ON releases_vn
REFERENCING NEW TABLE AS new_rows
FOR EACH STATEMENT EXECUTE FUNCTION galrc_releases_vn_sync_released_first();--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_galrc_releases_vn_released_upd ON releases_vn;--> statement-breakpoint
CREATE TRIGGER trg_galrc_releases_vn_released_upd
AFTER UPDATE ON releases_vn
REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
FOR EACH STATEMENT EXECUTE FUNCTION galrc_releases_vn_sync_released_first();--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_galrc_releases_vn_released_del ON releases_vn;--> statement-breakpoint
CREATE TRIGGER trg_galrc_releases_vn_released_del
AFTER DELETE ON releases_vn
REFERENCING OLD TABLE AS old_rows
FOR EACH STATEMENT EXECUTE FUNCTION galrc_releases_vn_sync_released_first();--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_galrc_releases_released_ins ON releases;--> statement-breakpoint
CREATE TRIGGER trg_galrc_releases_released_ins
AFTER INSERT ON releases
REFERENCING NEW TABLE AS new_rows
FOR EACH STATEMENT EXECUTE FUNCTION galrc_releases_sync_released_first();--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_galrc_releases_released_upd ON releases;--> statement-breakpoint
CREATE TRIGGER trg_galrc_releases_released_upd
AFTER UPDATE ON releases
REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
FOR EACH STATEMENT EXECUTE FUNCTION galrc_releases_sync_released_first();--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_galrc_releases_released_del ON releases;--> statement-breakpoint
CREATE TRIGGER trg_galrc_releases_released_del
AFTER DELETE ON releases
REFERENCING OLD TABLE AS old_rows
FOR EACH STATEMENT EXECUTE FUNCTION galrc_releases_sync_released_first();--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "galrc_stat_totals" (
  "kind" varchar(32) NOT NULL,
  "target_id" varchar(255) NOT NULL,
  "total" integer NOT NULL DEFAULT 0,
  PRIMARY KEY ("kind", "target_id")
);--> statement-breakpoint

CREATE OR REPLACE FUNCTION galrc_stat_windows_sync_totals()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO galrc_stat_totals (kind, target_id, total)
    SELECT a.kind, a.target_id, COALESCE((
      SELECT SUM(s.total)::int
      FROM galrc_stat_windows s
      WHERE s.kind = a.kind AND s.target_id = a.target_id
    ), 0)
    FROM (SELECT DISTINCT kind, target_id FROM new_rows) a
    ON CONFLICT (kind, target_id) DO UPDATE SET total = EXCLUDED.total;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO galrc_stat_totals (kind, target_id, total)
    SELECT a.kind, a.target_id, COALESCE((
      SELECT SUM(s.total)::int
      FROM galrc_stat_windows s
      WHERE s.kind = a.kind AND s.target_id = a.target_id
    ), 0)
    FROM (SELECT DISTINCT kind, target_id FROM old_rows) a
    ON CONFLICT (kind, target_id) DO UPDATE SET total = EXCLUDED.total;
  ELSE
    INSERT INTO galrc_stat_totals (kind, target_id, total)
    SELECT a.kind, a.target_id, COALESCE((
      SELECT SUM(s.total)::int
      FROM galrc_stat_windows s
      WHERE s.kind = a.kind AND s.target_id = a.target_id
    ), 0)
    FROM (
      SELECT kind, target_id FROM old_rows
      UNION
      SELECT kind, target_id FROM new_rows
    ) a
    ON CONFLICT (kind, target_id) DO UPDATE SET total = EXCLUDED.total;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_galrc_stat_windows_totals_ins ON galrc_stat_windows;--> statement-breakpoint
CREATE TRIGGER trg_galrc_stat_windows_totals_ins
AFTER INSERT ON galrc_stat_windows
REFERENCING NEW TABLE AS new_rows
FOR EACH STATEMENT EXECUTE FUNCTION galrc_stat_windows_sync_totals();--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_galrc_stat_windows_totals_upd ON galrc_stat_windows;--> statement-breakpoint
CREATE TRIGGER trg_galrc_stat_windows_totals_upd
AFTER UPDATE ON galrc_stat_windows
REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
FOR EACH STATEMENT EXECUTE FUNCTION galrc_stat_windows_sync_totals();--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_galrc_stat_windows_totals_del ON galrc_stat_windows;--> statement-breakpoint
CREATE TRIGGER trg_galrc_stat_windows_totals_del
AFTER DELETE ON galrc_stat_windows
REFERENCING OLD TABLE AS old_rows
FOR EACH STATEMENT EXECUTE FUNCTION galrc_stat_windows_sync_totals();--> statement-breakpoint

-- 全量回填（幂等）。
INSERT INTO galrc_vn_released_first (vid, released_first)
SELECT rv.vid, MIN(r.released)
FROM releases_vn rv
INNER JOIN releases r ON r.id = rv.id
WHERE rv.vid IS NOT NULL AND r.released IS NOT NULL
GROUP BY rv.vid
ON CONFLICT (vid) DO UPDATE SET released_first = EXCLUDED.released_first;--> statement-breakpoint

INSERT INTO galrc_stat_totals (kind, target_id, total)
SELECT kind, target_id, SUM(total)::int
FROM galrc_stat_windows
GROUP BY kind, target_id
ON CONFLICT (kind, target_id) DO UPDATE SET total = EXCLUDED.total;
