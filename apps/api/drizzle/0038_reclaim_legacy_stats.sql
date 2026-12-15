-- 0038：回收旧统计明细表空间（~578MB）并关闭 JIT
--
-- 背景（生产库 778MB 的组成）：
--   * galrc_event_views        4,540,299 行 / 501MB（heap 261MB + 索引 240MB）
--   * galrc_gameDownloadStats    349,996 行 /  77MB
--   两张表合计占全库 75%。0030（统计改为写时增量聚合）之后，新代码只写
--   galrc_stat_windows，这两张旧明细表不再有任何写入方；但历史数据还没回填，
--   空间也没回收。它们仍会占着 PostgreSQL 的页缓存与备份体积，也是生产容器
--   内存占用里最大的一块可回收部分（Dokploy 的数据库内存指标包含页缓存）。
--
-- 本迁移做三件事：
--   1. 把旧明细表按周窗口聚合补进 galrc_stat_windows（口径与
--      scripts/backfill-stat-windows.ts 完全一致：UTC 周一 00:00，周一当天算
--      上一周；0036 的 stat_windows 语句级触发器会同步更新 galrc_stat_totals）；
--   2. TRUNCATE 两张旧表，回收磁盘 + 页缓存（保留表定义，避免破坏 schema/脚本）；
--   3. 关闭本库的 JIT：查询已全部优化到毫秒级，JIT 只会增加编译延迟和内存峰值。
--
-- 幂等与安全：
--   * 回填用 `total = 现有 + EXCLUDED.total`（同窗口里可能同时有旧明细表
--     迁出前的事件和迁出后新表写入的事件，必须相加而不是覆盖）；
--   * 回填与 TRUNCATE 在同一迁移事务里（drizzle migrator 整批事务），成功提交后
--     旧表为空，重放迁移时回填 0 行，不会重复计数；中途失败则整体回滚；
--   * 用 to_regclass 判存在，重放 / 全新库（空表）都安全；
--   * 旧表在回填期间需要扫 4.5M 行，先关掉本事务的 statement_timeout，
--     避免被 0010 设置的 30s 超时打断。
--
-- 注意：旧明细表的最后一条事件在 2026-11-03（新代码上线），stat_windows 从
-- 2026-11-02 这一周开始有数据；这一周两边相加，其余周只有旧表数据。

SET LOCAL statement_timeout = '0';--> statement-breakpoint

DO $$
BEGIN
  IF to_regclass('public.galrc_event_views') IS NOT NULL THEN
    INSERT INTO galrc_stat_windows (kind, target_id, window_start, total, updated_at)
    SELECT event_type,
           target_id,
           (
             date_trunc('week', created_at AT TIME ZONE 'UTC')
             - CASE
                 WHEN EXTRACT(ISODOW FROM created_at AT TIME ZONE 'UTC') = 1
                 THEN interval '7 days'
                 ELSE interval '0'
               END
           )::date,
           COUNT(*),
           now()
    FROM galrc_event_views
    WHERE event_type IN ('game_view', 'tag_view')
    GROUP BY 1, 2, 3
    ON CONFLICT (kind, target_id, window_start)
    DO UPDATE SET
      total = galrc_stat_windows.total + EXCLUDED.total,
      updated_at = now();
  END IF;

  IF to_regclass('public."galrc_gameDownloadStats"') IS NOT NULL THEN
    INSERT INTO galrc_stat_windows (kind, target_id, window_start, total, updated_at)
    SELECT 'game_download',
           game_id,
           (
             date_trunc('week', created_at AT TIME ZONE 'UTC')
             - CASE
                 WHEN EXTRACT(ISODOW FROM created_at AT TIME ZONE 'UTC') = 1
                 THEN interval '7 days'
                 ELSE interval '0'
               END
           )::date,
           COUNT(*),
           now()
    FROM "galrc_gameDownloadStats"
    GROUP BY 1, 2, 3
    ON CONFLICT (kind, target_id, window_start)
    DO UPDATE SET
      total = galrc_stat_windows.total + EXCLUDED.total,
      updated_at = now();
  END IF;
END $$;--> statement-breakpoint

-- 关闭 JIT（仅本库、新建会话生效）：小查询用不上，省内存也降延迟。
-- 非库 owner / 非 superuser 的环境跳过，不让整条迁移失败。
DO $$
BEGIN
  BEGIN
    EXECUTE format('ALTER DATABASE %I SET jit = off', current_database());
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE '跳过 jit=off（权限不足）: %', SQLERRM;
  END;
END $$;--> statement-breakpoint

-- 回收旧明细表数据文件（索引一并清空归零）；表定义与 schema 保持不动。
DO $$
BEGIN
  IF to_regclass('public.galrc_event_views') IS NOT NULL THEN
    TRUNCATE TABLE galrc_event_views;
  END IF;

  IF to_regclass('public."galrc_gameDownloadStats"') IS NOT NULL THEN
    TRUNCATE TABLE "galrc_gameDownloadStats";
  END IF;
END $$;--> statement-breakpoint

-- 批量回填后刷新统计信息，避免优化器继续按空表/旧行数估计划。
ANALYZE galrc_stat_windows;--> statement-breakpoint
ANALYZE galrc_stat_totals;
