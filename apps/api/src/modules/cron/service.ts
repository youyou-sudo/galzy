import {
  alistb,
  buildCoverUrl,
  cloudrevePathExists,
  db,
  eventViewCountSql,
  externalIds,
  forwardTaskLogs,
  gameDownloadCountSql,
  images,
  kungalWorks,
  kungalWorkTitles,
  MeiliClient,
  media,
  otherMedia,
  others,
  producers,
  releases,
  releasesVn,
  searchCloudreveFolders,
  siteConfig,
  sql,
  tags,
  tagsVn,
  vn,
  vnTitles,
  zhtags,
} from '@api/libs'
import { purgeByTags, purgeGamePages } from '@api/libs/cloudflare-cache'
import { acquireLockKv, releaseLockKv } from '@api/libs/redis'
import { and, asc, count, eq, inArray, isNull, or } from 'drizzle-orm'
import { status } from 'elysia'
import type { EnqueuedTask, Index } from 'meilisearch'
import {
  attachGameFilesToMeiliDocs,
  type ExistingGameFilesMeta,
  loadExistingFilesMetaFromMeili,
} from './game-files'
import {
  type AlistbRow,
  type AlistbUpsertRow,
  CLOUDREVE_SYNC_TIME_KEY,
  type CloudreveSyncStats,
  diffCloudreveData,
  diffCloudreveScoped,
  extractAnchor,
  partitionCloudreveWrites,
  processData,
  type RawDataItem,
  type RenameOp,
  resolveAnchors,
} from './lib'

/** 读取 alistb 全量行，path jsonb 在 drizzle 中类型为 unknown，此处归一为 string[] | null */
async function getAlistbRows(): Promise<AlistbRow[]> {
  const rows = await db
    .select({
      id: alistb.id,
      vid: alistb.vid,
      other: alistb.other,
      path: alistb.path,
      anchorKind: alistb.anchorKind,
      kungalId: alistb.kungalId,
      displayId: alistb.displayId,
    })
    .from(alistb)
  return rows.map((r) => ({ ...r, path: r.path as string[] | null }))
}

/**
 * kungal work id（小写）→ 展示身份。两种来源：
 * ① `galrc_kungal_works.vndb_id`：该 work 已有 vndb 锚点 → 'vNNN'；
 * ② `galrc_external_ids`(kind='kungal', canonical_kind='kungal')：该 work 被合并到
 *    另一个 kungal work（且尚无 vndb 锚点）→ 'kg<currentId>'。
 *
 * 两者都归一到「展示身份」，网盘里仍在用旧 kungal id 命名的目录才不会另建条目。
 */
async function getKungalDisplayMap(): Promise<Map<string, string>> {
  const [works, merged, aliased] = await Promise.all([
    db
      .select({ id: kungalWorks.id, vndbId: kungalWorks.vndbId })
      .from(kungalWorks),
    db
      .select({
        externalId: externalIds.externalId,
        canonicalId: externalIds.canonicalId,
      })
      .from(externalIds)
      .where(
        and(
          eq(externalIds.kind, 'kungal'),
          eq(externalIds.canonicalKind, 'kungal'),
        ),
      ),
    // ③ kungal → vndb 别名：该 work 在 galrc_kungal_works 缺行、但身份表已把
    //    它归一到 vNNN 时，目录里的 [kungal-X] 必须落到 vndb 展示身份，
    //    否则会被算成新的 kg 条目（再撞 lower(kungal_id) 唯一索引整轮回滚）。
    db
      .select({
        externalId: externalIds.externalId,
        canonicalId: externalIds.canonicalId,
      })
      .from(externalIds)
      .where(
        and(
          eq(externalIds.kind, 'kungal'),
          eq(externalIds.canonicalKind, 'vndb'),
        ),
      ),
  ])
  const map = new Map<string, string>()
  for (const r of works) {
    if (!r.id) continue
    // 已知 work：展示身份用目录里的权威 id 写法（有 vndb 锚点则直接归到 vNNN）
    map.set(r.id.toLowerCase(), r.vndbId ? r.vndbId.toLowerCase() : `kg${r.id}`)
  }
  // kungal→kungal 合并后写，覆盖同 key 的旧映射
  for (const r of merged) {
    if (r.externalId && r.canonicalId) {
      map.set(r.externalId.toLowerCase(), `kg${r.canonicalId}`)
    }
  }
  // kungal→vndb 别名只补缺：works 表的口径优先，别名兜底
  for (const r of aliased) {
    if (r.externalId && r.canonicalId) {
      const key = r.externalId.toLowerCase()
      if (!map.has(key)) map.set(key, r.canonicalId.toLowerCase())
    }
  }
  return map
}

/** Cloudreve 写入事务（drizzle 事务回调的第一个参数） */
type CloudreveTx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * Cloudreve 写入：先删后写。
 *
 * 顺序反了会撞 23505（display_id / lower(kungal_id)），且一条旧行就能让整轮
 * 事务回滚，所以删除（改名/升级的旧主键行 + 已确认失效的行）必须全部排在
 * insert 之前。全量同步与手动抓取共用这一个写入口。
 */
async function applyCloudreveWrites(
  trx: CloudreveTx,
  ops: {
    renames: RenameOp[]
    toDelete: AlistbRow[]
    upserts: AlistbUpsertRow[]
  },
) {
  const CHUNK_SIZE = 500

  for (let i = 0; i < ops.renames.length; i += CHUNK_SIZE) {
    const chunk = ops.renames.slice(i, i + CHUNK_SIZE)
    await trx.delete(alistb).where(
      inArray(
        alistb.id,
        chunk.map((r) => r.fromId),
      ),
    )
  }

  for (let i = 0; i < ops.toDelete.length; i += CHUNK_SIZE) {
    const chunk = ops.toDelete.slice(i, i + CHUNK_SIZE)
    await trx.delete(alistb).where(
      inArray(
        alistb.id,
        chunk.map((r) => r.id),
      ),
    )
  }

  // Bulk UPSERT in chunks to avoid N per-row round trips。
  // 仅覆盖 vid/anchor 相关列与 path：保留 existing.other，
  // 防止覆盖管理员手工绑定的 other 关联。
  for (let i = 0; i < ops.upserts.length; i += CHUNK_SIZE) {
    const chunk = ops.upserts.slice(i, i + CHUNK_SIZE)
    await trx
      .insert(alistb)
      .values(
        chunk.map((r) => ({
          id: r.id,
          vid: r.vid,
          other: r.other,
          path: r.path,
          anchorKind: r.anchorKind,
          kungalId: r.kungalId,
          displayId: r.displayId,
        })),
      )
      .onConflictDoUpdate({
        target: alistb.id,
        set: {
          vid: sql.raw('excluded.vid'),
          other: sql.raw('galrc_alistb.other'),
          path: sql.raw('excluded.path'),
          anchorKind: sql.raw('excluded.anchor_kind'),
          kungalId: sql.raw('excluded.kungal_id'),
          displayId: sql.raw('excluded.display_id'),
        },
      })
  }
}

/** 手动抓取单次上限：每个 ID 一次 Cloudreve 搜索请求 */
const MANUAL_SYNC_MAX_IDS = 50

/**
 * 把管理员填的 ID 归一成锚点 id 与精确搜索关键词。
 * vndb 允许 `v123` / `123` / `vndb-v123` / `[vndb-v123]`，
 * kungal 允许 `280232` / `kungal-280232` / `[kungal-280232]`。
 */
function parseManualAnchor(
  category: 'vndb' | 'kungal',
  raw: string,
): { id: string; keyword: string } | null {
  const token = raw.trim().replace(/^\[/, '').replace(/\]$/, '')
  if (!token) return null
  if (category === 'vndb') {
    const m = token.match(/^(?:vndb-)?v?(\d+)$/i)
    return m ? { id: `v${m[1]}`, keyword: `[vndb-v${m[1]}]` } : null
  }
  const m = token.match(/^(?:kungal-)?([^\]\s/]+)$/i)
  return m ? { id: m[1], keyword: `[kungal-${m[1]}]` } : null
}

/**
 * 搜索 Cloudreve 中名称含 `[vndb-` 与 `[kungal-` 的文件夹并与 alistb 现有数据计算差异。
 * 同步（cloudreveSyncScript）与巡检（cloudreveSyncCheck）共用。
 *
 * 两次搜索按路径去重后并成一批交给 diff：同一作品若同时以两种命名出现，
 * 会在 resolveAnchors 里归并成一条（多路径），不会产生两个条目。
 */
async function collectCloudreveDiff() {
  // `[vndb-` 是主通道，失败必须整体失败（否则会把整库误判成"搜索不到"）。
  // `[kungal-` 是新增通道，单独失败只降级为空结果并告警：
  // 缺失时 diff 仍靠路径校验保护存量行，不会误删。
  const vndbItems = await searchCloudreveFolders('[vndb-')
  let kungalItems: Awaited<ReturnType<typeof searchCloudreveFolders>> = []
  try {
    kungalItems = await searchCloudreveFolders('[kungal-')
  } catch (e) {
    console.warn(
      `[Cloudreve] '[kungal-' 搜索失败，本次跳过 kungal 命名（存量行由路径校验保护）: ${e instanceof Error ? e.message : String(e)}`,
    )
  }

  const seen = new Set<string>()
  const items = [...vndbItems, ...kungalItems].filter((item) => {
    if (seen.has(item.path)) return false
    seen.add(item.path)
    return true
  })

  const [existing, kungalDisplay] = await Promise.all([
    getAlistbRows(),
    getKungalDisplayMap(),
  ])
  const diff = await diffCloudreveData(
    items.map((item) => ({
      name: item.name,
      path: item.path,
      is_dir: item.type === 1,
      size: item.size,
      type: item.type,
    })),
    existing,
    cloudrevePathExists,
    kungalDisplay,
  )
  return { foldersFound: items.length, diff, existing }
}

export interface MeiliProgress {
  status: 'idle' | 'running' | 'completed' | 'failed'
  type: 'game' | 'tag' | 'producer' | null
  startedAt: string | null
  completedAt: string | null
  totalPages: number
  processedPages: number
  errors: number
  logs: Array<{
    time: string
    level: 'info' | 'error' | 'success'
    message: string
  }>
  lastUpdated: string
}

/**
 * Shared SELECT columns for Meilisearch game documents.
 * Centralizes the 13 correlated subqueries used by:
 * - MeiliSearchData / buildGameMeiliDocsByDisplayIds（全量 + 增量，共享）
 * - syncGamesByDisplayIds（写库后统一增量出口）
 *
 * Each column is a scalar subquery optimized by PostgreSQL's query planner —
 * the shared definition avoids copy-paste drift across the three call sites.
 */
/**
 * Kungal 跨源评分的 SQL 归一（0-100，与 VNDB 的 c_rating 同量纲）。
 *
 * 注意：`galrc_kungal_works.ratings` 是被「序列化两次」的 jsonb ——
 * `jsonb_typeof(ratings)` 是 `string` 而不是 `array`，必须先 `#>> '{}'` 取出文本
 * 再 `::jsonb`，否则 `jsonb_array_elements` 会直接报「cannot get array length of a scalar」。
 *
 * 来源优先级：vndb > bangumi > nextmoe > erogamescape > dlsite。
 * 归一化换算：vndb/bangumi/nextmoe 是 10 分制 ×10，dlsite 是 5 分制 ×20，
 * erogamescape 本身就是 100 分制。`howlongtobeat` 的 score 是通关时长而不是评分，
 * 从取值集合里排除。
 *
 * 排序用（Meilisearch sortable `rating`/votecount）：文档里 kungal 优先、vn 兜底，
 * 否则 kungal-only / vn 行尚未同步到的条目永远是 null，按评分排序时被扔到最后。
 */
const KUNGAL_RATING_SOURCES = sql.raw(
  `('vndb','bangumi','nextmoe','erogamescape','dlsite')`,
)
const KUNGAL_RATING_ORDER = sql.raw(
  `CASE r->>'source' WHEN 'vndb' THEN 1 WHEN 'bangumi' THEN 2 WHEN 'nextmoe' THEN 3 WHEN 'erogamescape' THEN 4 WHEN 'dlsite' THEN 5 ELSE 9 END`,
)
const KUNGAL_RATING_SCALE = sql.raw(
  `CASE r->>'source' WHEN 'dlsite' THEN 20 WHEN 'erogamescape' THEN 1 ELSE 10 END`,
)

/** vndb 锚点版：给 vn 文档做 COALESCE 兜底（vn.c_rating 为空时用 kungal 评分）。 */
const kungalRatingByVndb = sql`(
  SELECT round((r->>'score')::numeric * ${KUNGAL_RATING_SCALE}, 2)
  FROM ${kungalWorks} kw, jsonb_array_elements((kw.ratings #>> '{}')::jsonb) r
  WHERE kw.vndb_id = vn.id
    AND (r->>'score') IS NOT NULL
    AND r->>'source' IN ${KUNGAL_RATING_SOURCES}
  ORDER BY ${KUNGAL_RATING_ORDER}
  LIMIT 1
)`
const kungalVotecountByVndb = sql`(
  SELECT COALESCE((r->>'vote_count')::int, 0)
  FROM ${kungalWorks} kw, jsonb_array_elements((kw.ratings #>> '{}')::jsonb) r
  WHERE kw.vndb_id = vn.id
    AND (r->>'score') IS NOT NULL
    AND r->>'source' IN ${KUNGAL_RATING_SOURCES}
  ORDER BY ${KUNGAL_RATING_ORDER}
  LIMIT 1
)`

/** 当前 join 到的 kungal 行版本（kungal-only 与 vn 缺失回退文档用）。 */
const kungalRatingJoined = sql`(
  SELECT round((r->>'score')::numeric * ${KUNGAL_RATING_SCALE}, 2)
  FROM jsonb_array_elements(((${kungalWorks.ratings}) #>> '{}')::jsonb) r
  WHERE (r->>'score') IS NOT NULL
    AND r->>'source' IN ${KUNGAL_RATING_SOURCES}
  ORDER BY ${KUNGAL_RATING_ORDER}
  LIMIT 1
)`
const kungalVotecountJoined = sql`(
  SELECT COALESCE((r->>'vote_count')::int, 0)
  FROM jsonb_array_elements(((${kungalWorks.ratings}) #>> '{}')::jsonb) r
  WHERE (r->>'score') IS NOT NULL
    AND r->>'source' IN ${KUNGAL_RATING_SOURCES}
  ORDER BY ${KUNGAL_RATING_ORDER}
  LIMIT 1
)`

const gameMeiliDocBase = {
  id: vn.id,
  alias: vn.alias,
  olang: vn.olang,
  devstatus: vn.devstatus,
  // kungal 优先、vn 兜底：既覆盖 kungal-only/未同步条目，也让评分排序口径统一
  // 逐项 ::double precision：COALESCE(numeric, real) 会被 PG 收敛成 real（float4），
  // 70.1 会变成 70.0999984741211；Meilisearch 的 sortable 数值要干净
  rating: sql`COALESCE((${kungalRatingByVndb})::double precision, (${vn.cRating})::double precision)`,
  votecount: sql`(COALESCE(${kungalVotecountByVndb}, ${vn.cVotecount}))::int`,
  // 注意：子查询内的列引用必须显式限定表名（vn/kw/rv/r/t…）。
  // Drizzle 在 sql`` 模板里嵌入列对象只渲染裸列名（如 "id"），
  // 在多表 JOIN 作用域下会造成列歧义（42702）或静默绑定到错误的表。
  description: sql`COALESCE(
    (SELECT kw.intro FROM ${kungalWorks} kw WHERE kw.vndb_id = vn.id LIMIT 1),
    vn.description
  )`,
  released_first: sql`COALESCE(
    (SELECT kw.released_first FROM ${kungalWorks} kw WHERE kw.vndb_id = vn.id LIMIT 1),
    (SELECT MIN(r.released) FROM ${releasesVn} rv INNER JOIN ${releases} r ON r.id = rv.id WHERE rv.vid = vn.id AND r.released IS NOT NULL),
    ''
  )`,
  // 累计数：已 rollup 的历史计数 + 明细剩余行（明细会被 TTL 清理，见 libs/stats.ts）
  dl_count: sql.raw(`${gameDownloadCountSql('vn.id')}::int`),
  vw_count: sql.raw(`${eventViewCountSql('game_view', 'vn.id')}::int`),
  titles: sql`COALESCE(
    (SELECT json_agg(DISTINCT val) FROM (
      SELECT kt.title AS val FROM ${kungalWorkTitles} kt INNER JOIN ${kungalWorks} kw ON kw.id = kt.work_id WHERE kw.vndb_id = vn.id AND kt.title IS NOT NULL AND kt.title <> ''
      UNION
      SELECT kt.latin AS val FROM ${kungalWorkTitles} kt INNER JOIN ${kungalWorks} kw ON kw.id = kt.work_id WHERE kw.vndb_id = vn.id AND kt.latin IS NOT NULL AND kt.latin <> ''
      UNION
      SELECT t.title AS val FROM ${vnTitles} t WHERE t.id = vn.id AND t.title IS NOT NULL AND t.title <> ''
      UNION
      SELECT t.latin AS val FROM ${vnTitles} t WHERE t.id = vn.id AND t.latin IS NOT NULL AND t.latin <> ''
    ) all_titles)::jsonb,
    '[]'::jsonb
  )`,
  tag_names: sql`COALESCE((SELECT json_agg(DISTINCT z.name) FROM ${tagsVn} tv INNER JOIN ${zhtags} z ON tv.tag = z.id WHERE tv.vid = vn.id AND z.exhibition = TRUE), '[]'::json)`,
  tags: sql`COALESCE((SELECT json_agg(DISTINCT tv.tag) FROM ${tagsVn} tv INNER JOIN ${zhtags} z ON tv.tag = z.id WHERE tv.vid = vn.id AND z.exhibition = TRUE), '[]'::json)`,
  titles_obj: sql`COALESCE(
    (SELECT json_agg(row_to_json(kt.*)) FROM (SELECT kt.title, kt.latin, kt.lang FROM ${kungalWorkTitles} kt INNER JOIN ${kungalWorks} kw ON kw.id = kt.work_id WHERE kw.vndb_id = vn.id ORDER BY kt.main DESC NULLS LAST, kt.official DESC NULLS LAST) kt)::jsonb,
    '[]'::jsonb
  ) || COALESCE(
    (SELECT json_agg(row_to_json(t.*)) FROM (
      SELECT t.title, t.latin, t.lang FROM ${vnTitles} t
      WHERE t.id = vn.id
        AND t.lang NOT IN (
          SELECT kt2.lang FROM ${kungalWorkTitles} kt2
          INNER JOIN ${kungalWorks} kw2 ON kw2.id = kt2.work_id
          WHERE kw2.vndb_id = vn.id AND kt2.lang IS NOT NULL
        )
    ) t)::jsonb,
    '[]'::jsonb
  )`,
  images: sql`COALESCE(
    (SELECT row_to_json(kimg.*) FROM (
      SELECT NULL::text AS id,
        kw.cover_url AS url,
         kw.cover_url AS imageUrl,
         kw.cover_width AS width,
         kw.cover_height AS height,
         kw.cover_thumbhash AS thumbhash,
        COALESCE((SELECT i.c_sexual_avg FROM ${images} i WHERE i.id = vn.c_image), 0) AS c_sexual_avg
      FROM ${kungalWorks} kw
      WHERE kw.vndb_id = vn.id AND kw.cover_url IS NOT NULL
        AND kw.cover_width IS NOT NULL AND kw.cover_height IS NOT NULL
        AND kw.cover_height >= kw.cover_width
      ORDER BY kw.synced_at DESC NULLS LAST
      LIMIT 1
    ) kimg),
    (SELECT row_to_json(i.*) FROM (SELECT i.id, i.height, i.width, COALESCE(i.c_sexual_avg, 0) AS c_sexual_avg FROM ${images} i WHERE i.id = vn.c_image) i),
    -- 最后兜底：vndb 也没有图（c_image 为空）时，横版 kungal 封面也好过没有图。
    -- 口径与 libs/image-url 的 shouldUseKungalCover 一致：竖版 > vndb > 横版。
    (SELECT row_to_json(kimg2.*) FROM (
      SELECT NULL::text AS id,
        kw.cover_url AS url,
         kw.cover_url AS imageUrl,
         kw.cover_width AS width,
         kw.cover_height AS height,
         kw.cover_thumbhash AS thumbhash,
        COALESCE((SELECT i.c_sexual_avg FROM ${images} i WHERE i.id = vn.c_image), 0) AS c_sexual_avg
      FROM ${kungalWorks} kw
      WHERE kw.vndb_id = vn.id AND kw.cover_url IS NOT NULL
        AND kw.cover_width IS NOT NULL AND kw.cover_height IS NOT NULL
      ORDER BY kw.synced_at DESC NULLS LAST
      LIMIT 1
    ) kimg2)
  )`,
  releases: sql`COALESCE((SELECT json_agg(row_to_json(rel.*)) FROM (SELECT r.title, r.released FROM ${releasesVn} rv INNER JOIN ${releases} r ON r.id = rv.id WHERE rv.vid = vn.id) rel), '[]'::json)`,
  tags_obj: sql`COALESCE((SELECT json_agg(row_to_json(tag.*)) FROM (SELECT DISTINCT z.alias, z.name, z.id FROM ${tagsVn} tv INNER JOIN ${zhtags} z ON tv.tag = z.id WHERE tv.vid = vn.id AND z.exhibition = TRUE) tag), '[]'::json)`,
  has_download: sql`TRUE`,
}

/** Direct-reference columns used when alistb IS joined (batch indexing path). */
const gameMeiliDocOtherDirect = {
  other: alistb.other,
  otherData: sql`(SELECT row_to_json(other_sub.*) FROM (SELECT o.id, ${alistb.other} AS other, o.title, o.alias, COALESCE((SELECT json_agg(row_to_json(om_sub.*)) FROM (SELECT om.*, (SELECT row_to_json(m.*) FROM ${media} m WHERE m.hash = om.media_hash) AS media FROM ${otherMedia} om WHERE om.other_id = o.id) om_sub), '[]'::json) AS other_media FROM ${others} o WHERE o.id = ${alistb.other}) other_sub)`,
}

/** Shared SELECT columns for Meilisearch producer documents. */
const producerMeiliDocBase = {
  id: producers.id,
  name: producers.name,
  latin: producers.latin,
  original: producers.original,
  alias: producers.alias,
  type: producers.type,
  lang: producers.lang,
  description: producers.description,
}

/** Add a frontend-compatible imageUrl to each document's images field. */
function addImageUrlToDocs(docs: Array<Record<string, unknown>>): void {
  for (const doc of docs) {
    const img = doc.images as Record<string, unknown> | null
    if (img?.id) {
      img.imageUrl = buildCoverUrl(
        img.id as string,
        img.width as number,
        img.height as number,
      )
    } else if (img && !img.imageUrl && img.url) {
      // PostgreSQL lowercases the unquoted imageUrl alias in row_to_json.
      img.imageUrl = img.url
    }
  }
}

export const CronService = {
  async cloudreveSyncScript() {
    const lockKey = 'galzy:lock:cron:runCloudreveData'
    const lockValue = crypto.randomUUID()
    const lockTimeout = 120000

    const lock = await acquireLockKv(lockKey, lockValue, lockTimeout)
    if (!lock) return null
    const startedAt = Date.now()
    try {
      const { foldersFound, diff, existing } = await collectCloudreveDiff()
      // 写入前分流：被存量行占住唯一索引的行跳过并上报，绝不靠事务回滚兜底
      const { upserts, blocked } = partitionCloudreveWrites(diff, existing)

      const stats = {
        foldersFound,
        processedVids: diff.chunks.length + diff.unchanged,
        added: diff.added,
        updated: diff.updated,
        kept: diff.toKeep.length,
        deleted: diff.toDelete.length,
        renamed: diff.renamed,
        blocked: blocked.length,
      }
      if (blocked.length > 0) {
        console.warn(
          `[Cloudreve] ${blocked.length} 行因唯一索引被占用跳过: ${blocked
            .slice(0, 5)
            .map((b) => `${b.displayId}(${b.reason} ← ${b.occupantId})`)
            .join(', ')}`,
        )
      }
      const record: CloudreveSyncStats = {
        lastUpdate: Date.now(),
        ...stats,
        tookMs: Date.now() - startedAt,
      }

      await db.transaction(async (trx) => {
        await applyCloudreveWrites(trx, {
          renames: diff.renames,
          toDelete: diff.toDelete,
          upserts,
        })

        await trx
          .insert(siteConfig)
          .values({
            key: CLOUDREVE_SYNC_TIME_KEY,
            config: record as any,
          })
          .onConflictDoUpdate({
            target: siteConfig.key,
            set: {
              config: record as any,
            },
          })
      })
      const blockedSet = new Set(blocked.map((b) => b.displayId.toLowerCase()))
      const addedRows = diff.addedRows.filter(
        (r) => !blockedSet.has(r.displayId.toLowerCase()),
      )
      console.log('cloudreveSyncScript 运行成功喵', stats)
      // 注：后续的 VNDB 增量同步已迁移到队列（cloudreve handler 成功后显式入队
      // vndb-delta），此处不再直接触发；读缓存已全部删除，无需再做缓存失效。
      return { ok: true, ...stats, addedRows }
    } catch (e) {
      console.error('cloudreveSyncScript 运行失败喵', e)
      return {
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      }
    } finally {
      await releaseLockKv(lockKey, lockValue)
    }
  },

  /** 只读巡检：搜索 Cloudreve 并对比 alistb，报告待新增/更新/删除与无文件游戏，不落库 */
  async cloudreveSyncCheck() {
    const { foldersFound, diff, existing } = await collectCloudreveDiff()
    // 与同步同一条分流逻辑：这里列出「同步也写不进去」的行，
    // 避免待新增数量长期不降却看不出原因。
    const { blocked } = partitionCloudreveWrites(diff, existing)

    // VNDB 数据存在但无 alistb 行（无文件条目）的游戏
    const [countRow] = await db
      .select({ count: count() })
      .from(vn)
      .leftJoin(alistb, eq(alistb.vid, vn.id))
      .where(isNull(alistb.vid))
    const vnNoAlistbSamples = await db
      .select({ id: vn.id })
      .from(vn)
      .leftJoin(alistb, eq(alistb.vid, vn.id))
      .where(isNull(alistb.vid))
      .orderBy(vn.id)
      .limit(100)

    return {
      foldersFound,
      processedVids: diff.chunks.length + diff.unchanged,
      added: diff.added,
      updated: diff.updated,
      kept: diff.toKeep.length,
      deleted: diff.toDelete.length,
      renamed: diff.renamed,
      blocked: blocked.length,
      blockedRows: blocked,
      anchorHits: diff.anchorHits,
      /** >0 表示同一作品存在多种网盘命名，已归并成一条（多路径） */
      collapsed: diff.collapsed,
      addedRows: diff.addedRows,
      updatedRows: diff.updatedRows,
      renamedRows: diff.renamedRows,
      staleDeadRows: diff.staleDeadRows,
      staleAliveRows: diff.staleAliveRows,
      vnWithoutAlistb: {
        total: Number(countRow?.count ?? 0),
        truncated: Number(countRow?.count ?? 0) > 100,
        samples: vnNoAlistbSamples.map((r) => r.id),
      },
    }
  },

  /**
   * 手动抓取指定条目：按 ID 精确搜索 Cloudreve 目录，只写这几条，绝不删除。
   *
   * 用于全量同步漏掉个别目录的场景（新目录还没进 Cloudreve 搜索索引、
   * 整批 `[kungal-` 搜索结果被分页截断等）：管理员直接给出 ID 与分类，
   * 这里按 `[vndb-vNNN]` / `[kungal-X]` 精确搜名，再走与全量同步同一套
   * 锚点解析、写入分流与事务。
   *
   * 路径取并集：手动抓取只看到部分目录，写入时保留库里已有的路径，
   * 绝不因为「这次没搜到」就把同一作品的另一个目录抹掉。
   */
  async cloudreveManualSync({
    category,
    ids,
  }: {
    category: 'vndb' | 'kungal'
    ids: string
  }) {
    const tokens = ids
      .split(/[\s,，、;；]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (tokens.length === 0) throw status(400, '请至少填写一个 ID')
    if (tokens.length > MANUAL_SYNC_MAX_IDS) {
      throw status(400, `一次最多抓取 ${MANUAL_SYNC_MAX_IDS} 个 ID`)
    }

    const invalid: string[] = []
    const targets: Array<{ id: string; keyword: string }> = []
    const seenTargets = new Set<string>()
    for (const token of tokens) {
      const parsed = parseManualAnchor(category, token)
      if (parsed) {
        const key = parsed.id.toLowerCase()
        if (!seenTargets.has(key)) {
          seenTargets.add(key)
          targets.push(parsed)
        }
      } else {
        invalid.push(token)
      }
    }
    if (targets.length === 0) {
      throw status(400, `没有可识别的 ${category} ID：${invalid.join(', ')}`)
    }

    // 与全量同步共用同一把锁，避免两边同时写 alistb
    const lockKey = 'galzy:lock:cron:runCloudreveData'
    const lockValue = crypto.randomUUID()
    const lock = await acquireLockKv(lockKey, lockValue, 120000)
    if (!lock) {
      return { ok: false, message: '已有 Cloudreve 同步正在运行，请稍后再试' }
    }

    const startedAt = Date.now()
    try {
      // 1) 先向渠道解析关联 ID（不写库）：无论输入 VNDB 还是 Kungal，先拿到双渠道 ID 映射
      const targetIds = targets.map((t) => t.id)
      const metadataErrors: string[] = []
      const [{ VndbSync }, { KungalSync }] = await Promise.all([
        import('@api/modules/vndb-sync/service'),
        import('@api/modules/kungal-sync/service'),
      ])

      const [existing, initialKungalDisplay, resolvedKungal] =
        await Promise.all([
          getAlistbRows(),
          getKungalDisplayMap(),
          KungalSync.resolveWorksByIds(
            category === 'vndb'
              ? { vndbIds: targetIds }
              : { kungalIds: targetIds },
          ),
        ])
      metadataErrors.push(...resolvedKungal.errors)

      const vndbToKungalId = new Map(resolvedKungal.vndbToKungalId)
      const kungalToVndbId = new Map(resolvedKungal.kungalToVndbId)

      // 用本地 kungalDisplay 补齐跨渠道关联映射（覆盖 Kungal 瞬时失败或已入库的场景）
      if (category === 'vndb') {
        for (const [kgLower, display] of initialKungalDisplay) {
          if (
            /^v\d+$/i.test(display) &&
            !vndbToKungalId.has(display.toLowerCase())
          ) {
            vndbToKungalId.set(display.toLowerCase(), kgLower)
          }
        }
      } else {
        for (const target of targets) {
          const key = target.id.toLowerCase()
          const resolved = initialKungalDisplay.get(key)
          if (
            resolved &&
            /^v\d+$/i.test(resolved) &&
            !kungalToVndbId.has(key)
          ) {
            kungalToVndbId.set(key, resolved.toLowerCase())
          }
        }
      }

      // 2) 用主渠道 ID 与关联渠道 ID 并行搜索 Cloudreve 目录；只有网盘命中才入库
      const seen = new Set<string>()
      const items: RawDataItem[] = []
      const requested: Array<{
        id: string
        keyword: string
        linkedId?: string
        folders: Array<{ name: string; path: string }>
      }> = []
      const foundTargets: Array<{
        id: string
        keyword: string
        linkedId?: string
      }> = []

      for (const target of targets) {
        const key = target.id.toLowerCase()
        const linkedId =
          category === 'vndb'
            ? vndbToKungalId.get(key)
            : kungalToVndbId.get(key)

        const specs: Array<{
          kind: 'vndb' | 'kungal'
          id: string
          keyword: string
          secondary?: boolean
        }> = [{ kind: category, id: target.id, keyword: target.keyword }]
        if (linkedId) {
          const linkedKind = category === 'vndb' ? 'kungal' : 'vndb'
          specs.push({
            kind: linkedKind,
            id: linkedId,
            keyword: `[${linkedKind}-${linkedId}]`,
            secondary: true,
          })
        }

        const searchResults = await Promise.all(
          specs.map(async (spec) => {
            try {
              const found = await searchCloudreveFolders(spec.keyword)
              // 搜索是子串命中，按锚点精确过滤，避免 `[kungal-28]` 之类误抓
              return found.filter((item) => {
                const anchor = extractAnchor(item.name)
                return (
                  anchor !== null &&
                  anchor.kind === spec.kind &&
                  anchor.id.toLowerCase() === spec.id.toLowerCase()
                )
              })
            } catch (err) {
              if (!spec.secondary) throw err
              console.warn(
                `[Cloudreve] 关联渠道 ${spec.keyword} 搜索失败，跳过: ${err instanceof Error ? err.message : String(err)}`,
              )
              return []
            }
          }),
        )

        const matchedMap = new Map<
          string,
          Awaited<ReturnType<typeof searchCloudreveFolders>>[number]
        >()
        for (const list of searchResults) {
          for (const item of list) {
            matchedMap.set(item.path, item)
          }
        }

        const matched = [...matchedMap.values()]
        requested.push({
          id: target.id,
          keyword: target.keyword,
          ...(linkedId ? { linkedId } : {}),
          folders: matched.map((f) => ({ name: f.name, path: f.path })),
        })
        if (matched.length > 0) {
          foundTargets.push({ ...target, ...(linkedId ? { linkedId } : {}) })
        }
        for (const item of matched) {
          if (seen.has(item.path)) continue
          seen.add(item.path)
          items.push({
            name: item.name,
            path: item.path,
            is_dir: item.type === 1,
            size: item.size,
            type: item.type,
          })
        }
      }

      const notFound = requested
        .filter((r) => r.folders.length === 0)
        .map((r) => r.id)

      // 没有任何 ID 命中网盘目录：不写入元数据，不写 alistb，直接返回给管理员提示
      if (foundTargets.length === 0) {
        const stats = {
          foldersFound: 0,
          added: 0,
          updated: 0,
          unchanged: 0,
          renamed: 0,
          wrote: 0,
          blocked: 0,
          blockedRows: [],
          addedRows: [],
          updatedRows: [],
          renamedRows: [],
          vndbSynced: 0,
          kungalSynced: 0,
          metadataErrors,
          meiliDocs: 0,
          tookMs: Date.now() - startedAt,
        }
        return {
          ok: true,
          category,
          requested,
          notFound,
          invalid,
          ...stats,
        }
      }

      // 3) 仅对网盘命中的条目落库元数据：
      //    - category === 'vndb'：同步 VNDB 完整数据 + 已解析的 Kungal 关联数据；
      //    - category === 'kungal'：仅落库已解析的 Kungal 数据（不拉 VNDB）。
      let vndbSynced = 0
      let kungalSynced = 0
      if (category === 'vndb') {
        const foundVids = foundTargets.map((t) => t.id)
        const foundKungalEntries: Array<
          [
            string | null,
            typeof resolvedKungal.resolvedByVndb extends Map<string, infer V>
              ? V
              : never,
          ]
        > = []
        for (const t of foundTargets) {
          const item = resolvedKungal.resolvedByVndb.get(t.id.toLowerCase())
          if (item) foundKungalEntries.push([t.id.toLowerCase(), item])
        }
        const [vndbRes, kungalRes] = await Promise.all([
          VndbSync.syncVnsByIds(foundVids),
          KungalSync.upsertResolvedWorks(foundKungalEntries),
        ])
        vndbSynced = vndbRes.synced
        kungalSynced = kungalRes.syncedWorkIds.length
        metadataErrors.push(...vndbRes.errors, ...kungalRes.errors)
      } else {
        const foundKungalEntries: Array<
          [
            string | null,
            typeof resolvedKungal.resolvedByKungal extends Map<string, infer V>
              ? V
              : never,
          ]
        > = []
        for (const t of foundTargets) {
          const item = resolvedKungal.resolvedByKungal.get(t.id.toLowerCase())
          if (item) foundKungalEntries.push([null, item])
        }
        const kungalRes =
          await KungalSync.upsertResolvedWorks(foundKungalEntries)
        kungalSynced = kungalRes.syncedWorkIds.length
        metadataErrors.push(...kungalRes.errors)
      }

      // 重新读取 kungalDisplay（已包含刚刚落库的 Kungal→VNDB 锚点，保持 VNDB ID 优先路由）
      const kungalDisplay = await getKungalDisplayMap()

      const diff = diffCloudreveScoped(items, existing, kungalDisplay)

      // 路径并集：库里已有的路径保留，只补上这次搜到的
      const byId = new Map(existing.map((r) => [r.id, r]))
      const mergePaths = (
        row: AlistbUpsertRow,
        prev: AlistbRow | undefined,
      ) => {
        if (!prev?.path?.length) return
        row.path = [...new Set([...row.path, ...prev.path])]
      }
      for (const row of diff.chunks) mergePaths(row, byId.get(row.id))
      for (const op of diff.renames) mergePaths(op.row, byId.get(op.fromId))

      const { upserts, blocked } = partitionCloudreveWrites(diff, existing)

      if (upserts.length > 0 || diff.renames.length > 0) {
        await db.transaction(async (trx) => {
          await applyCloudreveWrites(trx, {
            renames: diff.renames,
            toDelete: [],
            upserts,
          })
        })
      }

      // 4) 立即将本次命中的条目写入/更新到 Meilisearch 索引（无需等全量重建）
      const resolvedDisplayIds = resolveAnchors(
        processData(items),
        kungalDisplay,
      ).map((r) => r.id)
      const foundDisplayIds = foundTargets.map((t) => {
        if (category === 'vndb') return t.id.toLowerCase()
        const mapped = kungalDisplay.get(t.id.toLowerCase())
        return mapped ?? `kg${t.id.toLowerCase()}`
      })
      const touched = [
        ...new Set([
          ...upserts.map((r) => r.displayId),
          ...diff.renames.map((r) => r.row.displayId),
          ...resolvedDisplayIds,
          ...foundDisplayIds,
        ]),
      ]
      const meiliDocs =
        touched.length > 0
          ? await CronService.syncGamesByDisplayIds(touched, { wait: true })
          : 0
      if (touched.length > 0) {
        await Promise.all(touched.map((id) => purgeGamePages(id))).catch(
          (err) => {
            console.warn(
              `[Cloudreve] 手动抓取后清理 CDN 缓存失败: ${err instanceof Error ? err.message : String(err)}`,
            )
          },
        )
      }

      const stats = {
        foldersFound: items.length,
        added: diff.added,
        updated: diff.updated,
        unchanged: diff.unchanged,
        renamed: diff.renamed,
        wrote: upserts.length,
        blocked: blocked.length,
        blockedRows: blocked,
        addedRows: diff.addedRows,
        updatedRows: diff.updatedRows,
        renamedRows: diff.renamedRows,
        vndbSynced,
        kungalSynced,
        metadataErrors,
        meiliDocs,
        tookMs: Date.now() - startedAt,
      }
      console.log('cloudreveManualSync 运行成功喵', {
        category,
        targets: targets.length,
        ...stats,
      })
      return {
        ok: true,
        category,
        requested,
        notFound,
        invalid,
        ...stats,
      }
    } catch (e) {
      console.error('cloudreveManualSync 运行失败喵', e)
      return {
        ok: false,
        message: e instanceof Error ? e.message : String(e),
      }
    } finally {
      await releaseLockKv(lockKey, lockValue)
    }
  },

  /** 调试用：预览 Cloudreve 搜索命中（文件名/ID/路径），不落库 */
  async cloudreveSearchPreview({
    keyword = '[vndb-',
    limit = 20,
  }: {
    keyword?: string
    limit?: number
  }) {
    const found = await searchCloudreveFolders(keyword)
    const items = found.slice(0, limit)
    const email = process.env.CLOUDREVE_EMAIL ?? ''
    const at = email.indexOf('@')
    return {
      host: process.env.CLOUDREVE_HOST,
      email: at > 1 ? `${email.slice(0, 1)}***${email.slice(at)}` : email,
      keyword,
      total: found.length,
      items: items.map(({ id, name, path, size }) => ({
        id,
        name,
        path,
        size,
      })),
    }
  },

  // 提取数据处理逻辑为独立方法，便于优化和测试
  processAlistData(alistData: Array<{ name: string }>) {
    const results: {
      vid?: string
      kungal?: string
      other?: string
      id: string
    }[] = []
    // [vndb-v123] / [kungal-X] / [other-xxx] 可同时出现，按优先级取展示键
    const idPattern = /\[(vndb-(v\d+)|kungal-([^\]\s/]+)|other-(\w+))\]/gi

    for (const item of alistData) {
      const matches = Array.from(item.name.matchAll(idPattern))
      const record: { vid?: string; kungal?: string; other?: string } = {}

      for (const match of matches) {
        if (match[2]) record.vid = match[2] // vndb-vxxx
        if (match[3]) record.kungal = match[3] // kungal-xxxx（原样大小写）
        if (match[4]) record.other = match[4] // other-xxx
      }

      // 只收集至少有一个字段的项
      if (Object.keys(record).length > 0) {
        let id = ''
        if (record.vid) {
          id = record.vid
        } else if (record.kungal) {
          id = `kg${record.kungal}`
        } else if (record.other) {
          id = record.other
        }
        if (record.other) id = `${id}-${record.other}`
        results.push({ ...record, id })
      }
    }

    return results
  },

  deduplicateResults(
    results: Array<{
      vid?: string
      kungal?: string
      other?: string
      id: string
    }>,
  ) {
    const dedupedMap = new Map<
      string,
      { vid?: string; kungal?: string; other?: string; id: string }
    >()

    for (const item of results) {
      // kungal 锚点也参与去重，否则同一 kungal 条目会重复出现
      const key =
        item.vid ||
        (item.kungal ? `kg${item.kungal}` : undefined) ||
        crypto.randomUUID()
      if (!dedupedMap.has(key)) {
        dedupedMap.set(key, item)
      }
    }

    return Array.from(dedupedMap.values())
  },

  async updateMeiliProgress(
    type: 'game' | 'tag' | 'producer',
    partial: Partial<MeiliProgress>,
  ) {
    const key =
      type === 'game'
        ? 'meiliSearchProgress_game'
        : type === 'tag'
          ? 'meiliSearchProgress_tag'
          : 'meiliSearchProgress_producer'
    const current = await this.getMeiliProgress(type)
    const updated: MeiliProgress = {
      ...current,
      ...partial,
      lastUpdated: new Date().toISOString(),
    }
    await db
      .insert(siteConfig)
      .values({ key, config: updated as any })
      .onConflictDoUpdate({
        target: siteConfig.key,
        set: { config: updated as any },
      })
    // 同 VndbSync/KungalSync：进度 JSON 里的日志桥接到当前队列任务
    // （/admin/tasks 任务详情读的是 galrc_queue_job_log）。
    forwardTaskLogs(partial.logs)
  },

  async getMeiliProgress(
    type: 'game' | 'tag' | 'producer',
  ): Promise<MeiliProgress> {
    const key =
      type === 'game'
        ? 'meiliSearchProgress_game'
        : type === 'tag'
          ? 'meiliSearchProgress_tag'
          : 'meiliSearchProgress_producer'
    const row = await db
      .select({ config: siteConfig.config })
      .from(siteConfig)
      .where(eq(siteConfig.key, key))
      .limit(1)
    return (
      (row[0]?.config as MeiliProgress) ?? {
        status: 'idle',
        type: null,
        startedAt: null,
        completedAt: null,
        totalPages: 0,
        processedPages: 0,
        errors: 0,
        logs: [],
        lastUpdated: new Date().toISOString(),
      }
    )
  },

  async addMeiliLog(
    type: 'game' | 'tag' | 'producer',
    level: MeiliProgress['logs'][0]['level'],
    message: string,
  ) {
    const current = await this.getMeiliProgress(type)
    const logs = [
      ...current.logs,
      { time: new Date().toISOString(), level, message },
    ].slice(-100)
    await this.updateMeiliProgress(type, { logs })
  },

  async meiliSearchAddIndex(
    onProgress?: (processed: number, total: number) => void,
  ) {
    try {
      const { totalPages } = await this.getMeiliSearchDataInfo()

      await this.updateMeiliProgress('game', {
        status: 'running',
        type: 'game',
        startedAt: new Date().toISOString(),
        completedAt: null,
        totalPages,
        processedPages: 0,
        errors: 0,
        logs: [
          {
            time: new Date().toISOString(),
            level: 'info',
            message: `游戏索引重建开始: ${totalPages} 页`,
          },
        ],
      })

      const index = await MeiliClient.index(
        process.env.MEILISEARCH_INDEXNAME || 'galzy_games',
      )
      // 滚动模式：不清空索引（避免用户短暂搜到空结果），逐页覆盖写入，末尾差集删除过期文档。
      await this.addMeiliLog(
        'game',
        'info',
        '滚动更新开始（保留现有索引，不清空），正在读取已有文件列表哈希…',
      )
      const existingFilesMeta = await loadExistingFilesMetaFromMeili(
        index as any,
      )

      const pageSize = 500
      const concurrencyLimit = 3
      // addDocuments 只是把任务入队（索引本身也是首个写入任务被处理时才隐式创建），
      // 差集删除前必须等它们全部落盘，否则在全新 Meilisearch 上 getDocuments 会 404。
      const writeTasks: EnqueuedTask[] = []

      for (let i = 0; i < totalPages; i += concurrencyLimit) {
        const batch = []
        for (let j = 0; j < concurrencyLimit && i + j < totalPages; j++) {
          batch.push(
            this.indexPageWithRetry(index, pageSize, i + j, existingFilesMeta),
          )
        }
        for (const task of await Promise.all(batch)) {
          if (task) writeTasks.push(task)
        }
        const processed = Math.min(i + concurrencyLimit, totalPages)
        await this.updateMeiliProgress('game', { processedPages: processed })
        onProgress?.(processed, totalPages)
        await this.addMeiliLog(
          'game',
          'info',
          `索引进度: ${processed}/${totalPages} 页（含文件列表同步）`,
        )
      }

      // Configure index settings for unified search
      let task
      task = await index.updateFilterableAttributes([
        'olang',
        'devstatus',
        'tags',
        'has_download',
        'released_first',
        'images.c_sexual_avg',
      ])
      await MeiliClient.tasks.waitForTask(task.taskUid, { timeout: 300_000 })

      task = await index.updateSortableAttributes([
        'released_first',
        'rating',
        'votecount',
        'dl_count',
        'vw_count',
        'id',
      ])
      await MeiliClient.tasks.waitForTask(task.taskUid, { timeout: 300_000 })

      task = await index.updateSearchableAttributes([
        'titles',
        'alias',
        'description',
        'tag_names',
      ])
      await MeiliClient.tasks.waitForTask(task.taskUid, { timeout: 300_000 })
      await this.addMeiliLog(
        'game',
        'success',
        '已更新索引设置（筛选、排序、搜索字段）',
      )

      // 差集删除：DB 中有文件的展示身份（alistb.display_id）之外的游戏文档视为过期。
      // 口径必须是「展示身份」而不是 vid：kungal-only 条目没有 vid，
      // 用 vid 集合会把它自己的索引文档当成过期文档删掉。
      const liveVids = new Set(
        (await db.selectDistinct({ displayId: alistb.displayId }).from(alistb))
          .map((r) => r.displayId)
          .filter((v): v is string => v != null),
      )
      await waitForMeiliWriteTasks(writeTasks)
      const pruned = await pruneStaleDocs(index, liveVids)
      await this.addMeiliLog('game', 'info', `清理过期索引文档: ${pruned} 条`)

      await this.updateMeiliProgress('game', {
        status: 'completed',
        completedAt: new Date().toISOString(),
      })
      await this.addMeiliLog('game', 'success', '游戏索引重建完成')
      await purgeByTags(['page-home', 'page-games'])
      return { code: 200 }
    } catch (e) {
      console.error('meiliSearchAddIndex 运行失败喵', e)
      await this.updateMeiliProgress('game', {
        status: 'failed',
        completedAt: new Date().toISOString(),
        errors: (await this.getMeiliProgress('game')).errors + 1,
      })
      await this.addMeiliLog('game', 'error', `重建失败: ${String(e)}`)
      throw status(500, `meiliSearchAddIndex 运行失败喵 ${e}`)
    }
  },

  async indexPageWithRetry(
    index: any,
    pageSize: number,
    pageIndex: number,
    existingFilesMeta: Map<string, ExistingGameFilesMeta> = new Map(),
    retries = 3,
  ) {
    for (let i = 0; i < retries; i++) {
      try {
        const { items } = await MeiliSearchData(pageSize, pageIndex)
        if (items.length === 0) return null
        await attachGameFilesToMeiliDocs(items, existingFilesMeta, {
          concurrency: 6,
        })
        return (await index.addDocuments(items)) as EnqueuedTask
      } catch (e) {
        console.error(
          `索引分页 ${pageIndex} 失败 (尝试 ${i + 1}/${retries})`,
          e,
        )
        if (i === retries - 1) throw e
        await new Promise((resolve) => setTimeout(resolve, 1000 * (i + 1)))
      }
    }
  },

  async meiliSearchAddTag(
    onProgress?: (processed: number, total: number) => void,
  ) {
    try {
      const { totalPages } = await this.getTagDataInfo()

      await this.updateMeiliProgress('tag', {
        status: 'running',
        type: 'tag',
        startedAt: new Date().toISOString(),
        completedAt: null,
        totalPages,
        processedPages: 0,
        errors: 0,
        logs: [
          {
            time: new Date().toISOString(),
            level: 'info',
            message: `标签索引重建开始: ${totalPages} 页`,
          },
        ],
      })

      const index = await MeiliClient.index(
        process.env.MEILISEARCH_TAG_INDEXNAME || 'galrc_Tag',
      )
      // 滚动模式：不清空索引，逐页覆盖写入，末尾差集删除过期文档。
      await this.addMeiliLog(
        'tag',
        'info',
        '滚动更新开始（保留现有索引，不清空）',
      )

      const pageSize = 500
      const concurrencyLimit = 3
      // 写入任务必须先落盘再差集删除（详见 waitForMeiliWriteTasks 的注释）。
      const writeTasks: EnqueuedTask[] = []

      for (let i = 0; i < totalPages; i += concurrencyLimit) {
        const batch = []
        for (let j = 0; j < concurrencyLimit && i + j < totalPages; j++) {
          batch.push(this.indexTagPageWithRetry(index, pageSize, i + j))
        }
        for (const task of await Promise.all(batch)) {
          if (task) writeTasks.push(task)
        }
        const processed = Math.min(i + concurrencyLimit, totalPages)
        await this.updateMeiliProgress('tag', { processedPages: processed })
        onProgress?.(processed, totalPages)
        await this.addMeiliLog(
          'tag',
          'info',
          `索引进度: ${processed}/${totalPages} 页`,
        )
      }

      // 差集删除：DB 中处于 exhibition 的 tag 之外的标签文档视为过期。
      const liveTagIds = new Set(
        (
          await db
            .select({ id: tags.id })
            .from(tags)
            .innerJoin(zhtags, eq(tags.id, zhtags.id))
            .where(eq(zhtags.exhibition, true))
        ).map((r) => r.id),
      )
      await waitForMeiliWriteTasks(writeTasks)
      const pruned = await pruneStaleDocs(index, liveTagIds)
      await this.addMeiliLog('tag', 'info', `清理过期索引文档: ${pruned} 条`)

      await this.updateMeiliProgress('tag', {
        status: 'completed',
        completedAt: new Date().toISOString(),
      })
      await this.addMeiliLog('tag', 'success', '标签索引重建完成')
      return { code: 200 }
    } catch (e) {
      console.error('meiliSearchAddTag 运行失败喵', e)
      await this.updateMeiliProgress('tag', {
        status: 'failed',
        completedAt: new Date().toISOString(),
        errors: (await this.getMeiliProgress('tag')).errors + 1,
      })
      await this.addMeiliLog('tag', 'error', `重建失败: ${String(e)}`)
      throw status(500, `meiliSearchAddTag 运行失败喵 ${e}`)
    }
  },

  async indexTagPageWithRetry(
    index: any,
    pageSize: number,
    pageIndex: number,
    retries = 3,
  ) {
    for (let i = 0; i < retries; i++) {
      try {
        const { items } = await tagAllGet(pageSize, pageIndex)
        if (items.length === 0) return null
        return (await index.addDocuments(items)) as EnqueuedTask
      } catch (e) {
        console.error(
          `标签索引分页 ${pageIndex} 失败 (尝试 ${i + 1}/${retries})`,
          e,
        )
        if (i === retries - 1) throw e
        await new Promise((resolve) => setTimeout(resolve, 1000 * (i + 1)))
      }
    }
  },

  async meiliSearchAddProducer(
    onProgress?: (processed: number, total: number) => void,
  ) {
    try {
      const { totalPages } = await this.getProducerDataInfo()

      await this.updateMeiliProgress('producer', {
        status: 'running',
        type: 'producer',
        startedAt: new Date().toISOString(),
        completedAt: null,
        totalPages,
        processedPages: 0,
        errors: 0,
        logs: [
          {
            time: new Date().toISOString(),
            level: 'info',
            message: `厂商索引重建开始: ${totalPages} 页`,
          },
        ],
      })

      const index = await MeiliClient.index(
        process.env.MEILISEARCH_PRODUCER_INDEXNAME || 'galrc_Producer',
      )
      // 滚动模式：不清空索引，逐页覆盖写入，末尾差集删除过期文档。
      await this.addMeiliLog(
        'producer',
        'info',
        '滚动更新开始（保留现有索引，不清空）',
      )

      const pageSize = 500
      const concurrencyLimit = 3
      // 写入任务必须先落盘再差集删除（详见 waitForMeiliWriteTasks 的注释）。
      const writeTasks: EnqueuedTask[] = []

      for (let i = 0; i < totalPages; i += concurrencyLimit) {
        const batch = []
        for (let j = 0; j < concurrencyLimit && i + j < totalPages; j++) {
          batch.push(this.indexProducerPageWithRetry(index, pageSize, i + j))
        }
        for (const task of await Promise.all(batch)) {
          if (task) writeTasks.push(task)
        }
        const processed = Math.min(i + concurrencyLimit, totalPages)
        await this.updateMeiliProgress('producer', {
          processedPages: processed,
        })
        onProgress?.(processed, totalPages)
        await this.addMeiliLog(
          'producer',
          'info',
          `索引进度: ${processed}/${totalPages} 页`,
        )
      }

      // Configure index settings
      let task
      task = await index.updateFilterableAttributes(['type', 'lang'])
      await MeiliClient.tasks.waitForTask(task.taskUid, { timeout: 300_000 })

      task = await index.updateSearchableAttributes([
        'name',
        'latin',
        'original',
        'alias',
        'description',
      ])
      await MeiliClient.tasks.waitForTask(task.taskUid, { timeout: 300_000 })

      // Finite pagination caps hits at maxTotalHits (default 1000) — raise it so
      // every producer stays reachable through the paginated browse page.
      task = await index.updatePagination({ maxTotalHits: 10000 })
      await MeiliClient.tasks.waitForTask(task.taskUid, { timeout: 300_000 })
      await this.addMeiliLog(
        'producer',
        'success',
        '已更新索引设置（筛选、搜索字段、分页上限）',
      )

      // 差集删除：DB 中已不存在的 producer 文档视为过期。
      const liveProducerIds = new Set(
        (await db.select({ id: producers.id }).from(producers)).map(
          (r) => r.id,
        ),
      )
      await waitForMeiliWriteTasks(writeTasks)
      const pruned = await pruneStaleDocs(index, liveProducerIds)
      await this.addMeiliLog(
        'producer',
        'info',
        `清理过期索引文档: ${pruned} 条`,
      )

      await this.updateMeiliProgress('producer', {
        status: 'completed',
        completedAt: new Date().toISOString(),
      })
      await this.addMeiliLog('producer', 'success', '厂商索引重建完成')
      return { code: 200 }
    } catch (e) {
      console.error('meiliSearchAddProducer 运行失败喵', e)
      await this.updateMeiliProgress('producer', {
        status: 'failed',
        completedAt: new Date().toISOString(),
        errors: (await this.getMeiliProgress('producer')).errors + 1,
      })
      await this.addMeiliLog('producer', 'error', `重建失败: ${String(e)}`)
      throw status(500, `meiliSearchAddProducer 运行失败喵 ${e}`)
    }
  },

  async indexProducerPageWithRetry(
    index: Index,
    pageSize: number,
    pageIndex: number,
    retries = 3,
  ) {
    for (let i = 0; i < retries; i++) {
      try {
        const { items } = await producerAllGet(pageSize, pageIndex)
        if (items.length === 0) return null
        return await index.addDocuments(items)
      } catch (e) {
        console.error(
          `厂商索引分页 ${pageIndex} 失败 (尝试 ${i + 1}/${retries})`,
          e,
        )
        if (i === retries - 1) throw e
        const { promise, resolve } = Promise.withResolvers<void>()
        setTimeout(resolve, 1000 * (i + 1))
        await promise
      }
    }
  },

  /**
   * 增量同步：按展示身份推送「完整」游戏文档。
   *
   * 这是所有写库后刷新搜索的**统一出口**（vndb-sync / kungal-sync / 单条修复）：
   * 文档构建走 buildGameMeiliDocsByDisplayIds —— 有 vn 行走 vn 聚合（内部
   * kungal 数据优先覆盖），vn 行缺失时整条回退 kungal 数据源。
   *
   * 旧实现拆成「vn 驱动」与「kungal-only 驱动」两条通道，而
   * 「alistb 有 vid、vn 行还没同步到」的条目两条都覆盖不到：详情页因为读侧
   * 有 kungal 回退能正常打开，搜索/列表却永远缺这一条。
   */
  async syncGamesByDisplayIds(
    displayIds: string[],
    options?: { wait?: boolean },
  ) {
    const ids = [...new Set(displayIds.filter((id): id is string => !!id))]
    if (ids.length === 0) return 0
    const index = MeiliClient.index(
      process.env.MEILISEARCH_INDEXNAME || 'galzy_games',
    )
    let total = 0
    const taskUids: number[] = []
    try {
      for (let i = 0; i < ids.length; i += MEILI_INCREMENTAL_CHUNK) {
        const docs = await buildGameMeiliDocsByDisplayIds(
          ids.slice(i, i + MEILI_INCREMENTAL_CHUNK),
        )
        if (docs.length === 0) continue
        const docIds = docs
          .map((d) => (d.id == null ? '' : String(d.id)))
          .filter(Boolean)
        const existingFilesMeta = await loadExistingFilesMetaFromMeili(
          index as any,
          docIds,
        )
        await attachGameFilesToMeiliDocs(docs, existingFilesMeta, {
          concurrency: 4,
        })
        // 传的是完整文档：updateDocuments 对已存在文档等价于整体替换，
        // 对不存在的文档直接新建，不会再产生「只有 8 个字段」的半截文档。
        const task = await index.updateDocuments(docs, { primaryKey: 'id' })
        taskUids.push(task.taskUid)
        total += docs.length
      }
      if (options?.wait && taskUids.length > 0) {
        await Promise.all(
          taskUids.map((uid) =>
            MeiliClient.tasks.waitForTask(uid, { timeout: 30_000 }),
          ),
        )
      }
      if (total > 0) console.log(`[Meili] 游戏文档增量更新: ${total} docs`)
    } catch (e) {
      console.error('[Meili] 游戏文档增量更新失败:', e)
    }
    return total
  },

  // Incremental sync: push one producer to Meilisearch by ID
  async syncProducerToMeili(pid: string) {
    const index = MeiliClient.index(
      process.env.MEILISEARCH_PRODUCER_INDEXNAME || 'galrc_Producer',
    )
    try {
      const doc = await db
        .select(producerMeiliDocBase)
        .from(producers)
        .where(eq(producers.id, pid))
        .limit(1)
      if (doc.length > 0 && doc[0]) {
        await index.updateDocuments([doc[0]])
        console.log(`[Meili] 厂商增量更新: ${pid}`)
      }
    } catch (e) {
      console.error(`[Meili] 厂商增量更新失败 ${pid}:`, e)
    }
  },

  // Incremental sync: push a batch of producer IDs to Meilisearch
  async syncProducerBatchToMeili(pids: string[]) {
    if (pids.length === 0) return
    const index = MeiliClient.index(
      process.env.MEILISEARCH_PRODUCER_INDEXNAME || 'galrc_Producer',
    )
    try {
      const docs = await db
        .select(producerMeiliDocBase)
        .from(producers)
        .where(inArray(producers.id, pids))
      if (docs.length > 0) {
        await index.updateDocuments(docs, { primaryKey: 'id' })
        console.log(`[Meili] 厂商批量增量更新: ${docs.length} docs`)
      }
    } catch (e) {
      console.error(`[Meili] 厂商批量增量更新失败:`, e)
    }
  },

  // 辅助方法：获取总页数信息
  async getMeiliSearchDataInfo() {
    const totalCountResult = await db
      .select({ count: count() })
      .from(alistb)
      .then((r) => r[0])

    const totalCount = Number(totalCountResult?.count || 0)
    const totalPages = Math.ceil(totalCount / 500)

    return { totalCount, totalPages }
  },

  async getTagDataInfo() {
    const totalCountResult = await db
      .select({ count: count() })
      .from(tags)
      .innerJoin(zhtags, eq(tags.id, zhtags.id))
      .where(eq(zhtags.exhibition, true))
      .then((r) => r[0])

    const totalCount = Number(totalCountResult?.count || 0)
    const totalPages = Math.ceil(totalCount / 500)

    return { totalCount, totalPages }
  },

  async getProducerDataInfo() {
    const totalCountResult = await db
      .select({ count: count() })
      .from(producers)
      .then((r) => r[0])

    const totalCount = Number(totalCountResult?.count || 0)
    const totalPages = Math.ceil(totalCount / 500)

    return { totalCount, totalPages }
  },
}

/**
 * kungal-only 条目的 Meilisearch 文档列（无 vn 行，数据全部来自 galrc_kungal_works）。
 *
 * R18 门控：vn 侧的 c_sexual_avg 来自 VNDB 图片投票；kungal-only 没有该数据，
 * 用 content_rating='r18' 映射为 c_sexual_avg=1，让搜索侧的 `c_sexual_avg >= 1`
 * 过滤口径对两类条目一致（见 CONTRACT.md §7）。
 */
const kungalOnlyMeiliDoc = {
  id: alistb.displayId,
  alias: kungalWorks.displayName,
  olang: kungalWorks.olang,
  devstatus: sql`NULL::smallint`,
  rating: sql`(${kungalRatingJoined})::double precision`,
  votecount: sql`(${kungalVotecountJoined})::int`,
  description: kungalWorks.intro,
  released_first: sql`COALESCE(${kungalWorks.releasedFirst}, '')`,
  dl_count: sql.raw(`${gameDownloadCountSql('galrc_alistb.display_id')}::int`),
  vw_count: sql.raw(
    `${eventViewCountSql('game_view', 'galrc_alistb.display_id')}::int`,
  ),
  // json_agg 返回 json（不是 jsonb），与 '[]'::jsonb 做 COALESCE 前必须显式转 jsonb
  titles: sql`COALESCE(
    (SELECT json_agg(DISTINCT val) FROM (
      SELECT kt.title AS val FROM galrc_kungal_work_titles kt WHERE kt.work_id = ${kungalWorks.id} AND kt.title IS NOT NULL AND kt.title <> ''
      UNION
      SELECT kt.latin AS val FROM galrc_kungal_work_titles kt WHERE kt.work_id = ${kungalWorks.id} AND kt.latin IS NOT NULL AND kt.latin <> ''
    ) all_titles)::jsonb,
    '[]'::jsonb
  )`,
  tag_names: sql`'[]'::json`,
  tags: sql`'[]'::json`,
  titles_obj: sql`COALESCE((SELECT json_agg(row_to_json(kt.*)) FROM (SELECT kt.title, kt.latin, kt.lang FROM galrc_kungal_work_titles kt WHERE kt.work_id = ${kungalWorks.id} ORDER BY kt.main DESC NULLS LAST, kt.official DESC NULLS LAST) kt)::jsonb, '[]'::jsonb)`,
  // 封面直接由「当前 join 到的这一行」构造，不能再写子查询：
  // 子查询里 FROM galrc_kungal_works 会遮蔽外层同名表引用，
  // 变成"全表任意一条有封面的行"，等于给所有 kungal-only 文档贴错封面。
  //
  // 方向不设限：kungal-only 条目没有任何 vndb 图可回退，横版封面也必须用上，
  // 否则列表/搜索里这类条目永远只有占位图（口径见 libs/image-url）。
  images: sql`CASE
      WHEN ${kungalWorks.coverUrl} IS NOT NULL
       AND ${kungalWorks.coverWidth} IS NOT NULL
       AND ${kungalWorks.coverHeight} IS NOT NULL
      THEN jsonb_build_object(
        'id', NULL,
        'url', ${kungalWorks.coverUrl},
        'width', ${kungalWorks.coverWidth},
        'height', ${kungalWorks.coverHeight},
        'thumbhash', ${kungalWorks.coverThumbhash},
        'c_sexual_avg',
          CASE WHEN ${kungalWorks.contentRating} = 'r18' THEN 1 ELSE 0 END
      )
      ELSE NULL
    END`,
  releases: sql`'[]'::json`,
  tags_obj: sql`'[]'::json`,
  has_download: sql`TRUE`,
  other: alistb.other,
  otherData: gameMeiliDocOtherDirect.otherData,
}

/** 增量文档单批上限：13 个相关子查询 × 过大的 id 列表会拖慢单次查询。 */
const MEILI_INCREMENTAL_CHUNK = 200

/**
 * 按展示身份取「kungal 数据源」文档 —— 与读侧 `games.loadKungalWork` 同口径：
 * 先按 `alistb.kungal_id` 命中 work，未命中的再按 `kungalWorks.vndb_id = alistb.vid`
 * 回退。返回行的 id 恒为 `alistb.display_id`。
 *
 * 为什么拆成两次查询而不是一个 OR join：同一行可能同时命中两个 work
 * （`kungal_id` 指向 A、`vndb_id` 又指向 B），一个 JOIN 会产出两条同 id 文档，
 * 而 Meilisearch 的批量写入不接受重复主键。两次查询 + 差集保证一个身份只出一条。
 */
export async function kungalMeiliDocsByDisplayIds(displayIds: string[]) {
  if (displayIds.length === 0) return [] as Array<Record<string, unknown>>
  const byKungalId = await db
    .select(kungalOnlyMeiliDoc)
    .from(alistb)
    .innerJoin(kungalWorks, eq(kungalWorks.id, alistb.kungalId))
    .where(inArray(alistb.displayId, displayIds))
  const hit = new Set(byKungalId.map((d) => String(d.id)))
  const rest = displayIds.filter((id) => !hit.has(id))
  if (rest.length === 0) return byKungalId as Array<Record<string, unknown>>
  const byVndbId = await db
    .select(kungalOnlyMeiliDoc)
    .from(alistb)
    .innerJoin(kungalWorks, eq(kungalWorks.vndbId, alistb.vid))
    .where(inArray(alistb.displayId, rest))
  return [...byKungalId, ...byVndbId] as Array<Record<string, unknown>>
}

/**
 * 搜索列表页用的轻量文档投影：只取列表卡片需要检索展示的 4 个字段
 * （includeFacets 时再加 tags），字段表达式与 Meili 索引文档同源，
 * 保证热榜内存排序后的当页结果与 Meili 直出文档同形状。
 */
const gameSearchHitFields = {
  olang: vn.olang,
  titles_obj: gameMeiliDocBase.titles_obj,
  images: gameMeiliDocBase.images,
  tags: gameMeiliDocBase.tags,
}

const kungalSearchHitFields = {
  olang: kungalOnlyMeiliDoc.olang,
  titles_obj: kungalOnlyMeiliDoc.titles_obj,
  images: kungalOnlyMeiliDoc.images,
  tags: kungalOnlyMeiliDoc.tags,
}

/**
 * 按展示身份取搜索列表轻量文档（仅 id/olang/titles_obj/images/tags）。
 *
 * 比 buildGameMeiliDocsByDisplayIds 少了 description / rating / 计数等
 * 十余个聚合子查询；热榜页只需为 ≤ hitsPerPage 行补字段，实测 14ms → 3ms。
 * kungal-only 仍沿用「先按 kungal_id、未命中按 vndb_id」两次查询的差集语义。
 */
export const buildGameSearchHitsByDisplayIds = async (displayIds: string[]) => {
  const ids = [...new Set(displayIds.filter((id): id is string => !!id))]
  if (ids.length === 0) return [] as Array<Record<string, unknown>>

  const vndbDocs = await db
    .select({ id: alistb.displayId, ...gameSearchHitFields })
    .from(alistb)
    .innerJoin(vn, eq(alistb.vid, vn.id))
    .where(inArray(alistb.displayId, ids))

  const hit = new Set(vndbDocs.map((d) => String(d.id)))
  const missing = ids.filter((id) => !hit.has(id))
  let kungalDocs: Array<Record<string, unknown>> = []
  if (missing.length > 0) {
    const byKungalId = await db
      .select({ id: alistb.displayId, ...kungalSearchHitFields })
      .from(alistb)
      .innerJoin(kungalWorks, eq(kungalWorks.id, alistb.kungalId))
      .where(inArray(alistb.displayId, missing))
    const hitKungal = new Set(byKungalId.map((d) => String(d.id)))
    const rest = missing.filter((id) => !hitKungal.has(id))
    const byVndbId =
      rest.length > 0
        ? await db
            .select({ id: alistb.displayId, ...kungalSearchHitFields })
            .from(alistb)
            .innerJoin(kungalWorks, eq(kungalWorks.vndbId, alistb.vid))
            .where(inArray(alistb.displayId, rest))
        : []
    kungalDocs = [...byKungalId, ...byVndbId] as Array<Record<string, unknown>>
  }
  const items = [...vndbDocs, ...kungalDocs] as Array<Record<string, unknown>>
  addImageUrlToDocs(items)
  return items
}

/**
 * 按展示身份构建「完整」游戏文档（kungal 优先，`vn` 行缺失时整条回退 kungal）。
 *
 * 驱动表固定 `alistb`：条目只要在网盘里存在就必须有文档。早先「有 vid 就
 * innerJoin(vn)」会让「alistb 行已建、vndb 侧尚未同步到 vn 行」的条目整条消失
 * （inner join 静默丢行），而差集删除又把它算作保留集，于是永远补不出来。
 * 见 CONTRACT §7：vn 为空时回退 kungalWorks（按 kungal_id 或 vndb_id）。
 */
export const buildGameMeiliDocsByDisplayIds = async (displayIds: string[]) => {
  const ids = [...new Set(displayIds.filter((id): id is string => !!id))]
  if (ids.length === 0) return [] as Array<Record<string, unknown>>

  const vndbDocs = await db
    .select({
      ...gameMeiliDocBase,
      id: alistb.displayId,
      ...gameMeiliDocOtherDirect,
    })
    .from(alistb)
    .innerJoin(vn, eq(alistb.vid, vn.id))
    // 入参既可能是展示身份（常规）也可能是 vid（vndb-sync 的入参）：
    // vndb 锚点行两者恒等（CONTRACT §2），两个都匹配，免去调用方换算。
    .where(or(inArray(alistb.displayId, ids), inArray(alistb.vid, ids)))

  const hit = new Set(vndbDocs.map((d) => String(d.id)))
  const missing = ids.filter((id) => !hit.has(id))
  const kungalDocs = await kungalMeiliDocsByDisplayIds(missing)

  const items = [...vndbDocs, ...kungalDocs] as Array<Record<string, unknown>>
  addImageUrlToDocs(items)
  return items
}

/**
 * 分页构造游戏索引文档（全量重建入口）。
 *
 * 驱动表必须是 alistb：kungal-only 条目没有 vn 行，早先的 `innerJoin(vn)` 会把
 * 这类条目整条漏掉（既不被索引，也会在差集删除里被当成过期文档）。
 * 现在按 alistb 分页后：有 vid 的先走 vn 聚合（vn 文档内部 kungal 数据优先覆盖），
 * vn 缺失（含 kungal-only）的统一回退 kungal 数据源，保证「网盘有行 ⇒ 索引有文档」。
 *
 * 导出以便单测/校验脚本直接验证文档形状（两路查询的字段必须对齐）。
 */
export const MeiliSearchData = async (pageSize: number, pageIndex: number) => {
  const offset = pageIndex * pageSize

  const page = await db
    .select({
      displayId: alistb.displayId,
      vid: alistb.vid,
    })
    .from(alistb)
    // 必须显式排序：无 ORDER BY 的 LIMIT/OFFSET 翻页不保证各页不重不漏
    .orderBy(asc(alistb.displayId))
    .limit(pageSize)
    .offset(offset)

  const displayIds = page.map((r) => r.displayId)
  const withVid = page.filter((r) => r.vid).map((r) => r.displayId)

  const vndbDocs =
    withVid.length > 0
      ? await db
          .select({
            ...gameMeiliDocBase,
            id: alistb.displayId,
            ...gameMeiliDocOtherDirect,
          })
          .from(alistb)
          .innerJoin(vn, eq(alistb.vid, vn.id))
          .where(inArray(alistb.displayId, withVid))
      : []

  const hit = new Set(vndbDocs.map((d) => String(d.id)))
  const missing = displayIds.filter((id) => !hit.has(id))
  const kungalDocs = await kungalMeiliDocsByDisplayIds(missing)

  const items = [...vndbDocs, ...kungalDocs] as Array<Record<string, unknown>>
  addImageUrlToDocs(items)

  // 可观测性：alistb 有行、但 vn 与 kungal 两边都没有数据的条目出不了文档。
  // 这类 ghost 是永久缺口（差集删除把它们算作保留集，不会误删也不会补出），
  // 重建日志里点名，避免再次出现「网盘有目录、搜索永远搜不到」却无人察觉。
  const docIds = new Set(items.map((d) => String((d as { id: unknown }).id)))
  const undocumented = displayIds.filter((id) => !docIds.has(id))
  if (undocumented.length > 0) {
    console.warn(
      `[Meili] 第 ${pageIndex} 页有 ${undocumented.length} 条 alistb 行无 vn/kungal 数据，未生成文档: ${undocumented
        .slice(0, 20)
        .join(', ')}`,
    )
  }
  return { items }
}

const tagAllGet = async (pageSize: number, pageIndex: number) => {
  const offset = pageIndex * pageSize

  const items = await db
    .select({
      id: tags.id,
      name: tags.name,
      zh_name: zhtags.name,
      alias: zhtags.alias,
    })
    .from(tags)
    .innerJoin(zhtags, eq(tags.id, zhtags.id))
    .where(eq(zhtags.exhibition, true))
    // 必须显式排序：无 ORDER BY 的 LIMIT/OFFSET 翻页不保证各页不重不漏
    // （index-only scan、并行 worker 或并发写入都会改变顺序），
    // 会让 Meilisearch 标签索引重建静默漏掉标签。与 tags/service.ts 的
    // tagAllGet 保持同一顺序。
    .orderBy(asc(tags.id))
    .limit(pageSize)
    .offset(offset)

  return { items }
}

const producerAllGet = async (pageSize: number, pageIndex: number) => {
  const offset = pageIndex * pageSize

  const items = await db
    .select(producerMeiliDocBase)
    .from(producers)
    .orderBy(asc(producers.id))
    .limit(pageSize)
    .offset(offset)

  return { items }
}

// ── 滚动重建辅助：差集删除过期文档 ──────────────────────────────
// 滚动模式不「清空重建」，而是逐页 updateDocuments/addDocuments 后，
// 只删除「DB 中已不存在」的过期文档，全程保留旧文档可被搜索（无空窗）。

const MEILI_PRUNE_CHUNK = 1000

/**
 * 等一批 addDocuments 入队任务全部结束。
 *
 * 滚动重建里 addDocuments 只是把任务入队就返回，而 Meilisearch 的索引也是
 * 「首个写入任务被处理时」才隐式创建的（全新实例上索引还不存在）。差集删除
 * 直接 getDocuments 就会撞 404 index_not_found —— 标签索引没有 settings 更新
 * 那一步顺带等队列，实测就是这么挂的。这里统一显式等写入落盘再读索引。
 */
async function waitForMeiliWriteTasks(tasks: EnqueuedTask[]): Promise<void> {
  if (tasks.length === 0) return
  await MeiliClient.tasks.waitForTasks(
    tasks.map((t) => t.taskUid),
    { timeout: 300_000 },
  )
}

/** 是否为 Meilisearch 的「索引不存在」（index_not_found）。 */
function isMeiliIndexNotFoundError(e: unknown): boolean {
  if (!(e instanceof Error)) return false
  const body = (e as { cause?: { code?: string } }).cause
  const response = (e as { response?: Response }).response
  return body?.code === 'index_not_found' || response?.status === 404
}

/** 分页遍历 Meili 索引，取全部文档主键 id。索引不存在按空索引处理。 */
async function collectMeiliIds(index: Index): Promise<string[]> {
  const ids: string[] = []
  let offset = 0
  for (;;) {
    const page = await index
      .getDocuments({
        limit: MEILI_PRUNE_CHUNK,
        offset,
        fields: ['id'],
      })
      .catch((e) => {
        // 索引压根没建过（DB 为空 → 一次 addDocuments 都没发生）：没有可清理的。
        if (isMeiliIndexNotFoundError(e)) return null
        throw e
      })
    if (page === null) return []
    if (!page.results || page.results.length === 0) break
    for (const doc of page.results) {
      if (doc.id != null) ids.push(String(doc.id))
    }
    offset += page.results.length
    if (page.results.length < MEILI_PRUNE_CHUNK) break
  }
  return ids
}

/**
 * 删除 Meili 索引中「existingIds 集合之外」的过期文档。
 * 返回删除数量；删除失败会抛错（调用方据此把 job 标记失败，保守只残留不误删）。
 */
async function pruneStaleDocs(
  index: Index,
  existingIds: Set<string>,
): Promise<number> {
  const meiliIds = await collectMeiliIds(index)
  const stale = meiliIds.filter((id) => !existingIds.has(id))
  if (stale.length === 0) return 0
  for (let i = 0; i < stale.length; i += MEILI_PRUNE_CHUNK) {
    await index.deleteDocuments(stale.slice(i, i + MEILI_PRUNE_CHUNK))
  }
  return stale.length
}
