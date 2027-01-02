import {
  alistb,
  buildCoverUrl,
  db,
  eventViewCountSql,
  gameDownloadCountSql,
  gameFavoriteFolders,
  gameFavorites,
  getWriteWeekKey,
  kungalWorks,
  kungalWorkTitles,
  listCloudreveFiles,
  MeiliClient,
  normalizeSearchQuery,
  others,
  pathToCloudreveUri,
  producers,
  releases,
  releasesProducers,
  releasesVn,
  shouldUseKungalCover,
  sql,
  storeLinksFromRefs,
  transformStoredUrl,
  vn,
  vnScreenshots,
  vnTitles,
} from '@api/libs'
import { purgeGamePages } from '@api/libs/cloudflare-cache'
import { displayIdWhere, resolveDisplayId } from '@api/libs/identity'
import {
  acquireIdempotentKey,
  generateIdempotentHash,
  getIdempotentResult,
  storeIdempotentResult,
} from '@api/libs/redis'

import {
  and,
  asc,
  count as countAll,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  like,
  min,
  or,
  type SQL,
} from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { status } from 'elysia'
import type { GameModel } from './model'

/**
 * 合成 vn 对象时的占位语言。
 *
 * 条目只有 kungal 锚点、本地又没有 work 行时，唯一可用的标题是网盘目录名；
 * 本仓库的 Cloudreve 目录名是中文（如「转生魅魔迷宫历险记」），故按 zh-Hans 标注。
 * 具体取值不参与语义判断 —— 前端按「title.lang === vn.olang」取标题，
 * 这里保证两者一致即可让标题正常渲染，而不是再次显示空标题。
 */
const DISPLAY_FALLBACK_LANG = 'zh-Hans'

/** VNDB relation 反向映射（seq↔preq；其余保持原值） */
const RELATION_INVERSE: Record<string, string> = {
  seq: 'preq',
  preq: 'seq',
}

/**
 * List 查询用的两个 kungal 锚点 join。
 *
 * 一条 alistb 行可能同时有 `kungal_id`（kungal 工作）与 `vid`（VNDB 锚点），
 * 而 kungal work 可能由其中任一命中；用一个 OR join 会把同一行撕成两行，
 * 所以两个锚点各 join 一次，再 COALESCE 出 work id（CONTRACT §7 的读侧规则）。
 */
const kungalByAnchorId = alias(kungalWorks, 'kw_by_anchor_id')
const kungalByVndbId = alias(kungalWorks, 'kw_by_vndb_id')

/** `/games/gamelist` 响应形状。 */
type GameListData = {
  items: unknown[]
  currentPage: number
  totalPages: number
  totalCount: number
}

/** `/games/gamelist` 单行结果形状（join 后显式收敛，见 List 内的条件 join）。 */
type GameListRow = {
  id: string
  olang: string | null
  /** 内部 join 键：命中任一 kungal 锚点的 work id，返回前会删掉 */
  kungalWorkId: string | null
  titles: unknown
  images: unknown
  other: number | null
  other_datas: unknown
  dl_count: number
  vw_count: number
}

/**
 * 取作品的 kungal 记录：优先按 VNDB 锚点（refs 对齐），其次按 kungal work id
 * （kungal-only 条目没有 vndb 锚点）。
 */
async function loadKungalWork(
  lookupVid: string | null,
  lookupKungalId: string | null,
) {
  const columns = {
    id: kungalWorks.id,
    vndbId: kungalWorks.vndbId,
    olang: kungalWorks.olang,
    displayName: kungalWorks.displayName,
    contentRating: kungalWorks.contentRating,
    coverUrl: kungalWorks.coverUrl,
    coverWidth: kungalWorks.coverWidth,
    coverHeight: kungalWorks.coverHeight,
    coverThumbhash: kungalWorks.coverThumbhash,
    intro: kungalWorks.intro,
    releasedFirst: kungalWorks.releasedFirst,
    refs: kungalWorks.refs,
  }
  if (lookupVid) {
    const byVid = await db
      .select(columns)
      .from(kungalWorks)
      .where(eq(kungalWorks.vndbId, lookupVid))
      .limit(1)
      .then((r) => r[0])
    if (byVid) return byVid
  }
  if (lookupKungalId) {
    return await db
      .select(columns)
      .from(kungalWorks)
      .where(eq(kungalWorks.id, lookupKungalId))
      .limit(1)
      .then((r) => r[0])
  }
  return undefined
}

/**
 * 从网盘路径里推导一个可展示的标题（kungal work 行缺失时的最后兜底）。
 *
 * 目录命名约定是 `[kungal-X]作品名` / `[vndb-vNNN]作品名`，取最后一个路径段、
 * 去掉方括号锚点前缀即可。多路径取第一条能解析出名字的。
 */
function titleFromAlistbPath(path: unknown): string | null {
  const paths = Array.isArray(path)
    ? (path as unknown[])
    : typeof path === 'string'
      ? [path]
      : []
  for (const entry of paths) {
    if (typeof entry !== 'string') continue
    const segment = entry.split('/').filter(Boolean).pop()
    if (!segment) continue
    // 去掉开头的 [vndb-…] / [kungal-…] / [other-…]，保留作品名
    const title = segment.replace(/^\[[^\]]*\]\s*/, '').trim()
    if (title) return title
  }
  return null
}

type GameTimeNumberRow = {
  label: string
  total: number
  grand_total: number
}

/**
 * 构建作品下载统计趋势 SQL。
 *
 * `time = 'week'` 时仅生成截至上一周的近 6 个完整自然周（`currentWeekStart - 6 week`
 * 至 `currentWeekStart - 1 week`），不展示尚未走完的本周下载量；`grand` 仍汇总全部
 * 周窗口（含本周），保持「总下载量」与条目卡口径一致。
 */
export function buildGameTimeNumberSql({
  id,
  time,
  now = new Date(),
}: GameModel.gameTimeNumberGet & { now?: Date }) {
  const mode = time === 'week' ? 'week' : time === 'month' ? 'month' : 'quarter'
  const currentWeekStart = getWriteWeekKey(now)
  return sql<GameTimeNumberRow>`
  WITH series AS (
    SELECT generate_series(
      CASE
        WHEN ${mode} = 'week' THEN ${currentWeekStart}::timestamp - interval '6 week'
        ELSE date_trunc('year', CURRENT_DATE::timestamp)
      END,
      CASE
        WHEN ${mode} = 'week' THEN ${currentWeekStart}::timestamp - interval '1 week'
        WHEN ${mode} = 'month' THEN date_trunc('year', CURRENT_DATE::timestamp) + interval '11 month'
        ELSE date_trunc('year', CURRENT_DATE::timestamp) + interval '9 month'
      END,
      CASE
        WHEN ${mode} = 'week' THEN interval '1 week'
        WHEN ${mode} = 'month' THEN interval '1 month'
        ELSE interval '3 month'
      END
    ) AS start
  ),
  totals AS (
    -- 时间桶：galrc_stat_windows 的 window_start 已是周一（date_trunc('week')），
    -- 按月/季出图时把周桶再聚合到对应日期截断点即可。
    SELECT
      date_trunc(${mode}, d.window_start::timestamp) AS bucket,
      SUM(d.total)::int AS total
    FROM galrc_stat_windows d
    WHERE d.kind = 'game_download'
      AND d.target_id = ${id}
      AND d.window_start >= (SELECT min(start)::date FROM series)
      AND d.window_start <  (SELECT (max(start) + CASE ${mode}
            WHEN 'week' THEN interval '1 week'
            WHEN 'month' THEN interval '1 month'
            ELSE interval '3 month'
          END)::date FROM series)
    GROUP BY bucket
  ),
  grand AS (
    -- 累计下载数 = 全部周窗口求和（写时增量聚合，不再依赖明细表 TTL/rollup）
    SELECT COALESCE(SUM(d.total), 0)::int AS total
    FROM galrc_stat_windows d
    WHERE d.kind = 'game_download' AND d.target_id = ${id}
  )
  SELECT
    CASE
      WHEN ${mode} = 'week' THEN to_char(s.start, 'IW') || '周'
      WHEN ${mode} = 'month' THEN to_char(s.start, 'MM') || '月'
      ELSE '第' || extract(quarter from s.start) || '季度'
    END AS label,
    COALESCE(t.total, 0) AS total,
    g.total AS grand_total
  FROM series s
  LEFT JOIN totals t ON t.bucket = s.start
  CROSS JOIN grand g
  ORDER BY s.start ASC;
`
}

const isMarkdownFile = (name: string) => /\.md$/i.test(name)

/** WinRAR 分卷：`xxx.part1.rar` / `xxx.part01.7z` */
const PART_VOLUME_RE = /^(.*?)\.part\d+\.(rar|zip|7z)$/i
/** 7-Zip 数字分卷：`xxx.7z.001` / `xxx.zip.001` */
const NUMERIC_VOLUME_RE = /^(.*\.(?:rar|zip|7z))\.\d+$/i

/**
 * 为目录中的条目匹配同级 `.md` 说明文件（优先级从精确到宽泛）：
 *   1. 完整名称匹配：`xxx.7z` → `xxx.7z.md`（或目录 `foo` → `foo.md`）
 *   2. 去末尾扩展名：`xxx.7z` → `xxx.md`、`xxx.7z.001` → `xxx.7z.md`
 *   3. 分卷整包名与去压缩扩展名：`xxx.part1.rar` → `xxx.rar.md` / `xxx.md`、
 *      `xxx.7z.001` → `xxx.md`
 */
export function matchReadmePath(
  name: string,
  isDir: boolean,
  mdMap: Map<string, string>,
): string | undefined {
  const exact = mdMap.get(name)
  if (exact) return exact

  if (isDir) return undefined

  const withoutExt = name.replace(/\.[^/.]+$/, '')
  if (withoutExt !== name) {
    const byStem = mdMap.get(withoutExt)
    if (byStem) return byStem
  }

  const partMatch = PART_VOLUME_RE.exec(name)
  if (partMatch) {
    return (
      mdMap.get(`${partMatch[1]}.${partMatch[2]}`) ?? mdMap.get(partMatch[1])
    )
  }

  const numericMatch = NUMERIC_VOLUME_RE.exec(name)
  if (numericMatch) {
    const archiveName = numericMatch[1]
    return (
      mdMap.get(archiveName) ??
      mdMap.get(archiveName.replace(/\.(rar|zip|7z)$/i, ''))
    )
  }

  return undefined
}

/**
 * 将单层网盘列表转换为文件树节点，并把同级 `.md` 关联到对应节点的 `redame`。
 * `.md` 文件本身不作为普通文件节点返回。
 */
export function buildDirectoryTreeNodes(
  parent: string,
  list: Array<{ name: string; size: number; is_dir: boolean }>,
  formatSize: (size: number) => string,
): GameModel.TreeNode[] {
  const mdMap = new Map<string, string>()
  for (const item of list) {
    if (!item.is_dir && isMarkdownFile(item.name)) {
      const base = item.name.replace(/\.md$/i, '')
      mdMap.set(base, `${parent}/${item.name}`)
    }
  }

  return list
    .filter((item) => !(!item.is_dir && isMarkdownFile(item.name)))
    .map((item) => {
      const node: GameModel.TreeNode = {
        id: `${parent}/${item.name}`,
        name: item.name,
        type: item.is_dir ? 'folder' : 'file',
      }

      if (!item.is_dir) {
        node.size = formatSize(item.size)
        node.format = item.name.split('.').pop()
      }

      const readme = matchReadmePath(item.name, item.is_dir, mdMap)
      if (readme) {
        node.redame = readme
      }

      return node
    })
}

/** 游戏截图 DTO（Kungal 优先，VNDB 回退）。 */
export interface GameScreenshotDTO {
  id: string
  url: string
  thumbnailUrl: string
  width: number | null
  height: number | null
  thumbnailWidth: number | null
  thumbnailHeight: number | null
  thumbhash: string | null
  sexual: number
  violence: number
  caption: string | null
  source: 'kungal' | 'vndb'
}

/** jsonb 历史双编码兼容读取（见 characters/service.ts）。 */
function unwrapJsonArray(value: unknown): unknown[] {
  let raw = value
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw)
    } catch {
      return []
    }
  }
  return Array.isArray(raw) ? raw : []
}

function kungalSexualScore(value: unknown): number {
  if (value === 'explicit') return 2
  if (value === 'suggestive') return 1
  return 0
}

function kungalViolenceScore(value: unknown): number {
  if (value === 'brutal') return 2
  if (value === 'violent') return 1
  return 0
}

export const Game = {
  async Count() {
    // 收录口径 = 「有 vn 行，或有任一 kungal work」，与 List、Meilisearch
    // 列表、详情页的 kungal 回退口径一致（CONTRACT §7）。
    // vid 指向不存在 vn、kungal 又没有对应 work 的幽灵行不计入。
    //
    // 用三个 EXISTS 半连接替代 left join + OR 过滤：alistb 仅 2 千行，
    // Planner 走 hashed SubPlan 一次扫完，实测 5ms → 1.7ms。
    const rows = (await db.execute(sql`
      SELECT count(*)::int AS cnt
      FROM ${alistb} a
      WHERE EXISTS (SELECT 1 FROM ${vn} WHERE ${vn.id} = a.vid)
         OR EXISTS (SELECT 1 FROM galrc_kungal_works k WHERE k.id = a.kungal_id)
         OR EXISTS (SELECT 1 FROM galrc_kungal_works k WHERE k.vndb_id = a.vid)
    `)) as unknown as Array<{ cnt: number }>
    return Number(rows[0]?.cnt ?? 0)
  },
  async List({
    pageIndex,
    pageSize,
    sortBy,
    order,
  }: GameModel.gameList): Promise<GameListData> {
    const offset = pageIndex * pageSize
    const dir = order === 'asc' ? 'ASC' : 'DESC'

    // 排序键走迁移 0036 的汇总表（触发器维护，写路径无感知）：
    //   - rel_agg：galrc_vn_released_first（3395 行主键查表）替代每次聚合
    //     releases_vn(24080) ⋈ releases(19332) 的 20ms；
    //   - vw_agg / dl_agg：galrc_stat_totals 替代每次对 stat_windows 两万行求和。
    // 旧写法 `ORDER BY (SELECT COUNT(*) … WHERE target_id = vn.id)` 会对每个候选行
    // 求值一次聚合（SubPlan loops=1984）；预聚合 join 后再没扫过明细表。
    const releasedAgg = sql`galrc_vn_released_first AS rel_agg`
    const viewAgg = sql`galrc_stat_totals AS vw_agg`
    const downloadAgg = sql`galrc_stat_totals AS dl_agg`

    let orderClause: SQL
    if (sortBy === 'released') {
      // 发售日 kungal 优先（与读侧一致），回退 releases；展示身份作稳定次序
      orderClause = sql`COALESCE(${kungalByAnchorId.releasedFirst}, ${kungalByVndbId.releasedFirst}, rel_agg.released_first) ${sql.raw(dir)} NULLS LAST, galrc_alistb.display_id ${sql.raw(dir)}`
    } else if (sortBy === 'downloads') {
      orderClause = sql`COALESCE(dl_agg.total, 0) ${sql.raw(dir)} NULLS LAST, galrc_alistb.display_id ${sql.raw(dir)}`
    } else if (sortBy === 'views') {
      orderClause = sql`COALESCE(vw_agg.total, 0) ${sql.raw(dir)} NULLS LAST, galrc_alistb.display_id ${sql.raw(dir)}`
    } else {
      orderClause = sql`galrc_alistb.display_id ${sql.raw(dir)}, galrc_alistb.other ${sql.raw(dir)}`
    }

    // 驱动表必须是 alistb（CONTRACT §7）：kungal-only 条目没有 vn 行，
    // vn 缺失但 kungal 有 work 的条目也要出现在列表里 —— 早先的 innerJoin(vn)
    // 会把这两类整条漏掉，与搜索/详情页口径不一致。
    //
    // 分两步取数：第一步只取「本页命中的展示身份」，只做排序 + 分页；
    // 第二步按 pageIds 组装完整行。旧写法把 titles/images/other_datas/统计
    // 子查询都放进同一层 SELECT，Planner 会为 OFFSET 丢弃掉的候选行也逐行
    // 求值目标列（pageIndex=86 实测 SubPlan loops=2072 → 整页 58ms）；
    // 拆分后重字段只对当页 ≤ pageSize 行求值，深页耗时与首页一致。
    let idQuery: any = db
      .select({ id: alistb.displayId })
      .from(alistb)
      .leftJoin(vn, eq(alistb.vid, vn.id))
      .leftJoin(kungalByAnchorId, eq(kungalByAnchorId.id, alistb.kungalId))
      // 锚点已命中时不再按 vndb_id 命中第二个 work（同一 alistb 行的两个锚点
      // 理论上可能指向不同 work，无此守卫会撕出重复行、把分页算重）
      .leftJoin(
        kungalByVndbId,
        and(eq(kungalByVndbId.vndbId, alistb.vid), isNull(kungalByAnchorId.id)),
      )
      .where(
        or(
          isNotNull(vn.id),
          isNotNull(kungalByAnchorId.id),
          isNotNull(kungalByVndbId.id),
        ),
      )

    if (sortBy === 'released') {
      idQuery = idQuery.leftJoin(
        releasedAgg,
        sql`rel_agg.vid = galrc_alistb.vid`,
      )
    } else if (sortBy === 'downloads') {
      idQuery = idQuery.leftJoin(
        downloadAgg,
        sql`dl_agg.kind = 'game_download' AND dl_agg.target_id = galrc_alistb.display_id`,
      )
    } else if (sortBy === 'views') {
      idQuery = idQuery.leftJoin(
        viewAgg,
        sql`vw_agg.kind = 'game_view' AND vw_agg.target_id = galrc_alistb.display_id`,
      )
    }

    // 分页数据与总数互不依赖，并行发出：原来顺序 await 会白吃一次完整往返
    // （跨机房时每次 200ms 级；同机部署时也能省掉一次排队）。
    const [pageRows, totalCount] = (await Promise.all([
      idQuery.orderBy(orderClause).limit(pageSize).offset(offset),
      this.Count(),
    ])) as [Array<{ id: string }>, number]
    const pageIds = pageRows.map((row) => row.id)

    // 分页行可以是 0 条（越界页）：直接返回空数组，省掉无意义的 IN () 查询。
    // 不同排序挂的聚合 join 不同，drizzle 的链式泛型会随之变化；这里只在拼 join
    // 时放宽类型，结果行形状仍由下方 GameListRow 断言约束。
    const hydrated: GameListRow[] =
      pageIds.length === 0
        ? []
        : ((await db
            .select({
              id: alistb.displayId,
              olang: vn.olang,
              titles: sql`
          COALESCE(
            (SELECT json_agg(row_to_json(t.*)) FROM vn_titles t WHERE t.id = vn.id),
            '[]'::json
          )
        `,
              images: sql`
          (SELECT row_to_json(i.*) FROM (SELECT id, height, width, COALESCE(c_sexual_avg, 0) AS c_sexual_avg, url FROM images i WHERE i.id = vn.c_image) i)
        `,
              other: alistb.other,
              other_datas: sql`
          (SELECT row_to_json(o.*) FROM (
            SELECT
              o2.*,
              galrc_alistb.other,
              COALESCE(
                (SELECT json_agg(row_to_json(om_sub.*)) FROM (
                  SELECT
                    om.*,
                    (SELECT row_to_json(m.*) FROM galrc_media m WHERE m.hash = om.media_hash) AS media
                  FROM galrc_other_media om
                  WHERE om.other_id = o2.id
                ) om_sub),
                '[]'::json
              ) AS other_media
            FROM galrc_other o2
            WHERE o2.id = galrc_alistb.other
          ) o)
        `,
              // 统计键一律用展示身份（CONTRACT §1）：kungal-only 条目没有 vn.id
              dl_count: sql.raw(
                `${gameDownloadCountSql('galrc_alistb.display_id')}::int`,
              ),
              vw_count: sql.raw(
                `${eventViewCountSql('game_view', 'galrc_alistb.display_id')}::int`,
              ),
              // 命中任一 kungal 锚点的 work id（内部用，返回前删除）
              kungalWorkId: sql<
                string | null
              >`COALESCE(${kungalByAnchorId.id}, ${kungalByVndbId.id})`,
            })
            .from(alistb)
            .leftJoin(vn, eq(alistb.vid, vn.id))
            .leftJoin(
              kungalByAnchorId,
              eq(kungalByAnchorId.id, alistb.kungalId),
            )
            .leftJoin(
              kungalByVndbId,
              and(
                eq(kungalByVndbId.vndbId, alistb.vid),
                isNull(kungalByAnchorId.id),
              ),
            )
            .where(
              inArray(alistb.displayId, pageIds),
            )) as unknown as GameListRow[])

    // 第一步决定顺序，IN 查询不保证返回顺序：按 pageIds 回填，确保分页稳定。
    const hydratedById = new Map(hydrated.map((row) => [row.id, row]))
    const items = pageIds
      .map((id) => hydratedById.get(id))
      .filter((row): row is GameListRow => !!row)

    // Kungal 数据源优先：批量载入本页命中的 work（含 vn 缺失 / kungal-only 条目），
    // 标题、封面、语言缺什么补什么 —— 与详情页的合并口径一致。
    const pageWorkIds = items
      .map((item) => item.kungalWorkId)
      .filter((id): id is string => !!id)
    const kungalRows = pageWorkIds.length
      ? await db
          .select({
            id: kungalWorks.id,
            olang: kungalWorks.olang,
            contentRating: kungalWorks.contentRating,
            coverUrl: kungalWorks.coverUrl,
            coverWidth: kungalWorks.coverWidth,
            coverHeight: kungalWorks.coverHeight,
            coverThumbhash: kungalWorks.coverThumbhash,
          })
          .from(kungalWorks)
          .where(inArray(kungalWorks.id, pageWorkIds))
      : []
    const kungalMap = new Map(kungalRows.map((r) => [r.id, r]))
    let kungalTitlesMap = new Map<string, Array<Record<string, unknown>>>()
    if (kungalRows.length > 0) {
      const kt = await db
        .select({
          workId: kungalWorkTitles.workId,
          lang: kungalWorkTitles.lang,
          official: kungalWorkTitles.official,
          title: kungalWorkTitles.title,
          latin: kungalWorkTitles.latin,
          main: kungalWorkTitles.main,
        })
        .from(kungalWorkTitles)
        .where(
          inArray(
            kungalWorkTitles.workId,
            kungalRows.map((r) => r.id),
          ),
        )
      kungalTitlesMap = new Map()
      for (const row of kt) {
        const list = kungalTitlesMap.get(row.workId) ?? []
        list.push({
          id: row.workId,
          lang: row.lang,
          official: row.official,
          title: row.title,
          latin: row.latin,
          main: row.main,
        })
        kungalTitlesMap.set(row.workId, list)
      }
    }

    for (const item of items) {
      const kungalWork = item.kungalWorkId
        ? kungalMap.get(item.kungalWorkId)
        : undefined
      const img = item.images as Record<string, unknown> | null
      if (kungalWork) {
        if (!item.olang) item.olang = kungalWork.olang
        if (kungalTitlesMap.has(kungalWork.id)) {
          // 标题按语言合并：kungal 优先，缺的语言用 vndb 补（保证 olang 标题恒在）
          const kt = kungalTitlesMap.get(kungalWork.id)!
          const vt = Array.isArray(item.titles) ? (item.titles as any[]) : []
          const kLangs = new Set(
            kt.map((t) => t.lang).filter((l): l is string => !!l),
          )
          ;(item as any).titles = [
            ...kt,
            ...vt.filter((t) => !kLangs.has(t.lang as string)),
          ]
        }
      }
      if (
        kungalWork &&
        shouldUseKungalCover(
          {
            url: kungalWork.coverUrl,
            width: kungalWork.coverWidth,
            height: kungalWork.coverHeight,
          },
          Boolean(img?.id || img?.url),
        )
      ) {
        ;(item as any).images = {
          ...(img ?? {
            // vn 缺失时没有图片投票数据，用 kungal 的分级映射（与 Meili 文档同口径）
            c_sexual_avg: kungalWork.contentRating === 'r18' ? 1 : 0,
          }),
          id: null,
          url: kungalWork.coverUrl,
          imageUrl: kungalWork.coverUrl,
          width: kungalWork.coverWidth,
          height: kungalWork.coverHeight,
          thumbhash: kungalWork.coverThumbhash,
        }
      } else if (img) {
        img.imageUrl = img.id
          ? buildCoverUrl(
              img.id as string,
              img.width as number,
              img.height as number,
            )
          : null
        if (img.url) {
          img.url = transformStoredUrl(img.url as string)
        }
      }
    }
    // 内部 join 键不对外暴露（响应形状保持 id/olang/titles/images/other/other_datas/dl_count/vw_count）
    for (const item of items) {
      delete (item as unknown as Record<string, unknown>).kungalWorkId
    }

    const totalPages = Math.ceil(totalCount / pageSize)
    const datas: GameListData = {
      items,
      currentPage: pageIndex,
      totalPages,
      totalCount,
    }
    return datas
  },
  async InfoGet({ id }: GameModel.infoId) {
    // 请求 id 可能是旧链接（kgX 已升级成 vNNN）或大小写异构：
    // 先归一到「展示身份」，响应里带 canonicalId 让前端 302 到最终路由。
    const canonicalId = await resolveDisplayId(id)
    if (!canonicalId) {
      throw status(404, `未找到 id=${id} 对应的游戏信息`)
    }

    const queryDb = async () => {
      // 锚点行：拿到 vid（VNDB）与 kungalId（kungal work），供下面并行查询
      const anchorRow = await db
        .select({
          id: alistb.id,
          vid: alistb.vid,
          kungalId: alistb.kungalId,
          anchorKind: alistb.anchorKind,
          displayId: alistb.displayId,
          path: alistb.path,
        })
        .from(alistb)
        .where(displayIdWhere(canonicalId))
        .limit(1)
        .then((r) => r[0])
      const lookupVid = anchorRow?.vid ?? null
      const lookupKungalId = anchorRow?.kungalId ?? null

      // Run main data fetch and producer query in parallel
      const officialExpr = sql<boolean>`BOOL_OR(${releases.official})`
      const firstReleaseExpr = min(releases.released)

      const producersPromise = lookupVid
        ? db
            .select({
              id: producers.id,
              name: producers.name,
              latin: producers.latin,
              alias: producers.alias,
              type: producers.type,
              count: countAll(),
              is_dev: sql<boolean>`BOOL_OR(${releasesProducers.developer})`,
              is_pub: sql<boolean>`BOOL_OR(${releasesProducers.publisher})`,
              official: officialExpr,
              first_release: firstReleaseExpr,
            })
            .from(releasesVn)
            .innerJoin(
              releasesProducers,
              eq(releasesProducers.id, releasesVn.id),
            )
            .innerJoin(releases, eq(releases.id, releasesVn.id))
            .innerJoin(producers, eq(producers.id, releasesProducers.pid))
            .where(eq(releasesVn.vid, lookupVid))
            .groupBy(
              producers.id,
              producers.name,
              producers.latin,
              producers.alias,
              producers.type,
            )
            .orderBy(
              desc(officialExpr),
              sql`${asc(firstReleaseExpr)} NULLS LAST`,
            )
        : Promise.resolve(
            [] as {
              id: string
              name: string | null
              latin: string | null
              alias: string | null
              type: string | null
              count: number
              is_dev: boolean
              is_pub: boolean
              official: boolean
              first_release: string | null
            }[],
          )

      const [data, producersData] = await Promise.all([
        db.query.alistb.findFirst({
          columns: {
            id: true,
            vid: true,
            other: true,
            path: true,
            anchorKind: true,
            kungalId: true,
            displayId: true,
          },
          with: {
            vn: {
              with: {
                titles: true,
                image: true,
                releasesVn: {
                  with: {
                    release: true,
                  },
                },
              },
            },
            otherData: {
              with: {
                media: {
                  with: {
                    media: true,
                  },
                },
              },
            },
          },
          where: displayIdWhere(canonicalId),
        }),
        producersPromise,
      ])

      if (!data) {
        throw status(404, `未找到 id=${id} 对应的游戏信息`)
      }

      // released_first: 从 releasesVn 中计算最早的 release 日期
      const releasesDates = data.vn?.releasesVn
        ?.map((rv) => rv.release?.released)
        ?.filter((r): r is string => r !== null && r !== undefined)
      let released_first =
        releasesDates && releasesDates.length > 0
          ? releasesDates.sort((a, b) => a.localeCompare(b))[0]
          : null

      if (data.vn?.image) {
        // Drizzle 的 image 关系类型与 legacy 列名合并成 string & Image,
        // 无法表达新增的 imageUrl 字段,此处做显式断言
        const img = data.vn.image as unknown as {
          id: string
          [key: string]: unknown
        }
        img.imageUrl = data.vn.image.id
          ? buildCoverUrl(
              data.vn.image.id,
              data.vn.image.width,
              data.vn.image.height,
            )
          : null
        if (data.vn.image.url) {
          data.vn.image.url = transformStoredUrl(data.vn.image.url)
        }
      }

      // ── Kungal 数据源优先合并（第二数据源）：有 kungal 记录 → 覆盖标题/封面/简介/首发日，
      //    缺字段回退 vndb。前端零改动（仍消费 vn.titles / vn.image / vn.description / released_first）。
      //    两条来源都要查：vndb 锚点（正常作品）、kungal 锚点（kungal-only 条目，无 vn 行）。
      const kungalWork = await loadKungalWork(lookupVid, lookupKungalId)
      const kungalOnly = !data.vn
      if (kungalWork) {
        const ktitles = await db
          .select({
            lang: kungalWorkTitles.lang,
            official: kungalWorkTitles.official,
            title: kungalWorkTitles.title,
            latin: kungalWorkTitles.latin,
            main: kungalWorkTitles.main,
          })
          .from(kungalWorkTitles)
          .where(eq(kungalWorkTitles.workId, kungalWork.id))

        if (kungalOnly) {
          // kungal-only：没有 vn 行，按 kungal 数据合成一个 vn 形状的对象，
          // 让详情页/SEO/卡片无需分支即可渲染（见 CONTRACT.md §5）。
          // kungal-only 条目没有 vn 图可回退，横版封面直接用 —— 竖版门控在这里
          // 只会让页面永远空着（见 libs/image-url shouldUseKungalCover）。
          const synthesizedImage = shouldUseKungalCover(
            {
              url: kungalWork.coverUrl,
              width: kungalWork.coverWidth,
              height: kungalWork.coverHeight,
            },
            false,
          )
            ? {
                id: null,
                url: kungalWork.coverUrl,
                imageUrl: kungalWork.coverUrl,
                width: kungalWork.coverWidth,
                height: kungalWork.coverHeight,
                thumbhash: kungalWork.coverThumbhash,
                cSexualAvg: kungalWork.contentRating === 'r18' ? 1 : 0,
              }
            : null
          ;(data as any).vn = {
            id: null,
            olang: kungalWork.olang,
            alias: kungalWork.displayName,
            description: kungalWork.intro,
            cImage: null,
            imageUrl: null,
            cVotecount: null,
            cRating: null,
            cAverage: null,
            length: null,
            devstatus: null,
            syncedAt: null,
            titles: ktitles.map((t) => ({
              id: kungalWork.id,
              lang: t.lang,
              official: t.official,
              title: t.title,
              latin: t.latin,
              main: t.main,
            })),
            image: synthesizedImage,
            releasesVn: [],
          }
          released_first = kungalWork.releasedFirst ?? released_first
        } else if (data.vn) {
          // 标题按语言合并：kungal 优先，kungal 缺的语言用 vndb 补
          // （kungal localized 常缺 olang 标题，整体替换会让前端按 lang 查找扑空显示 null）
          const vndbTitles = ((data.vn as any).titles ?? []) as Array<{
            lang: string | null
            [key: string]: unknown
          }>
          const kungalLangs = new Set(
            ktitles.map((t) => t.lang).filter((l): l is string => !!l),
          )
          const mergedTitles = [
            ...ktitles.map((t) => ({
              id: kungalWork.id,
              lang: t.lang,
              official: t.official,
              title: t.title,
              latin: t.latin,
              main: t.main,
            })),
            ...vndbTitles
              .filter((t) => !kungalLangs.has(t.lang as string))
              .map((t) => ({ ...t })),
          ]
          if (mergedTitles.length > 0) {
            ;(data.vn as any).titles = mergedTitles
          }
          // 封面：竖版 kungal 封面优先（横版多为目录数据错误，如把同人图/截图
          // 当封面）→ 有 vndb 图就回退 vndb；vndb 也没有图时横版封面顶上，
          // 否则页面永远只有占位图。
          if (
            shouldUseKungalCover(
              {
                url: kungalWork.coverUrl,
                width: kungalWork.coverWidth,
                height: kungalWork.coverHeight,
              },
              Boolean(data.vn?.image),
            )
          ) {
            const img = data.vn.image as unknown as Record<
              string,
              unknown
            > | null
            ;(data.vn as any).image = {
              ...(img ?? { cSexualAvg: 0 }),
              id: null,
              url: kungalWork.coverUrl,
              imageUrl: kungalWork.coverUrl, // kungal CDN 绝对地址，不经过 buildCoverUrl/transformStoredUrl
              width: kungalWork.coverWidth,
              height: kungalWork.coverHeight,
              thumbhash: kungalWork.coverThumbhash,
            }
          }
          if (kungalWork.intro) {
            ;(data.vn as any).description = kungalWork.intro
          }
          if (kungalWork.releasedFirst) {
            released_first = kungalWork.releasedFirst
          }
        }
      } else if (kungalOnly) {
        // 兜底：条目只有 kungal 锚点（网盘里是 [kungal-X] 目录），但本地
        // galrc_kungal_works 还没有对应行 —— 典型场景是新目录刚被扫描进
        // alistb、kungal 同步尚未补建 work 行，或该 work 在 kungal 侧已下线。
        //
        // 此时不合成 vn 会违反 CONTRACT §5（kungalOnly=true 必须给出 vn 形状），
        // 前端会渲染出字面 "null" 的标题与空壳封面。
        //
        // 数据只能从 alistb 自身取：展示标题用网盘目录名（去掉 [kungal-X] 前缀），
        // 其余字段留空，等下一次 kungal 同步补齐。
        const fallbackTitle = titleFromAlistbPath(anchorRow?.path)
        ;(data as any).vn = {
          id: null,
          olang: fallbackTitle ? DISPLAY_FALLBACK_LANG : null,
          alias: null,
          description: null,
          cImage: null,
          imageUrl: null,
          cVotecount: null,
          cRating: null,
          cAverage: null,
          length: null,
          devstatus: null,
          syncedAt: null,
          titles: fallbackTitle
            ? [
                {
                  id: lookupKungalId,
                  lang: DISPLAY_FALLBACK_LANG,
                  official: null,
                  title: fallbackTitle,
                  latin: null,
                  main: true,
                },
              ]
            : [],
          image: null,
          releasesVn: [],
        }
      }

      return {
        ...data,
        released_first,
        producers: producersData,
        // 展示身份契约（CONTRACT.md §5）：前端据此把 /kgX 302 到 /vNNN
        canonicalId,
        displayId: data.displayId ?? canonicalId,
        anchorKind: data.anchorKind ?? (lookupVid ? 'vndb' : 'kungal'),
        kungalOnly,
        // 正版购买 / 官方页面入口：来自 kungal works 的 refs（原始 refs 不外泄，
        // 只暴露映射后的链接；空数组表示前端隐藏入口）
        storeLinks: storeLinksFromRefs(kungalWork?.refs ?? null),
      }
    }

    return await queryDb()
  },
  async OpenListFiles({
    id,
  }: GameModel.OpenListFiles): Promise<GameModel.TreeNode[]> {
    // 统一按展示身份取资源行：/kgX 与 /vNNN 都能命中同一条目
    const canonicalId = (await resolveDisplayId(id)) ?? id
    const viddata = (await db
      .select({
        id: alistb.id,
        vid: alistb.vid,
        other: alistb.other,
        path: alistb.path,
      })
      .from(alistb)
      .where(displayIdWhere(canonicalId))
      .limit(1)
      .then((r: any) => r[0])) as
      | { id: string; vid: string | null; other: number | null; path: any }
      | undefined

    type RawItem = {
      name: string
      size: number
      is_dir: boolean
      type: number
    }

    const fetchList = async (parent: string): Promise<RawItem[]> => {
      try {
        const files = await listCloudreveFiles(pathToCloudreveUri(parent))
        return files.map((file) => ({
          name: file.name,
          size: file.size,
          is_dir: file.type === 1,
          type: file.type,
        }))
      } catch {
        return []
      }
    }

    // 简单 size 格式化
    const formatSize = (size: number) => {
      if (!size) return '0B'
      const units = ['B', 'KB', 'MB', 'GB']
      let i = 0
      while (size >= 1024 && i < units.length - 1) {
        size /= 1024
        i++
      }
      return `${size.toFixed(1)}${units[i]}`
    }

    const buildTree = async (parent: string): Promise<GameModel.TreeNode[]> => {
      const list = await fetchList(parent)

      // 先构建 node（不递归）
      const nodes = buildDirectoryTreeNodes(parent, list, formatSize)

      // 👉 并行处理子目录
      await Promise.all(
        nodes.map(async (node) => {
          if (node.type === 'folder') {
            node.children = await buildTree(node.id)
          }
        }),
      )

      return nodes
    }

    const buildAllTrees = async (
      paths: string[],
    ): Promise<GameModel.TreeNode[]> => {
      return Promise.all(
        paths.map(async (p) => {
          const tree = await buildTree(p)

          return {
            id: p,
            name: p.split('/').pop() ?? '',
            type: 'folder' as const,
            children: tree,
          }
        }),
      )
    }
    if (!viddata?.path) throw status(404, `未找到相关文件`)

    return await buildAllTrees(viddata.path)
  },

  /**
   * 管理员刷新文件列表。
   *
   * 文件树已不再缓存：OpenListFiles 每次请求都实时查 alistb + Cloudreve/OpenList，
   * 网盘目录增删后下一次请求就能看到。这里直接复用同一套构建逻辑把最新树返回，
   * 前端无需再发一次 GET。
   */
  async RefreshOpenListFiles({ id }: GameModel.openListFilesRefresh) {
    return await Game.OpenListFiles({ id })
  },
  async DataFilteringStats() {
    const [result] = await db
      .select({
        onlyOther: sql<number>`count(*) filter (where ${alistb.other} is not null and ${alistb.vid} is null)`,
        bothExist: sql<number>`count(*) filter (where ${alistb.vid} is not null and ${alistb.other} is not null)`,
        onlyVid: sql<number>`count(*) filter (where ${alistb.vid} is not null and ${alistb.other} is null)`,
        all: countAll(),
      })
      .from(alistb)
    return {
      onlyOther: Number(result.onlyOther) ?? 0,
      bothExist: Number(result.bothExist) ?? 0,
      onlyVid: Number(result.onlyVid) ?? 0,
      all: Number(result.all) ?? 0,
    }
  },
  async DataFiltering({
    vid,
    otherId,
    query,
    limit,
    page,
  }: GameModel.dataFiltering) {
    function extractNumber(vi: any) {
      const digits = vi.match(/\d+/g)
      if (!digits) {
        return null
      }
      return Number(digits.join(''))
    }

    const offset = (page - 1) * limit

    // [ ] [延后] 数据管理界面标题和别名搜索

    let whereConditions: any[] = []
    if (otherId != null && (vid == null || vid === undefined)) {
      whereConditions = [isNotNull(alistb.other), isNull(alistb.vid)]
    } else if (vid != null && otherId != null) {
      whereConditions = [isNotNull(alistb.vid), isNotNull(alistb.other)]
    } else if (vid != null && (otherId == null || otherId === undefined)) {
      whereConditions = [isNotNull(alistb.vid), isNull(alistb.other)]
    }

    const countFilter =
      whereConditions.length > 0 ? and(...whereConditions) : undefined
    const totalResult = await db
      .select({ count: countAll() })
      .from(alistb)
      .where(countFilter)
      .then((r) => r[0])

    const total = totalResult?.count ?? 0

    const numQuery = extractNumber(query)

    const dataWhereConditions = [...whereConditions]
    if (numQuery !== null && numQuery !== undefined) {
      dataWhereConditions.push(
        or(like(alistb.vid, query), eq(alistb.other, numQuery)),
      )
    }

    const dataFilter =
      dataWhereConditions.length > 0 ? and(...dataWhereConditions) : undefined
    const data = await db.query.alistb.findMany({
      columns: { id: true, vid: true, other: true },
      with: { vn: true, otherData: true },
      where: dataFilter,
      limit,
      offset,
    })
    // Transform image URLs: replace VNDB host with configured CDN
    for (const row of data) {
      const img = (row as { vn?: { image?: Record<string, unknown> | null } })
        .vn?.image
      if (img?.id && !('imageUrl' in img)) {
        img.imageUrl = buildCoverUrl(
          img.id as string,
          img.width as number,
          img.height as number,
        )
      }
    }
    return {
      data,
      pagination: {
        total,
        limit,
        page,
        totalPages: Math.ceil(total / limit),
      },
    }
  },
  async VidassociationGet({ id }: GameModel.infoId) {
    if (id.startsWith('v')) {
      const fetchData = (tx: { query: typeof db.query } = db) =>
        tx.query.alistb.findFirst({
          columns: { id: true, vid: true, other: true, path: true },
          with: {
            otherData: {
              with: { media: { with: { media: true } } },
            },
          },
          where: eq(alistb.vid, id),
        })

      const datas = await db.transaction(async (trx) => {
        let data = await fetchData(trx)
        if (data?.otherData === null) {
          const newOtherId = await trx
            .insert(others)
            .values({ status: 'draft' })
            .returning({ id: others.id })
            .then((r) => r[0])
          await trx
            .update(alistb)
            .set({ other: newOtherId.id })
            .where(eq(alistb.vid, id))
          data = await fetchData(trx)
        }
        if (!data?.otherData) {
          throw status(404, `未找到 id=${id} 对应的关联数据`)
        }
        return data.otherData
      })
      return datas
    }
    if (id.match(/^\d+$/)) {
      const fetchData = (tx: { query: typeof db.query } = db) =>
        tx.query.others.findFirst({
          with: { media: { with: { media: true } } },
          where: eq(others.id, Number(id)),
        })

      const data = await db.transaction(async (trx) => {
        let result = await fetchData(trx)
        if (result === undefined) {
          const newOtherId = await trx
            .insert(others)
            .values({ status: 'draft' })
            .returning({ id: others.id })
            .then((r) => r[0])
          await trx
            .update(alistb)
            .set({ other: newOtherId.id })
            .where(eq(alistb.other, Number(id)))
          result = await fetchData(trx)
        }
        if (!result) {
          throw status(404, `未找到 id=${id} 对应的条目`)
        }
        return result
      })
      return data
    }
    throw status(400, '无效的 id')
  },
  async vidassociationUpdate({ id, data }: GameModel.vidassociationUpdate) {
    const hash = generateIdempotentHash({ id, data })
    const cached = await getIdempotentResult(
      `galzy:idempotent:vidassociationUpdate:${hash}`,
    )
    if (cached) {
      return cached
    }
    const ok = await acquireIdempotentKey(
      `galzy:idempotent:vidassociationUpdate:${hash}`,
      60,
    )
    if (!ok) {
      throw status(409, '重复请求')
    }
    const { title, description, alias } = data
    const titleObject = Array.isArray(title) ? JSON.stringify(title) : title
    await db
      .update(others)
      .set({
        title: titleObject,
        description: description,
        alias: alias,
      })
      .where(eq(others.id, Number(id)))
    await purgeGamePages(String(id))
    const datas = {
      message: '更新 galrc_other 成功',
      status: 'success',
    }
    await storeIdempotentResult(
      `galzy:idempotent:vidassociationUpdate:${hash}`,
      datas,
      60,
    )
    return datas
  },
  async vidassociationCreate() {
    const cached = await getIdempotentResult(
      `galzy:idempotent:vidassociationCreate:action`,
    )
    if (cached) {
      return cached as OtherId
    }
    const ok = await acquireIdempotentKey(
      `galzy:idempotent:vidassociationCreate:action`,
      2,
    )
    if (!ok) {
      throw status(409, '重复请求')
    }
    const otherId = await db.transaction(async (tx) => {
      const newOther = await tx
        .insert(others)
        .values({ status: 'draft' })
        .returning({ id: others.id })
        .then((r) => r[0])

      await tx.insert(alistb).values({
        id: String(newOther.id),
        other: newOther.id,
        anchorKind: 'other',
        displayId: String(newOther.id),
      })

      return newOther
    })

    await storeIdempotentResult(
      `galzy:idempotent:vidassociationCreate:action`,
      otherId,
      60,
    )
    type OtherId = typeof otherId
    return otherId
  },
  async gameTimeNumberGet({ id, time }: GameModel.gameTimeNumberGet) {
    const res = await db.execute(buildGameTimeNumberSql({ id, time }))
    const rows = res as unknown as GameTimeNumberRow[]
    const total = rows.length > 0 ? rows[0].grand_total : 0
    return {
      total,
      res: rows.map(({ label, total: t }) => ({ label, total: t })),
    }
  },
  async quickSearch({ q, limit = 20 }: { q: string; limit?: number }) {
    const safeQ = normalizeSearchQuery(q)

    // Exact VID match via DB fallback (e.g. v123, d456)
    const vidMatch = safeQ.match(/^([vd]\d+)$/i)
    if (vidMatch) {
      const vid = vidMatch[1].toLowerCase()
      const rows = await db
        .select({
          id: vn.id,
          alias: vn.alias,
          olang: vn.olang,
          titles_obj: sql`COALESCE((SELECT json_agg(row_to_json(t.*)) FROM (SELECT title, latin, lang FROM ${vnTitles} t WHERE t.id = ${sql.identifier('vn')}.${sql.identifier('id')}) t), '[]'::json)`,
          images: sql`(SELECT row_to_json(i.*) FROM (SELECT id, height, width, COALESCE(c_sexual_avg, 0) AS c_sexual_avg FROM ${sql.identifier('images')} i WHERE i.id = ${sql.identifier('vn')}.${sql.identifier('c_image')}) i)`,
        })
        .from(vn)
        .where(eq(vn.id, vid))
        .limit(1)
      if (rows.length > 0) {
        // Kungal 数据源优先：命中 vid 的 kungal 记录覆盖标题与封面
        const kungalWork = /^v\d+$/i.test(vid)
          ? await db
              .select({
                id: kungalWorks.id,
                vndbId: kungalWorks.vndbId,
                coverUrl: kungalWorks.coverUrl,
                coverWidth: kungalWorks.coverWidth,
                coverHeight: kungalWorks.coverHeight,
                coverThumbhash: kungalWorks.coverThumbhash,
              })
              .from(kungalWorks)
              .where(eq(kungalWorks.vndbId, vid))
              .limit(1)
              .then((r) => r[0])
          : undefined
        const ktitles = kungalWork
          ? await db
              .select({
                lang: kungalWorkTitles.lang,
                official: kungalWorkTitles.official,
                title: kungalWorkTitles.title,
                latin: kungalWorkTitles.latin,
                main: kungalWorkTitles.main,
              })
              .from(kungalWorkTitles)
              .where(eq(kungalWorkTitles.workId, kungalWork.id))
          : []
        for (const row of rows) {
          const img = row.images as Record<string, unknown> | null
          if (kungalWork && ktitles.length > 0) {
            // 标题按语言合并：kungal 优先，缺的语言用 vndb 补
            const kt = ktitles.map((t) => ({
              id: kungalWork.id,
              lang: t.lang,
              official: t.official,
              title: t.title,
              latin: t.latin,
              main: t.main,
            }))
            const vt = Array.isArray((row as any).titles_obj)
              ? ((row as any).titles_obj as any[])
              : []
            const kLangs = new Set(
              kt.map((t) => t.lang).filter((l): l is string => !!l),
            )
            ;(row as any).titles_obj = [
              ...kt,
              ...vt.filter((t) => !kLangs.has(t.lang as string)),
            ]
          }
          if (
            kungalWork &&
            shouldUseKungalCover(
              {
                url: kungalWork.coverUrl,
                width: kungalWork.coverWidth,
                height: kungalWork.coverHeight,
              },
              Boolean(img?.id || img?.url),
            )
          ) {
            // id 置空：外层 buildCoverUrl 兜底（img?.id）不会覆盖 kungal 封面
            ;(row as any).images = {
              ...(img ?? { c_sexual_avg: 0 }),
              id: null,
              url: kungalWork.coverUrl,
              imageUrl: kungalWork.coverUrl,
              width: kungalWork.coverWidth,
              height: kungalWork.coverHeight,
              thumbhash: kungalWork.coverThumbhash,
            }
          } else if (img?.id) {
            img.imageUrl = buildCoverUrl(
              img.id as string,
              img.width as number,
              img.height as number,
            )
          }
        }
        return rows
      }
      // Fall through to Meilisearch for fuzzy partial matches
    }

    const index = MeiliClient.index(
      process.env.MEILISEARCH_INDEXNAME || 'galzy_games',
    )
    const result = await index.search(safeQ || '', {
      limit,
      attributesToRetrieve: ['id', 'alias', 'titles_obj', 'olang', 'images'],
    })
    return result.hits.map((hit) => {
      const img = hit.images as Record<string, unknown> | null
      if (img?.id && !img.imageUrl) {
        img.imageUrl = buildCoverUrl(
          img.id as string,
          img.width as number,
          img.height as number,
        )
      } else if (img && !img.imageUrl && img.url) {
        // kungal 封面：meili 小写化 imageurl → 回填 camelCase
        img.imageUrl = img.url as string
      }
      return {
        id: hit.id,
        alias: hit.alias,
        titles_obj: hit.titles_obj,
        olang: hit.olang,
        images: hit.images,
      }
    })
  },

  /** 游戏截图（Kungal 优先，VNDB 回退；无锚点/无截图时返回空数组） */
  async Screenshots({ id }: GameModel.infoId): Promise<{
    gameId: string
    screenshots: GameScreenshotDTO[]
  }> {
    const canonicalId = await resolveDisplayId(id)
    if (!canonicalId) return { gameId: id, screenshots: [] }

    const anchor = await db
      .select({ vid: alistb.vid, kungalId: alistb.kungalId })
      .from(alistb)
      .where(displayIdWhere(canonicalId))
      .limit(1)
      .then((r) => r[0])
    const lookupVid = anchor?.vid ?? null
    const lookupKungalId = anchor?.kungalId ?? null

    // 1) Kungal 优先（已聚合多源截图，避免与 VNDB 重复）
    let kungalRaw: unknown = null
    if (lookupVid) {
      kungalRaw = await db
        .select({ screenshots: kungalWorks.screenshots })
        .from(kungalWorks)
        .where(eq(kungalWorks.vndbId, lookupVid))
        .limit(1)
        .then((r) => r[0]?.screenshots ?? null)
    }
    if (kungalRaw === null && lookupKungalId) {
      kungalRaw = await db
        .select({ screenshots: kungalWorks.screenshots })
        .from(kungalWorks)
        .where(eq(kungalWorks.id, lookupKungalId))
        .limit(1)
        .then((r) => r[0]?.screenshots ?? null)
    }

    const kungalItems = unwrapJsonArray(kungalRaw)
    const kungalScreenshots: GameScreenshotDTO[] = []
    for (let i = 0; i < kungalItems.length; i++) {
      const entry = kungalItems[i]
      if (!entry || typeof entry !== 'object') continue
      const item = entry as Record<string, unknown>
      const url = typeof item.url === 'string' ? item.url.trim() : ''
      if (!url) continue
      const hash =
        typeof item.hash === 'string' && item.hash.trim()
          ? item.hash.trim()
          : `kg-${i}`
      const width =
        typeof item.width === 'number' && Number.isFinite(item.width)
          ? Math.trunc(item.width)
          : null
      const height =
        typeof item.height === 'number' && Number.isFinite(item.height)
          ? Math.trunc(item.height)
          : null
      const thumbhash =
        typeof item.thumbhash === 'string' && item.thumbhash.trim()
          ? item.thumbhash.trim()
          : null
      const caption =
        typeof item.caption === 'string' && item.caption.trim()
          ? item.caption.trim()
          : null
      kungalScreenshots.push({
        id: hash,
        url,
        thumbnailUrl: url,
        width,
        height,
        thumbnailWidth: width,
        thumbnailHeight: height,
        thumbhash,
        sexual: kungalSexualScore(item.sexual),
        violence: kungalViolenceScore(item.violence),
        caption,
        source: 'kungal',
      })
    }
    if (kungalScreenshots.length > 0) {
      return { gameId: canonicalId, screenshots: kungalScreenshots }
    }

    // 2) VNDB 回退
    if (!lookupVid) return { gameId: canonicalId, screenshots: [] }
    const rows = await db
      .select()
      .from(vnScreenshots)
      .where(eq(vnScreenshots.vid, lookupVid))
      .orderBy(asc(vnScreenshots.sortOrder))
    const screenshots: GameScreenshotDTO[] = rows.map((row) => {
      const url = transformStoredUrl(row.url) ?? row.url
      const thumbnailUrl = transformStoredUrl(row.thumbnail ?? row.url) ?? url
      return {
        id: row.id,
        url,
        thumbnailUrl,
        width: row.width ?? null,
        height: row.height ?? null,
        thumbnailWidth: row.thumbnailWidth ?? null,
        thumbnailHeight: row.thumbnailHeight ?? null,
        thumbhash: null,
        sexual: row.sexual ?? 0,
        violence: row.violence ?? 0,
        caption: null,
        source: 'vndb',
      }
    })
    return { gameId: canonicalId, screenshots }
  },

  /** 游戏关系（VNDB relations：前作/续作/衍生等），正反向合并去重 */
  async Relations({ id }: GameModel.infoId) {
    // 与 InfoGet 同一套解析：任意形态 id → 展示身份 → 锚点行 → vid
    const canonicalId = await resolveDisplayId(id)
    if (!canonicalId) throw status(404, `未找到 id=${id} 对应的游戏信息`)

    const lookupVid = await db
      .select({ vid: alistb.vid })
      .from(alistb)
      .where(displayIdWhere(canonicalId))
      .limit(1)
      .then((r) => r[0]?.vid ?? null)
    // kungal-only 条目没有 vndb 锚点 → 无 VNDB relations 可言，返回空而非 404，
    // 让详情页「关系」标签正常显示"无关联作品"。
    if (!lookupVid) return []

    // BFS 传递闭包：显示整个关系连通簇（如某系列的全部作品），而非仅直接相邻。
    // 一条递归 CTE 拉出连通簇全部边（1 次往返），JS 内 BFS 分方向；
    // 深度/总数设上限防爆炸（超大集群截断并标记 truncated）。
    // 深度 6：万华镜等长系列链最长可达 6 跳（v44184 见全系列需 5-6 跳）。
    const MAX_DEPTH = 6
    const MAX_TOTAL = 100
    // 单条 SQL：递归 CTE 闭包边 + vn 数据 + kungal 数据全部折叠（json_agg 子查询），
    // 每次请求的 DB 往返固定为 1 次（无缓存层）。
    const merged = await db.execute(sql`
      WITH RECURSIVE closure AS (
        SELECT r.id, r.vid, r.relation, r.relation_official, r.title, 1 AS depth
        FROM vn_relations r
        WHERE r.id = ${lookupVid} OR r.vid = ${lookupVid}
        UNION
        SELECT r.id, r.vid, r.relation, r.relation_official, r.title, c.depth + 1
        FROM vn_relations r
        JOIN closure c ON (r.id = c.vid OR r.vid = c.id) AND r.id <> r.vid
        WHERE c.depth < ${MAX_DEPTH}
      ),
      edge_list AS (
        SELECT DISTINCT id, vid, relation, relation_official, title FROM closure
      ),
      rel_vids AS (
        SELECT DISTINCT vv AS vid FROM (
          SELECT id AS vv FROM edge_list UNION SELECT vid AS vv FROM edge_list
        ) t
      )
      SELECT
        (SELECT COALESCE(json_agg(row_to_json(e.*)), '[]'::json) FROM edge_list e) AS edges,
        (SELECT COALESCE(json_agg(row_to_json(v.*)), '[]'::json) FROM (
          SELECT v.id, v.olang, v.c_image,
            COALESCE((SELECT json_agg(row_to_json(t.*)) FROM (
              SELECT lang, official, title, latin FROM vn_titles t WHERE t.id = v.id
            ) t), '[]'::json) AS titles_obj,
            (SELECT row_to_json(i.*) FROM (
              SELECT id, url, width, height, c_sexual_avg FROM images i WHERE i.id = v.c_image
            ) i) AS image
          FROM vn v WHERE v.id IN (SELECT vid FROM rel_vids)
        ) v) AS games,
        (SELECT COALESCE(json_agg(row_to_json(k.*)), '[]'::json) FROM (
          SELECT k.id, k.vndb_id, k.cover_url, k.cover_width, k.cover_height,
            k.cover_thumbhash,
            COALESCE((SELECT json_agg(row_to_json(kt.*)) FROM (
              SELECT lang, official, title, latin FROM galrc_kungal_work_titles kt
              WHERE kt.work_id = k.id
            ) kt), '[]'::json) AS titles
          FROM galrc_kungal_works k WHERE k.vndb_id IN (SELECT vid FROM rel_vids)
        ) k) AS kungal
    `)
    const mergedRow = merged[0] as {
      edges?: Array<{
        id: string | null
        vid: string | null
        relation: string | null
        relation_official: boolean | null
        title: string | null
      }>
      games?: Array<{
        id: string
        olang: string | null
        c_image: string | null
        titles_obj: unknown
        image: unknown
      }>
      kungal?: Array<{
        id: string
        vndb_id: string | null
        cover_url: string | null
        cover_width: number | null
        cover_height: number | null
        cover_thumbhash: string | null
        titles: unknown
      }>
    }
    const edges = (mergedRow.edges ?? []).filter((r) => r.id && r.vid)
    const vnRows = (mergedRow.games ?? []).map((g) => ({
      id: g.id,
      olang: g.olang,
      cImage: g.c_image,
      titlesObj: Array.isArray(g.titles_obj) ? g.titles_obj : [],
      image: g.image,
    }))
    const kungalRows = (mergedRow.kungal ?? []).map((k) => ({
      id: k.id,
      vndbId: k.vndb_id,
      coverUrl: k.cover_url,
      coverWidth: k.cover_width,
      coverHeight: k.cover_height,
      coverThumbhash: k.cover_thumbhash,
      titles: Array.isArray(k.titles) ? k.titles : [],
    }))
    const kungalMap = new Map(kungalRows.map((r) => [r.vndbId, r]))

    const visited = new Set<string>([lookupVid])
    const relMap = new Map<
      string,
      {
        vid: string
        relation: string
        relationOfficial: boolean | null
        title: string | null
        reverse: boolean
      }
    >()
    let frontier = [lookupVid]
    let truncated = false
    for (let depth = 0; depth < MAX_DEPTH && frontier.length; depth++) {
      const next: string[] = []
      for (const r of edges) {
        // r.vid 在当前层 → 边是 r.id → r.vid，other = r.id（反向：对方声明了指向本层节点的关系）
        // r.id 在当前层 → 边是 r.id → r.vid，other = r.vid（正向）
        const isReverse = r.vid != null && frontier.includes(r.vid)
        const other = isReverse ? r.id : r.vid
        if (!other || visited.has(other)) continue
        if (relMap.size >= MAX_TOTAL) {
          truncated = true
          break
        }
        visited.add(other)
        relMap.set(other, {
          vid: other,
          // 反向关系取逆：X 声明 seq → 本游戏，则本游戏视角 X 是前作
          relation: isReverse
            ? (RELATION_INVERSE[r.relation ?? ''] ?? r.relation ?? 'rel')
            : (r.relation ?? 'rel'),
          relationOfficial: r.relation_official,
          title: r.title,
          reverse: isReverse,
        })
        next.push(other)
      }
      if (truncated) break
      frontier = next
    }

    // vn/kungal 数据已由上方单条 SQL 的 edges/games/kungal 折叠返回
    const buildCard = (vid: string) => {
      const vnRow = vnRows.find((v) => v.id === vid)
      if (!vnRow) return null
      const kungalWork = kungalMap.get(vid)
      const vndbTitles = Array.isArray(vnRow.titlesObj)
        ? (vnRow.titlesObj as Array<{
            lang: string | null
            official: boolean | null
            title: string | null
            latin: string | null
          }>)
        : []
      const kungalTitles = kungalWork
        ? Array.isArray(kungalWork.titles)
          ? (kungalWork.titles as typeof vndbTitles)
          : []
        : []
      const kLangs = new Set(
        kungalTitles.map((t) => t.lang).filter((l): l is string => !!l),
      )
      const titlesObj = [
        ...kungalTitles.map((t) => ({
          lang: t.lang,
          official: t.official,
          title: t.title,
          latin: t.latin,
        })),
        ...vndbTitles
          .filter((t) => !kLangs.has(t.lang as string))
          .map((t) => ({
            lang: t.lang,
            official: t.official,
            title: t.title,
            latin: t.latin,
          })),
      ]
      const vndbImg = vnRow.image as {
        id: string
        url: string | null
        width: number | null
        height: number | null
        c_sexual_avg: number | null
      } | null
      // 竖版 kungal 封面优先；vndb 无图时横版也顶上（否则卡片永远占位图）。
      const useKungalCover = shouldUseKungalCover(
        {
          url: kungalWork?.coverUrl,
          width: kungalWork?.coverWidth,
          height: kungalWork?.coverHeight,
        },
        Boolean(vndbImg),
      )
      const images = useKungalCover
        ? {
            id: null,
            url: kungalWork!.coverUrl,
            imageUrl: kungalWork!.coverUrl,
            width: kungalWork!.coverWidth,
            height: kungalWork!.coverHeight,
            thumbhash: kungalWork!.coverThumbhash,
            c_sexual_avg: vndbImg?.c_sexual_avg ?? 0,
          }
        : vndbImg
          ? {
              id: vndbImg.id,
              url: vndbImg.url,
              imageUrl: vndbImg.id
                ? buildCoverUrl(vndbImg.id, vndbImg.width, vndbImg.height)
                : null,
              width: vndbImg.width,
              height: vndbImg.height,
              c_sexual_avg: vndbImg.c_sexual_avg ?? 0,
            }
          : null
      return { id: vid, olang: vnRow.olang, titles_obj: titlesObj, images }
    }

    const data = {
      id: lookupVid,
      truncated,
      relations: [...relMap.values()].map((r) => ({
        ...r,
        game: buildCard(r.vid),
      })),
    }
    return data
  },

  /** 确保当前用户拥有默认收藏夹（默认收藏夹）并返回 */
  async ensureDefaultFavoriteFolder(userId: string) {
    const existing = await db
      .select({
        id: gameFavoriteFolders.id,
        name: gameFavoriteFolders.name,
        isDefault: gameFavoriteFolders.isDefault,
        createdAt: gameFavoriteFolders.createdAt,
      })
      .from(gameFavoriteFolders)
      .where(
        and(
          eq(gameFavoriteFolders.userId, userId),
          eq(gameFavoriteFolders.isDefault, true),
        ),
      )
      .limit(1)
    if (existing[0]) return existing[0]

    await db
      .insert(gameFavoriteFolders)
      .values({ userId, name: '默认收藏夹', isDefault: true })
      .onConflictDoNothing()

    const fallback = await db
      .select({
        id: gameFavoriteFolders.id,
        name: gameFavoriteFolders.name,
        isDefault: gameFavoriteFolders.isDefault,
        createdAt: gameFavoriteFolders.createdAt,
      })
      .from(gameFavoriteFolders)
      .where(eq(gameFavoriteFolders.userId, userId))
      .orderBy(desc(gameFavoriteFolders.isDefault), gameFavoriteFolders.id)
      .limit(1)

    return fallback[0]!
  },

  /** 获取游戏条目的收藏总数（按用户去重）以及当前用户收藏该游戏的收藏夹 ID 列表 */
  async FavoriteStatus({ id }: GameModel.infoId, userId?: string) {
    const canonicalId = (await resolveDisplayId(id)) ?? id
    const [countRow] = await db
      .select({
        count: sql<number>`count(DISTINCT ${gameFavorites.userId})::int`,
      })
      .from(gameFavorites)
      .where(eq(gameFavorites.gameId, canonicalId))

    let folderIds: number[] = []
    if (userId) {
      const rows = await db
        .select({ folderId: gameFavorites.folderId })
        .from(gameFavorites)
        .where(
          and(
            eq(gameFavorites.gameId, canonicalId),
            eq(gameFavorites.userId, userId),
          ),
        )
      folderIds = rows.map((r) => r.folderId)
    }

    return {
      gameId: canonicalId,
      favorited: folderIds.length > 0,
      favoriteCount: Number(countRow?.count ?? 0),
      folderIds,
    }
  },

  /** 获取用户的游戏收藏夹列表（含各收藏夹游戏数与封面预览；默认自动确保默认收藏夹存在，公开只读访问可跳过） */
  async GetFavoriteFolders(
    userId: string,
    options: { ensureDefault?: boolean } = {},
  ) {
    if (options.ensureDefault !== false) {
      await Game.ensureDefaultFavoriteFolder(userId)
    }

    const [folders, countRows, totalRow, latestRows] = await Promise.all([
      db
        .select({
          id: gameFavoriteFolders.id,
          name: gameFavoriteFolders.name,
          isDefault: gameFavoriteFolders.isDefault,
          createdAt: gameFavoriteFolders.createdAt,
        })
        .from(gameFavoriteFolders)
        .where(eq(gameFavoriteFolders.userId, userId))
        .orderBy(
          desc(gameFavoriteFolders.isDefault),
          gameFavoriteFolders.createdAt,
          gameFavoriteFolders.id,
        ),
      db
        .select({
          folderId: gameFavorites.folderId,
          count: countAll(),
        })
        .from(gameFavorites)
        .where(eq(gameFavorites.userId, userId))
        .groupBy(gameFavorites.folderId),
      db
        .select({
          count: sql<number>`count(DISTINCT ${gameFavorites.gameId})::int`,
        })
        .from(gameFavorites)
        .where(eq(gameFavorites.userId, userId)),
      db
        .select({
          folderId: gameFavorites.folderId,
          gameId: gameFavorites.gameId,
          createdAt: gameFavorites.createdAt,
          id: gameFavorites.id,
        })
        .from(gameFavorites)
        .where(eq(gameFavorites.userId, userId))
        .orderBy(desc(gameFavorites.createdAt), desc(gameFavorites.id)),
    ])

    const countMap = new Map<number, number>(
      countRows.map((r) => [r.folderId, Number(r.count ?? 0)]),
    )
    const previewGameIdByFolder = new Map<number, string>()
    for (const row of latestRows) {
      if (!previewGameIdByFolder.has(row.folderId)) {
        previewGameIdByFolder.set(row.folderId, row.gameId)
      }
    }

    const previewGameIds = [...new Set(previewGameIdByFolder.values())]
    const coverMap = new Map<string, string | null>()
    if (previewGameIds.length > 0) {
      const previewRows = (await db
        .select({
          id: alistb.displayId,
          images: sql`
            (SELECT row_to_json(i.*) FROM (SELECT id, height, width, url FROM images i WHERE i.id = vn.c_image) i)
          `,
          kungalCoverUrl: sql<
            string | null
          >`COALESCE(${kungalByAnchorId.coverUrl}, ${kungalByVndbId.coverUrl})`,
        })
        .from(alistb)
        .leftJoin(vn, eq(alistb.vid, vn.id))
        .leftJoin(kungalByAnchorId, eq(kungalByAnchorId.id, alistb.kungalId))
        .leftJoin(
          kungalByVndbId,
          and(
            eq(kungalByVndbId.vndbId, alistb.vid),
            isNull(kungalByAnchorId.id),
          ),
        )
        .where(inArray(alistb.displayId, previewGameIds))) as unknown as Array<{
        id: string
        images: Record<string, unknown> | null
        kungalCoverUrl: string | null
      }>

      for (const row of previewRows) {
        const img = row.images
        const url =
          (img?.id
            ? buildCoverUrl(
                img.id as string,
                img.width as number,
                img.height as number,
              )
            : null) ||
          (img?.url ? transformStoredUrl(img.url as string) : null) ||
          row.kungalCoverUrl ||
          null
        coverMap.set(row.id, url)
      }
    }

    return {
      folders: folders.map((f) => {
        const previewGameId = previewGameIdByFolder.get(f.id)
        return {
          id: f.id,
          name: f.name,
          isDefault: f.isDefault,
          count: countMap.get(f.id) ?? 0,
          coverUrl: previewGameId
            ? (coverMap.get(previewGameId) ?? null)
            : null,
          createdAt: f.createdAt ? f.createdAt.toISOString() : null,
        }
      }),
      totalGames: Number(totalRow[0]?.count ?? 0),
    }
  },

  /** 创建新的游戏收藏夹 */
  async CreateFavoriteFolder(
    { name }: GameModel.favoriteFolderCreate,
    userId: string,
  ) {
    const trimmed = name.trim()
    if (!trimmed) {
      throw status(400, '收藏夹名称不能为空喵～')
    }

    const existing = await db
      .select({ id: gameFavoriteFolders.id })
      .from(gameFavoriteFolders)
      .where(
        and(
          eq(gameFavoriteFolders.userId, userId),
          eq(gameFavoriteFolders.name, trimmed),
        ),
      )
      .limit(1)
    if (existing[0]) {
      throw status(409, '同名收藏夹已存在喵～')
    }

    const [created] = await db
      .insert(gameFavoriteFolders)
      .values({ userId, name: trimmed, isDefault: false })
      .returning({
        id: gameFavoriteFolders.id,
        name: gameFavoriteFolders.name,
        isDefault: gameFavoriteFolders.isDefault,
        createdAt: gameFavoriteFolders.createdAt,
      })

    return {
      id: created!.id,
      name: created!.name,
      isDefault: created!.isDefault,
      count: 0,
      coverUrl: null as string | null,
      createdAt: created!.createdAt ? created!.createdAt.toISOString() : null,
    }
  },

  /** 重命名当前用户的游戏收藏夹 */
  async RenameFavoriteFolder(
    folderId: number,
    { name }: GameModel.favoriteFolderRename,
    userId: string,
  ) {
    const trimmed = name.trim()
    if (!trimmed) {
      throw status(400, '收藏夹名称不能为空喵～')
    }

    const [folder] = await db
      .select({
        id: gameFavoriteFolders.id,
        name: gameFavoriteFolders.name,
        isDefault: gameFavoriteFolders.isDefault,
        createdAt: gameFavoriteFolders.createdAt,
      })
      .from(gameFavoriteFolders)
      .where(
        and(
          eq(gameFavoriteFolders.id, folderId),
          eq(gameFavoriteFolders.userId, userId),
        ),
      )
      .limit(1)
    if (!folder) {
      throw status(404, '收藏夹不存在喵～')
    }

    if (folder.name === trimmed) {
      return {
        id: folder.id,
        name: folder.name,
        isDefault: folder.isDefault,
        createdAt: folder.createdAt ? folder.createdAt.toISOString() : null,
      }
    }

    const duplicate = await db
      .select({ id: gameFavoriteFolders.id })
      .from(gameFavoriteFolders)
      .where(
        and(
          eq(gameFavoriteFolders.userId, userId),
          eq(gameFavoriteFolders.name, trimmed),
        ),
      )
      .limit(1)
    if (duplicate[0]) {
      throw status(409, '同名收藏夹已存在喵～')
    }

    const [updated] = await db
      .update(gameFavoriteFolders)
      .set({ name: trimmed })
      .where(
        and(
          eq(gameFavoriteFolders.id, folderId),
          eq(gameFavoriteFolders.userId, userId),
        ),
      )
      .returning({
        id: gameFavoriteFolders.id,
        name: gameFavoriteFolders.name,
        isDefault: gameFavoriteFolders.isDefault,
        createdAt: gameFavoriteFolders.createdAt,
      })

    return {
      id: updated!.id,
      name: updated!.name,
      isDefault: updated!.isDefault,
      createdAt: updated!.createdAt ? updated!.createdAt.toISOString() : null,
    }
  },

  /** 删除当前用户的非默认游戏收藏夹（级联移除该收藏夹内的收藏关联） */
  async DeleteFavoriteFolder(folderId: number, userId: string) {
    const [folder] = await db
      .select({
        id: gameFavoriteFolders.id,
        isDefault: gameFavoriteFolders.isDefault,
      })
      .from(gameFavoriteFolders)
      .where(
        and(
          eq(gameFavoriteFolders.id, folderId),
          eq(gameFavoriteFolders.userId, userId),
        ),
      )
      .limit(1)
    if (!folder) {
      throw status(404, '收藏夹不存在喵～')
    }
    if (folder.isDefault) {
      throw status(400, '默认收藏夹不能删除喵～')
    }

    await db
      .delete(gameFavoriteFolders)
      .where(
        and(
          eq(gameFavoriteFolders.id, folderId),
          eq(gameFavoriteFolders.userId, userId),
        ),
      )

    return { deleted: true, folderId }
  },

  /** 设置或切换游戏条目的收藏夹归属（支持同一游戏属于多个收藏夹） */
  async ToggleFavorite(
    { id, folderIds }: GameModel.favoriteToggle,
    userId: string,
  ) {
    const canonicalId = (await resolveDisplayId(id)) ?? id

    if (Array.isArray(folderIds)) {
      const requestedIds = [...new Set(folderIds.filter((n) => n > 0))]
      let validFolderIds: number[] = []
      if (requestedIds.length > 0) {
        const ownedFolders = await db
          .select({ id: gameFavoriteFolders.id })
          .from(gameFavoriteFolders)
          .where(
            and(
              eq(gameFavoriteFolders.userId, userId),
              inArray(gameFavoriteFolders.id, requestedIds),
            ),
          )
        validFolderIds = ownedFolders.map((f) => f.id)
      }

      const existingRows = await db
        .select({
          id: gameFavorites.id,
          folderId: gameFavorites.folderId,
        })
        .from(gameFavorites)
        .where(
          and(
            eq(gameFavorites.gameId, canonicalId),
            eq(gameFavorites.userId, userId),
          ),
        )
      const existingSet = new Set(existingRows.map((r) => r.folderId))
      const targetSet = new Set(validFolderIds)

      const toDelete = existingRows
        .filter((r) => !targetSet.has(r.folderId))
        .map((r) => r.id)
      const toInsert = validFolderIds.filter((fid) => !existingSet.has(fid))

      if (toDelete.length > 0) {
        await db
          .delete(gameFavorites)
          .where(inArray(gameFavorites.id, toDelete))
      }
      if (toInsert.length > 0) {
        await db
          .insert(gameFavorites)
          .values(
            toInsert.map((fid) => ({
              gameId: canonicalId,
              userId,
              folderId: fid,
            })),
          )
          .onConflictDoNothing()
      }

      return Game.FavoriteStatus({ id: canonicalId }, userId)
    }

    // 兼容未传 folderIds 的旧调用：切换默认收藏夹
    const defaultFolder = await Game.ensureDefaultFavoriteFolder(userId)
    const deleted = await db
      .delete(gameFavorites)
      .where(
        and(
          eq(gameFavorites.gameId, canonicalId),
          eq(gameFavorites.userId, userId),
          eq(gameFavorites.folderId, defaultFolder.id),
        ),
      )
      .returning({ id: gameFavorites.id })

    if (deleted.length === 0) {
      await db
        .insert(gameFavorites)
        .values({
          gameId: canonicalId,
          userId,
          folderId: defaultFolder.id,
        })
        .onConflictDoNothing()
    }

    return Game.FavoriteStatus({ id: canonicalId }, userId)
  },

  /** 从指定收藏夹中移除某个游戏条目 */
  async RemoveGameFromFolder(
    { gameId, folderId }: GameModel.favoriteFolderRemoveGame,
    userId: string,
  ) {
    const canonicalId = (await resolveDisplayId(gameId)) ?? gameId
    await db
      .delete(gameFavorites)
      .where(
        and(
          eq(gameFavorites.gameId, canonicalId),
          eq(gameFavorites.userId, userId),
          eq(gameFavorites.folderId, folderId),
        ),
      )
    return Game.FavoriteStatus({ id: canonicalId }, userId)
  },

  /** 分页获取当前用户收藏的游戏条目列表（支持按收藏夹筛选，按收藏时间倒序，水合标题与封面） */
  async GetFavorites(
    { page = 1, limit = 12, folderId }: GameModel.favoritesList,
    userId: string,
  ) {
    const safePage = Math.max(1, Math.floor(page))
    const safeLimit = Math.min(50, Math.max(1, Math.floor(limit)))
    const offset = (safePage - 1) * safeLimit

    let activeFolder: {
      id: number
      name: string
      isDefault: boolean
    } | null = null

    if (folderId) {
      const [found] = await db
        .select({
          id: gameFavoriteFolders.id,
          name: gameFavoriteFolders.name,
          isDefault: gameFavoriteFolders.isDefault,
        })
        .from(gameFavoriteFolders)
        .where(
          and(
            eq(gameFavoriteFolders.id, folderId),
            eq(gameFavoriteFolders.userId, userId),
          ),
        )
        .limit(1)
      if (!found) {
        throw status(404, '收藏夹不存在喵～')
      }
      activeFolder = found
    }

    const whereCond = folderId
      ? and(
          eq(gameFavorites.userId, userId),
          eq(gameFavorites.folderId, folderId),
        )
      : eq(gameFavorites.userId, userId)

    const [favRows, totalRows] = await Promise.all([
      db
        .select({
          gameId: gameFavorites.gameId,
          favoritedAt: sql<Date | null>`max(${gameFavorites.createdAt})`,
        })
        .from(gameFavorites)
        .where(whereCond)
        .groupBy(gameFavorites.gameId)
        .orderBy(desc(sql`max(${gameFavorites.createdAt})`))
        .limit(safeLimit)
        .offset(offset),
      db
        .select({
          count: sql<number>`count(DISTINCT ${gameFavorites.gameId})::int`,
        })
        .from(gameFavorites)
        .where(whereCond),
    ])

    const total = Number(totalRows[0]?.count ?? 0)
    const totalPages = Math.ceil(total / safeLimit)
    if (favRows.length === 0) {
      return {
        games: [],
        total,
        page: safePage,
        limit: safeLimit,
        totalPages,
        folder: activeFolder,
      }
    }

    const gameIds = favRows.map((r) => r.gameId)
    const hydrated = (await db
      .select({
        id: alistb.displayId,
        olang: vn.olang,
        titles: sql`
          COALESCE(
            (SELECT json_agg(row_to_json(t.*)) FROM vn_titles t WHERE t.id = vn.id),
            '[]'::json
          )
        `,
        images: sql`
          (SELECT row_to_json(i.*) FROM (SELECT id, height, width, COALESCE(c_sexual_avg, 0) AS c_sexual_avg, url FROM images i WHERE i.id = vn.c_image) i)
        `,
        kungalWorkId: sql<
          string | null
        >`COALESCE(${kungalByAnchorId.id}, ${kungalByVndbId.id})`,
      })
      .from(alistb)
      .leftJoin(vn, eq(alistb.vid, vn.id))
      .leftJoin(kungalByAnchorId, eq(kungalByAnchorId.id, alistb.kungalId))
      .leftJoin(
        kungalByVndbId,
        and(eq(kungalByVndbId.vndbId, alistb.vid), isNull(kungalByAnchorId.id)),
      )
      .where(inArray(alistb.displayId, gameIds))) as unknown as Array<{
      id: string
      olang: string | null
      titles: unknown
      images: Record<string, unknown> | null
      kungalWorkId: string | null
    }>

    const workIds = hydrated
      .map((row) => row.kungalWorkId)
      .filter((id): id is string => !!id)
    const kungalRows = workIds.length
      ? await db
          .select({
            id: kungalWorks.id,
            olang: kungalWorks.olang,
            contentRating: kungalWorks.contentRating,
            coverUrl: kungalWorks.coverUrl,
            coverWidth: kungalWorks.coverWidth,
            coverHeight: kungalWorks.coverHeight,
            coverThumbhash: kungalWorks.coverThumbhash,
          })
          .from(kungalWorks)
          .where(inArray(kungalWorks.id, workIds))
      : []
    const kungalMap = new Map(kungalRows.map((r) => [r.id, r]))
    const kungalTitlesMap = new Map<string, Array<Record<string, unknown>>>()
    if (kungalRows.length > 0) {
      const kt = await db
        .select({
          workId: kungalWorkTitles.workId,
          lang: kungalWorkTitles.lang,
          official: kungalWorkTitles.official,
          title: kungalWorkTitles.title,
          latin: kungalWorkTitles.latin,
          main: kungalWorkTitles.main,
        })
        .from(kungalWorkTitles)
        .where(
          inArray(
            kungalWorkTitles.workId,
            kungalRows.map((r) => r.id),
          ),
        )
      for (const row of kt) {
        const list = kungalTitlesMap.get(row.workId) ?? []
        list.push({
          id: row.workId,
          lang: row.lang,
          official: row.official,
          title: row.title,
          latin: row.latin,
          main: row.main,
        })
        kungalTitlesMap.set(row.workId, list)
      }
    }

    const byId = new Map<
      string,
      {
        id: string
        olang: string | null
        titles: Array<Record<string, unknown>>
        images: Record<string, unknown> | null
      }
    >()

    for (const row of hydrated) {
      const kungalWork = row.kungalWorkId
        ? kungalMap.get(row.kungalWorkId)
        : undefined
      let olang = row.olang
      let titles = Array.isArray(row.titles) ? (row.titles as any[]) : []
      let images = row.images

      if (kungalWork) {
        if (!olang) olang = kungalWork.olang
        if (kungalTitlesMap.has(kungalWork.id)) {
          const kt = kungalTitlesMap.get(kungalWork.id)!
          const kLangs = new Set(
            kt.map((t) => t.lang).filter((l): l is string => !!l),
          )
          titles = [
            ...kt,
            ...titles.filter((t) => !kLangs.has(t.lang as string)),
          ]
        }
      }

      if (
        kungalWork &&
        shouldUseKungalCover(
          {
            url: kungalWork.coverUrl,
            width: kungalWork.coverWidth,
            height: kungalWork.coverHeight,
          },
          Boolean(images?.id || images?.url),
        )
      ) {
        images = {
          ...(images ?? {
            c_sexual_avg: kungalWork.contentRating === 'r18' ? 1 : 0,
          }),
          id: null,
          url: kungalWork.coverUrl,
          imageUrl: kungalWork.coverUrl,
          width: kungalWork.coverWidth,
          height: kungalWork.coverHeight,
          thumbhash: kungalWork.coverThumbhash,
        }
      } else if (images) {
        images = {
          ...images,
          imageUrl: images.id
            ? buildCoverUrl(
                images.id as string,
                images.width as number,
                images.height as number,
              )
            : null,
          url: images.url ? transformStoredUrl(images.url as string) : null,
        }
      }

      byId.set(row.id, { id: row.id, olang, titles, images })
    }

    const games = favRows.map((fav) => {
      const item = byId.get(fav.gameId)
      return {
        id: fav.gameId,
        olang: item?.olang ?? null,
        titles: item?.titles ?? [],
        images: item?.images ?? null,
        favoritedAt: fav.favoritedAt ? fav.favoritedAt.toISOString() : null,
      }
    })

    return {
      games,
      total,
      page: safePage,
      limit: safeLimit,
      totalPages,
      folder: activeFolder,
    }
  },
}
