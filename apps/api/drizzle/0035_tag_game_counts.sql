-- 0035：标签收录数（站内 alistb 收录口径）物化表 + 触发器维护。
--
-- 背景：tags/hub、tags/group、tags/categories 每次请求都要对 tags_vn（10 万行）
-- 做 GROUP BY 聚合求每个标签的收录游戏数，单次约 26ms（去掉 DISTINCT 前 60ms+）；
-- 这些分类接口还要叠加时间窗聚合与 3000+ 标签的排序，端到端 40–50ms 紧贴目标线。
-- 收录数只随 tags_vn / galrc_alistb 写入变化（同步任务里才有写），因此改为：
--   * 物化表 galrc_tag_game_counts(tag, cnt) 存每个标签的收录数；
--   * tags_vn / galrc_alistb 上的语句级触发器只重算受影响标签（走 tag 索引），
--     读侧退化成 1ms 的整表扫描，且不需要 Redis 缓存、不存在过期窗口。
-- 触发器用语句级 + transition table：vndb 全量同步一次插入上千行也只触发一次，
-- 刷新的标签集合去重后批量重算。

CREATE TABLE IF NOT EXISTS "galrc_tag_game_counts" (
  "tag" text PRIMARY KEY,
  "cnt" integer NOT NULL DEFAULT 0
);--> statement-breakpoint

CREATE OR REPLACE FUNCTION galrc_recompute_tag_game_counts(p_tags text[])
RETURNS void
LANGUAGE sql
AS $$
  INSERT INTO galrc_tag_game_counts (tag, cnt)
  SELECT t.tag, COALESCE((
    SELECT count(*)::int
    FROM tags_vn tv
    INNER JOIN galrc_alistb a ON a.vid = tv.vid
    WHERE tv.tag = t.tag
  ), 0)
  FROM unnest(p_tags) AS t(tag)
  WHERE t.tag IS NOT NULL
  ON CONFLICT (tag) DO UPDATE SET cnt = EXCLUDED.cnt;
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION galrc_tags_vn_sync_counts()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  affected text[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT array_agg(DISTINCT tag) INTO affected FROM new_rows;
  ELSIF TG_OP = 'DELETE' THEN
    SELECT array_agg(DISTINCT tag) INTO affected FROM old_rows;
  ELSE
    SELECT array_agg(DISTINCT tag) INTO affected FROM (
      SELECT tag FROM old_rows
      UNION
      SELECT tag FROM new_rows
    ) u;
  END IF;
  IF affected IS NOT NULL THEN
    PERFORM galrc_recompute_tag_game_counts(affected);
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION galrc_alistb_sync_tag_counts()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  affected text[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT array_agg(DISTINCT tv.tag) INTO affected
    FROM tags_vn tv
    WHERE tv.vid IN (SELECT vid FROM new_rows WHERE vid IS NOT NULL);
  ELSIF TG_OP = 'DELETE' THEN
    SELECT array_agg(DISTINCT tv.tag) INTO affected
    FROM tags_vn tv
    WHERE tv.vid IN (SELECT vid FROM old_rows WHERE vid IS NOT NULL);
  ELSE
    SELECT array_agg(DISTINCT tv.tag) INTO affected
    FROM tags_vn tv
    WHERE tv.vid IN (
      SELECT vid FROM old_rows WHERE vid IS NOT NULL
      UNION
      SELECT vid FROM new_rows WHERE vid IS NOT NULL
    );
  END IF;
  IF affected IS NOT NULL THEN
    PERFORM galrc_recompute_tag_game_counts(affected);
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_galrc_tags_vn_counts_ins ON tags_vn;--> statement-breakpoint
CREATE TRIGGER trg_galrc_tags_vn_counts_ins
AFTER INSERT ON tags_vn
REFERENCING NEW TABLE AS new_rows
FOR EACH STATEMENT EXECUTE FUNCTION galrc_tags_vn_sync_counts();--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_galrc_tags_vn_counts_upd ON tags_vn;--> statement-breakpoint
CREATE TRIGGER trg_galrc_tags_vn_counts_upd
AFTER UPDATE ON tags_vn
REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
FOR EACH STATEMENT EXECUTE FUNCTION galrc_tags_vn_sync_counts();--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_galrc_tags_vn_counts_del ON tags_vn;--> statement-breakpoint
CREATE TRIGGER trg_galrc_tags_vn_counts_del
AFTER DELETE ON tags_vn
REFERENCING OLD TABLE AS old_rows
FOR EACH STATEMENT EXECUTE FUNCTION galrc_tags_vn_sync_counts();--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_galrc_alistb_counts_ins ON galrc_alistb;--> statement-breakpoint
CREATE TRIGGER trg_galrc_alistb_counts_ins
AFTER INSERT ON galrc_alistb
REFERENCING NEW TABLE AS new_rows
FOR EACH STATEMENT EXECUTE FUNCTION galrc_alistb_sync_tag_counts();--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_galrc_alistb_counts_upd ON galrc_alistb;--> statement-breakpoint
CREATE TRIGGER trg_galrc_alistb_counts_upd
AFTER UPDATE ON galrc_alistb
REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
FOR EACH STATEMENT EXECUTE FUNCTION galrc_alistb_sync_tag_counts();--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_galrc_alistb_counts_del ON galrc_alistb;--> statement-breakpoint
CREATE TRIGGER trg_galrc_alistb_counts_del
AFTER DELETE ON galrc_alistb
REFERENCING OLD TABLE AS old_rows
FOR EACH STATEMENT EXECUTE FUNCTION galrc_alistb_sync_tag_counts();--> statement-breakpoint

-- 全量回填（幂等：重复执行只按当前数据校正 cnt）。
INSERT INTO galrc_tag_game_counts (tag, cnt)
SELECT tv.tag, count(*)::int
FROM tags_vn tv
INNER JOIN galrc_alistb a ON a.vid = tv.vid
GROUP BY tv.tag
ON CONFLICT (tag) DO UPDATE SET cnt = EXCLUDED.cnt;
