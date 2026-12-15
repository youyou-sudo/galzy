-- 0037：标签闭包 + (标签, 展示身份) 覆盖表
--
-- 背景：/tags/taggames 的 includeChildren=true 每次都要扫 tags_vn 数万行去重
-- 再和 alistb 半连接（g1 后代 + 深页实测 30-40ms，热标签更慢）。
-- 标签层级与 tags_vn 的 (tag, vid) 覆盖关系都很小：
--   * galrc_tag_closure：祖先 → 后代（含自身），约 1.6 万行；
--   * galrc_tag_vid_pairs(tag, vid, cnt)：标签子树下覆盖到的站内游戏及贡献计数，
--     约 20.8 万行（cnt = 子树里直接标注该 vid 的 tag 数，>0 才保留行）。
-- tagGames(includeChildren=true) 退化成按 (tag, vid DESC) 索引取一页 + 窗口计数，
-- 1ms 级；不再需要运行时递归/去重。
--
-- 维护：
--   * tags_vn / alistb 的写操作用语句级触发器增量更新 pairs（只 join 小闭包表）；
--   * 标签层级全量同步（vndb-sync 的 syncTagHierarchy）结束时调用
--     galrc_rebuild_tag_closure_and_pairs() 整体重建一次。
-- 迁移可重放（IF NOT EXISTS / OR REPLACE / 末尾重建覆盖）。

CREATE TABLE IF NOT EXISTS "galrc_tag_closure" (
  "ancestor" text NOT NULL,
  "descendant" text NOT NULL,
  PRIMARY KEY ("ancestor", "descendant")
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "galrc_tag_vid_pairs" (
  "tag" text NOT NULL,
  "vid" text NOT NULL,
  "cnt" integer NOT NULL DEFAULT 0,
  PRIMARY KEY ("tag", "vid")
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "idx_galrc_tag_vid_pairs_tag_vid"
  ON "galrc_tag_vid_pairs" ("tag", "vid" DESC);--> statement-breakpoint

CREATE OR REPLACE FUNCTION galrc_rebuild_tag_closure_and_pairs()
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  DELETE FROM galrc_tag_closure;
  WITH RECURSIVE c(ancestor, descendant) AS (
    SELECT id, id FROM tags
    UNION
    SELECT c.ancestor, r.child
    FROM c
    INNER JOIN tags_relations r ON r.parent = c.descendant
  )
  INSERT INTO galrc_tag_closure (ancestor, descendant)
  SELECT ancestor, descendant FROM c
  ON CONFLICT DO NOTHING;

  DELETE FROM galrc_tag_vid_pairs;
  INSERT INTO galrc_tag_vid_pairs (tag, vid, cnt)
  SELECT c.ancestor, tv.vid, count(*)::int
  FROM tags_vn tv
  INNER JOIN galrc_alistb a ON a.vid = tv.vid
  INNER JOIN galrc_tag_closure c ON c.descendant = tv.tag
  GROUP BY c.ancestor, tv.vid;
END;
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION galrc_tags_vn_sync_tag_vid_pairs()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO galrc_tag_vid_pairs (tag, vid, cnt)
    SELECT c.ancestor, nr.vid, count(*)::int
    FROM new_rows nr
    INNER JOIN galrc_tag_closure c ON c.descendant = nr.tag
    WHERE nr.vid IS NOT NULL
      AND EXISTS (SELECT 1 FROM galrc_alistb a WHERE a.vid = nr.vid)
    GROUP BY c.ancestor, nr.vid
    ON CONFLICT (tag, vid) DO UPDATE
      SET cnt = galrc_tag_vid_pairs.cnt + EXCLUDED.cnt;
  ELSIF TG_OP = 'DELETE' THEN
    UPDATE galrc_tag_vid_pairs p
    SET cnt = p.cnt - d.delta
    FROM (
      SELECT c.ancestor AS tag, orows.vid, count(*)::int AS delta
      FROM old_rows orows
      INNER JOIN galrc_tag_closure c ON c.descendant = orows.tag
      WHERE orows.vid IS NOT NULL
        AND EXISTS (SELECT 1 FROM galrc_alistb a WHERE a.vid = orows.vid)
      GROUP BY c.ancestor, orows.vid
    ) d
    WHERE p.tag = d.tag AND p.vid = d.vid;
    DELETE FROM galrc_tag_vid_pairs WHERE cnt <= 0;
  ELSE
    UPDATE galrc_tag_vid_pairs p
    SET cnt = p.cnt - d.delta
    FROM (
      SELECT c.ancestor AS tag, orows.vid, count(*)::int AS delta
      FROM old_rows orows
      INNER JOIN galrc_tag_closure c ON c.descendant = orows.tag
      WHERE orows.vid IS NOT NULL
        AND EXISTS (SELECT 1 FROM galrc_alistb a WHERE a.vid = orows.vid)
      GROUP BY c.ancestor, orows.vid
    ) d
    WHERE p.tag = d.tag AND p.vid = d.vid;
    DELETE FROM galrc_tag_vid_pairs WHERE cnt <= 0;
    INSERT INTO galrc_tag_vid_pairs (tag, vid, cnt)
    SELECT c.ancestor, nr.vid, count(*)::int
    FROM new_rows nr
    INNER JOIN galrc_tag_closure c ON c.descendant = nr.tag
    WHERE nr.vid IS NOT NULL
      AND EXISTS (SELECT 1 FROM galrc_alistb a WHERE a.vid = nr.vid)
    GROUP BY c.ancestor, nr.vid
    ON CONFLICT (tag, vid) DO UPDATE
      SET cnt = galrc_tag_vid_pairs.cnt + EXCLUDED.cnt;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION galrc_alistb_sync_tag_vid_pairs()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO galrc_tag_vid_pairs (tag, vid, cnt)
    SELECT c.ancestor, tv.vid, count(*)::int
    FROM (SELECT DISTINCT vid FROM new_rows WHERE vid IS NOT NULL) n
    INNER JOIN tags_vn tv ON tv.vid = n.vid
    INNER JOIN galrc_tag_closure c ON c.descendant = tv.tag
    GROUP BY c.ancestor, tv.vid
    ON CONFLICT (tag, vid) DO UPDATE
      SET cnt = galrc_tag_vid_pairs.cnt + EXCLUDED.cnt;
  ELSIF TG_OP = 'DELETE' THEN
    UPDATE galrc_tag_vid_pairs p
    SET cnt = p.cnt - d.delta
    FROM (
      SELECT c.ancestor AS tag, tv.vid, count(*)::int AS delta
      FROM (SELECT DISTINCT vid FROM old_rows WHERE vid IS NOT NULL) o
      INNER JOIN tags_vn tv ON tv.vid = o.vid
      INNER JOIN galrc_tag_closure c ON c.descendant = tv.tag
      GROUP BY c.ancestor, tv.vid
    ) d
    WHERE p.tag = d.tag AND p.vid = d.vid;
    DELETE FROM galrc_tag_vid_pairs WHERE cnt <= 0;
  ELSE
    UPDATE galrc_tag_vid_pairs p
    SET cnt = p.cnt - d.delta
    FROM (
      SELECT c.ancestor AS tag, tv.vid, count(*)::int AS delta
      FROM (SELECT DISTINCT vid FROM old_rows WHERE vid IS NOT NULL) o
      INNER JOIN tags_vn tv ON tv.vid = o.vid
      INNER JOIN galrc_tag_closure c ON c.descendant = tv.tag
      GROUP BY c.ancestor, tv.vid
    ) d
    WHERE p.tag = d.tag AND p.vid = d.vid;
    DELETE FROM galrc_tag_vid_pairs WHERE cnt <= 0;
    INSERT INTO galrc_tag_vid_pairs (tag, vid, cnt)
    SELECT c.ancestor, tv.vid, count(*)::int
    FROM (SELECT DISTINCT vid FROM new_rows WHERE vid IS NOT NULL) n
    INNER JOIN tags_vn tv ON tv.vid = n.vid
    INNER JOIN galrc_tag_closure c ON c.descendant = tv.tag
    GROUP BY c.ancestor, tv.vid
    ON CONFLICT (tag, vid) DO UPDATE
      SET cnt = galrc_tag_vid_pairs.cnt + EXCLUDED.cnt;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_galrc_tags_vn_pairs_ins ON tags_vn;--> statement-breakpoint
CREATE TRIGGER trg_galrc_tags_vn_pairs_ins
AFTER INSERT ON tags_vn
REFERENCING NEW TABLE AS new_rows
FOR EACH STATEMENT EXECUTE FUNCTION galrc_tags_vn_sync_tag_vid_pairs();--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_galrc_tags_vn_pairs_upd ON tags_vn;--> statement-breakpoint
CREATE TRIGGER trg_galrc_tags_vn_pairs_upd
AFTER UPDATE ON tags_vn
REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
FOR EACH STATEMENT EXECUTE FUNCTION galrc_tags_vn_sync_tag_vid_pairs();--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_galrc_tags_vn_pairs_del ON tags_vn;--> statement-breakpoint
CREATE TRIGGER trg_galrc_tags_vn_pairs_del
AFTER DELETE ON tags_vn
REFERENCING OLD TABLE AS old_rows
FOR EACH STATEMENT EXECUTE FUNCTION galrc_tags_vn_sync_tag_vid_pairs();--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_galrc_alistb_pairs_ins ON galrc_alistb;--> statement-breakpoint
CREATE TRIGGER trg_galrc_alistb_pairs_ins
AFTER INSERT ON galrc_alistb
REFERENCING NEW TABLE AS new_rows
FOR EACH STATEMENT EXECUTE FUNCTION galrc_alistb_sync_tag_vid_pairs();--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_galrc_alistb_pairs_upd ON galrc_alistb;--> statement-breakpoint
CREATE TRIGGER trg_galrc_alistb_pairs_upd
AFTER UPDATE ON galrc_alistb
REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
FOR EACH STATEMENT EXECUTE FUNCTION galrc_alistb_sync_tag_vid_pairs();--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_galrc_alistb_pairs_del ON galrc_alistb;--> statement-breakpoint
CREATE TRIGGER trg_galrc_alistb_pairs_del
AFTER DELETE ON galrc_alistb
REFERENCING OLD TABLE AS old_rows
FOR EACH STATEMENT EXECUTE FUNCTION galrc_alistb_sync_tag_vid_pairs();--> statement-breakpoint

SELECT galrc_rebuild_tag_closure_and_pairs();
