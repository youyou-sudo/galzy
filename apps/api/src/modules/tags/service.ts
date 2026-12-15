import {
  alistb,
  buildCoverUrl,
  db,
  images,
  kungalWorks,
  media,
  otherMedia,
  others,
  shouldUseKungalCover,
  tags,
  tagsRelations,
  tagsVn,
  transformStoredUrl,
  vn,
  vnTitles,
  zhtags,
} from '@api/libs'
import { purgeByTags, purgeTagPages } from '@api/libs/cloudflare-cache'
import { isKungalDisplayId, resolveDisplayId } from '@api/libs/identity'
import { getEffectiveWeekStart, getMonthStart } from '@api/libs/time-window'
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  like,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'
import { status } from 'elysia'
import type { TagsModel } from './model'

/** 复用同一个 Intl.Collator 做中文名排序：每次比较都 localeCompare('zh') 会反复
 *  构造 collator，3000+ 标签按名称/同分决胜排序时开销明显。 */
const zhCollator = new Intl.Collator('zh')

/**
 * 标签层级是 DAG（VNDB 中 530 个标签有多个父标签），但实测无环，
 * 因此递归 CTE 是安全的。用 UNION 而非 UNION ALL 做幂等去重，兼作环保护。
 *
 * 只用于取后代：祖先方向不能这么走，见 getTagAncestorPaths 的说明。
 *
 * @returns id + 最短路径深度，按 depth 升序（直接子标签在前）。
 */
/**
 * 一次性取标签层级边（约 3600 行）在内存建父→子邻接表。
 *
 * 层级图很小（3020 标签 / 3587 边），递归 CTE 每次请求的规划+执行约 7–20ms，
 * 而整表取边 + JS 遍历不到 2ms。getTagGroups 的 meta 根归属与标签详情页的
 * 后代展开都走这里，避免每次请求都跑递归 CTE。
 */
async function loadTagEdges() {
  const rows = await db
    .select({ parent: tagsRelations.parent, child: tagsRelations.child })
    .from(tagsRelations)
  const childrenOf = new Map<string, string[]>()
  const parentsOf = new Map<string, string[]>()
  for (const { parent, child } of rows) {
    const kids = childrenOf.get(parent)
    if (kids) kids.push(child)
    else childrenOf.set(parent, [child])
    const ps = parentsOf.get(child)
    if (ps) ps.push(parent)
    else parentsOf.set(child, [parent])
  }
  return { childrenOf, parentsOf }
}

async function getTagDescendantIds(
  tagId: string,
  childrenOf?: Map<string, string[]>,
): Promise<Array<{ id: string; depth: number }>> {
  // 层级边只有约 3600 行：整表取回后在内存做 BFS（等价于原递归 CTE 的
  // UNION + MIN(depth)，visited 集合兼作环保护，最大深度上限仍留 64）。
  const map = childrenOf ?? (await loadTagEdges()).childrenOf
  const depths = new Map<string, number>()
  let frontier = [...(map.get(tagId) ?? [])]
  for (const id of frontier) depths.set(id, 1)
  for (let depth = 1; frontier.length > 0 && depth < 64; depth++) {
    const next: string[] = []
    for (const id of frontier) {
      for (const child of map.get(id) ?? []) {
        if (depths.has(child)) continue
        depths.set(child, depth + 1)
        next.push(child)
      }
    }
    frontier = next
  }
  return [...depths.entries()]
    .map(([id, depth]) => ({ id, depth }))
    .sort((a, b) => a.depth - b.depth || a.id.localeCompare(b.id))
}

/**
 * 取标签到根的全部祖先路径，每条路径按「根 → … → 直接父级」返回。
 *
 * VNDB 的层级是 DAG 而非树：530 个标签有多个父标签，因此一个标签往往有多条
 * 到根的路径（g513 Netorare 同时挂在 Jealousy 与 Sex with Others 之下，
 * 两条链一直到「Theme」才汇合）。面包屑必须逐条展示——把不同分支的节点合并成
 * 一条线会渲染出「Drama > Sexual Content > …」这类根本不存在的路径（旧实现
 * 取 MIN(depth) 后按深度排序，正是这个效果）。
 *
 * 实测：最大深度 7，单个标签最多 7 条路径（g2962），全库共 4076 条到根的路径，
 * 量级很小。环保护用「当前路径内不重复」而非 UNION 去重——按路径去重才能保留
 * 同一节点的多条分支，而深度上限只是兜底。
 */
function getTagAncestorPaths(
  tagId: string,
  parentsOf: Map<string, string[]>,
): string[][] {
  // 与 getTagDescendantIds 共用同一份内存图（整表 3587 条边），避免递归 CTE。
  // 语义与原 CTE 一致：收集所有到根的路径（DAG 多父标签有多条），路径内不重复
  // 兼作环保护，最大深度 64（真实最大 7），终点必须是自身无父标签的根。
  const paths: string[][] = []
  const walk = (cur: string, path: string[]) => {
    if (path.length >= 64) return
    for (const parent of parentsOf.get(cur) ?? []) {
      if (path.includes(parent)) continue
      const next = [...path, parent]
      if (!parentsOf.has(parent)) paths.push(next)
      else walk(parent, next)
    }
  }
  walk(tagId, [])
  return (
    paths
      // 递归累积的是「父 → … → 根」，反转成「根 → … → 父」
      .map((path) => [...path].reverse())
      // 排序只为稳定输出（同一标签每次拿到的顺序一致，便于快照对比）
      .sort((a, b) => a.join(',').localeCompare(b.join(',')))
  )
}

/**
 * 批量取标签的英文名 + 中文名，用于子标签列表。
 *
 * 按 depth 升序（直接子标签在前）。
 *
 * 只返回已本地化（zhtags 存在）的标签：层级同步会写入 dump 中全部标签，
 * 而 Tags.tag 用 innerJoin(zhtags) 查询，未本地化的标签点进去必然 404。
 */
async function fetchTagLabels(related: Array<{ id: string; depth: number }>) {
  if (related.length === 0) return []
  const depthMap = new Map(related.map((r) => [r.id, r.depth]))
  const rows = await db
    .select({
      id: tags.id,
      name: tags.name,
      zht_name: zhtags.name,
    })
    .from(tags)
    .innerJoin(zhtags, eq(tags.id, zhtags.id))
    .where(
      inArray(
        tags.id,
        related.map((r) => r.id),
      ),
    )
  return rows
    .map((r) => ({ ...r, depth: depthMap.get(r.id) ?? 0 }))
    .sort((a, b) => a.depth - b.depth || a.id.localeCompare(b.id))
}

/**
 * 批量取标签名（英文 + 中文），供祖先路径使用。
 *
 * 与 fetchTagLabels 的区别是「不过滤未本地化标签」：祖先路径是一条完整链路，
 * 中间节点被剔除会让链路断开甚至错位，因此这里保留全部节点，由前端把缺少
 * 中文名的节点渲染成不可点击的纯文本（点进去必然 404）。
 * 与 tags / tags_relations 一样，是 LEFT JOIN 而不是 INNER JOIN。
 */
async function fetchTagLabelMap(ids: string[]) {
  const map = new Map<
    string,
    { id: string; name: string | null; zht_name: string | null }
  >()
  if (ids.length === 0) return map
  const rows = await db
    .select({
      id: tags.id,
      name: tags.name,
      zht_name: zhtags.name,
    })
    .from(tags)
    .leftJoin(zhtags, eq(tags.id, zhtags.id))
    .where(inArray(tags.id, ids))
  for (const r of rows) map.set(r.id, r)
  return map
}

/**
 * 去掉 VNDB 描述里的 BBCode 风格标记，转成可直接展示的纯文本。
 *
 * dump/Kuna API 的 description 使用 `[url=...]文字[/url]`、`[spoiler]` 这类标记，
 * 直接渲染会出现 `[url=...]` 之类的噪声。这里只做保守处理：
 * - `[url=X]文字[/url]` → 文字（丢弃链接，站内展示不需要外链）
 * - 其余成对/自闭合标记直接去除
 * 本地化的 zhtags.description 是人工撰写的纯文本，不做处理。
 */
function stripVndbMarkup(text: string): string {
  return text
    .replace(/\[url=[^\]]*\]([\s\S]*?)\[\/url\]/g, '$1')
    .replace(/\[\/?[a-z][^\]]*\]/gi, '')
    .trim()
}

/**
 * 每个标签在「站内收录」口径下的游戏数（tags_vn ⋈ galrc_alistb，count(DISTINCT vid)）。
 *
 * 共享 helper：tagHub / tagGroup / tagCategories 都走这里，避免各自维护同一段 SQL。
 * 不做缓存（全站去掉读缓存），单次实测约 96ms，依赖 tags_vn(vid) 与
 * galrc_alistb(vid) 上的索引。
 */
async function getTagGameCountMap(): Promise<Map<string, number>> {
  // 收录数由迁移 0035 的物化表 galrc_tag_game_counts 提供，tags_vn / galrc_alistb
  // 上的语句级触发器只重算受影响标签，读侧不再每次聚合 10 万行（原实测 26ms）。
  // 口径：tags_vn 的 (tag,vid) 唯一、alistb 的 vid 唯一，故 count(*) 即
  // count(DISTINCT vid)。
  const rows = (await db.execute(
    sql`SELECT tag, cnt FROM galrc_tag_game_counts`,
  )) as Array<{ tag: string; cnt: number }>
  return new Map(rows.map((r) => [r.tag, r.cnt]))
}

/**
 * 每个标签的终身累计浏览量。
 *
 * 读迁移 0036 的 galrc_stat_totals（kind='tag_view' 的物化累计值，由
 * galrc_stat_windows 触发器维护）：原来是每次对 1.2 万行窗口记录 GROUP BY
 * 求和（约 5ms），现在是一张 ~3 千行的宽表扫描。
 */
async function getTagViewCountMap(): Promise<Map<string, number>> {
  const rows = (await db.execute(
    sql`SELECT target_id, total AS cnt
        FROM galrc_stat_totals
        WHERE kind = 'tag_view'`,
  )) as Array<{ target_id: string; cnt: number }>
  return new Map(rows.map((r) => [r.target_id, r.cnt]))
}

/**
 * 本周 / 本月每个标签的浏览量（分类页「本周热门 / 本月热门」排序的数据源）。
 *
 * 同一张 galrc_stat_windows 按周窗口切片：本周 = window_start >= 本周一，
 * 本月 = window_start >= 本月 1 日（跨月的那一周按整周计入本月，口径与首页周榜一致）。
 * 每次 getTagGroups 调用只扫最近几周的窗口行。
 */
async function getTagRecentViewCountMap(
  weekStart: Date,
  monthStart: Date,
): Promise<Map<string, { week: number; month: number }>> {
  const rows = (await db.execute(
    sql`SELECT target_id,
          COALESCE(SUM(total) FILTER (WHERE window_start >= ${weekStart}::date), 0)::int AS week_cnt,
          SUM(total)::int AS month_cnt
        FROM galrc_stat_windows
        WHERE kind = 'tag_view' AND window_start >= ${monthStart}::date
        GROUP BY target_id`,
  )) as Array<{ target_id: string; week_cnt: number; month_cnt: number }>
  return new Map(
    rows.map((r) => [r.target_id, { week: r.week_cnt, month: r.month_cnt }]),
  )
}

type TagGroupKey =
  | 'character'
  | 'theme'
  | 'plot'
  | 'setting'
  | 'gameplay'
  // 层级未同步时的降级分类
  | 'cont'
  // 横切视角的「热门标签」，不参与语义分组
  | 'hot'

type TagGroupMeta = {
  key: TagGroupKey
  name: string
  slug: string
  description: string
  sortOrder: number
}

/** 分类下的标签条目（分类页与 hub 预览共用同一份结构） */
export type TagGroupItem = {
  id: string
  name: string
  /** 站内收录（alistb 存在）的关联游戏数 */
  vnCount: number
  /** 终身累计 tag_view 浏览量 */
  views: number
  /** 本周 tag_view 浏览量（分类页「本周热门」排序） */
  viewsWeek: number
  /** 本月 tag_view 浏览量（分类页「本月热门」排序） */
  viewsMonth: number
}

export type TagGroupCategory = TagGroupMeta & { tags: TagGroupItem[] }

type TagGroups = {
  /** 层级同步是否已跑过；未就绪时分类会塌缩到降级分组 */
  hierarchyReady: boolean
  /** 输出顺序：热门在前，语义分类居中，降级分组（如有）在末尾 */
  groups: TagGroupCategory[]
}

// 每类固定文案（与参考站一致），标签列表由实际数据填充
const TAG_HUB_GROUPS: TagGroupMeta[] = [
  {
    key: 'character',
    name: '角色与关系',
    slug: 'character',
    description: '妹妹、傲娇、大小姐、青梅竹马……',
    sortOrder: 10,
  },
  {
    key: 'theme',
    name: '题材与世界观',
    slug: 'theme',
    description: '异世界、校园、奇幻、科幻、悬疑……',
    sortOrder: 30,
  },
  {
    key: 'plot',
    name: '剧情与情节',
    slug: 'plot',
    description: '线性剧情、多结局、单一结局、专属路线……',
    sortOrder: 40,
  },
  {
    key: 'setting',
    name: '世界观与舞台',
    slug: 'setting',
    description: '日本、海外、校园、都会、幻想世界……',
    sortOrder: 50,
  },
  {
    key: 'gameplay',
    name: '玩法与风格',
    slug: 'gameplay',
    description: 'ADV、RPG、SLG、视觉小说、像素……',
    sortOrder: 60,
  },
]

// 层级未同步时的降级分组：把未经细分的 cont 标签原样呈现，
// 而不是错误地把上千个标签塞进「角色与关系」。
const TAG_HUB_FALLBACK_GROUP: TagGroupMeta = {
  key: 'cont',
  name: '其他剧情标签',
  slug: 'cont',
  description: '剧情与设定标签（层级同步后按主题细分）',
  sortOrder: 60,
}

// 顶层祖先（meta=true）决定分类。注意不能只看 cat：VNDB 的 cat 与标签树并不
// 对齐——g24 Plot 有 84% 是 tech、g674 Style 有 97% 是 tech，而 g1 Theme 底下
// 反而藏着 616 个 ero 标签。若按 cat 优先，剧情类会被玩法类吃掉。
// 同一标签可能挂在多个 meta 根下（VNDB 约 250 个），按固定优先级取第一个，
// 保证每次同步分类都稳定。
const META_ROOT_PRIORITY = ['g20', 'g1', 'g24', 'g22', 'g674']

const META_TO_GROUP: Record<string, TagGroupKey> = {
  g20: 'character', // Character → 角色与关系
  g1: 'theme', // Theme → 题材与世界观
  g24: 'plot', // Plot → 剧情与情节
  g22: 'setting', // Setting → 世界观与舞台
  g674: 'gameplay', // Style → 玩法与风格
}

// 无 meta 祖先时的兜底：按 VNDB 原始 cat 归类
const CAT_FALLBACK: Record<string, TagGroupKey> = {
  cont: 'character',
  ero: 'theme',
  tech: 'gameplay',
}

/**
 * 计算标签库的全部分类，以及每个分类下的**全部**标签（不截断）。
 *
 * hub（预览若干条）与分类页（列全部）都从这里取数，避免各自维护一份全量聚合
 * 与层级递归。标签一律按收录游戏数降序（参考站口径），同分按中文名排序，
 * 保证输出稳定。
 *
 * 不做缓存：viewsWeek / viewsMonth 是时间窗聚合，每次调用都按当前窗口实时算。
 */
async function getTagGroups(): Promise<TagGroups> {
  // 仅展示已本地化（zhtags 存在）的标签，避免点进去 404
  //
  // 两个全量聚合都走共享 helper（与 tagCategories 共用同一段 SQL）；
  // 层级边整表取回后在内存里向下遍历 meta 根：从 5 个优先根依次 BFS，
  // 先到先得（优先级顺序），每个节点最多访问一次，~1ms；比逐标签向上找
  // 祖先（每个标签都要 new Set/栈）省 4-5ms。
  const [rows, { childrenOf }, countMap, viewMap, recentViewMap] =
    await Promise.all([
      db
        .select({
          id: tags.id,
          cat: tags.cat,
          name: zhtags.name,
        })
        .from(tags)
        .innerJoin(zhtags, eq(tags.id, zhtags.id)),
      loadTagEdges(),
      getTagGameCountMap(),
      getTagViewCountMap(),
      getTagRecentViewCountMap(getEffectiveWeekStart(), getMonthStart()),
    ])

  const rootOf = new Map<string, string>()
  for (const metaRoot of META_ROOT_PRIORITY) {
    const stack = [...(childrenOf.get(metaRoot) ?? [])]
    while (stack.length > 0) {
      const id = stack.pop()!
      if (rootOf.has(id)) continue
      rootOf.set(id, metaRoot)
      for (const child of childrenOf.get(id) ?? []) stack.push(child)
    }
  }
  const hierarchyReady = rows.some((r) => rootOf.has(r.id))

  // 一次全局排序（收录数降序 + 中文名升序），各分类与「热门」都按同一顺序
  // 过滤得到，避免每类各排一遍（省 ~1ms）；顺序与逐类排序完全一致。
  const sortedRows = [...rows].sort((a, b) => {
    const c = (countMap.get(b.id) ?? 0) - (countMap.get(a.id) ?? 0)
    return c !== 0
      ? c
      : zhCollator.compare(String(a.name ?? ''), String(b.name ?? ''))
  })

  const itemsByGroup = new Map<TagGroupKey, TagGroupItem[]>()
  for (const g of TAG_HUB_GROUPS) itemsByGroup.set(g.key, [])
  // 必须预置降级分组，否则层级未同步时 key='cont' 查不到桶，
  // `?.push()` 会静默丢弃全部标签（tagCount 全为 0）。
  itemsByGroup.set('cont', [])

  const hotItems: TagGroupItem[] = []
  for (const r of sortedRows) {
    // meta 树优先；层级缺失时回退到原始 cat，避免分类塌缩成一类
    const root = rootOf.get(r.id)
    const key: TagGroupKey = root
      ? META_TO_GROUP[root]
      : hierarchyReady
        ? CAT_FALLBACK[r.cat ?? 'cont']
        : 'cont'
    const item: TagGroupItem = {
      id: r.id,
      name: r.name || r.id,
      vnCount: countMap.get(r.id) ?? 0,
      views: viewMap.get(r.id) ?? 0,
      viewsWeek: recentViewMap.get(r.id)?.week ?? 0,
      viewsMonth: recentViewMap.get(r.id)?.month ?? 0,
    }
    itemsByGroup.get(key)?.push(item)
    if (item.vnCount > 0) hotItems.push(item)
  }

  const groups: TagGroupCategory[] = TAG_HUB_GROUPS.map((g) => ({
    ...g,
    tags: itemsByGroup.get(g.key) ?? [],
  }))

  // 「热门标签」：跨全部语义分类，按站内收录游戏数全局降序。
  // 与分类的排序口径一致（收录数），但不做分类归属限制 ——
  // 「热门」本身就是一个横切视角，同一主题下的高频标签理应聚在一起。
  if (hotItems.length > 0) {
    groups.unshift({
      key: 'hot',
      name: '热门标签',
      slug: 'hot',
      description: '全站收录游戏数最高的标签，按热度排序……',
      sortOrder: 0,
      tags: hotItems,
    })
  }

  // 仅在层级缺失且降级分组确有内容时追加，避免正常路径出现第六个分类
  if (!hierarchyReady) {
    const contItems = itemsByGroup.get('cont') ?? []
    if (contItems.length > 0) {
      groups.push({ ...TAG_HUB_FALLBACK_GROUP, tags: contItems })
    }
  }

  return { hierarchyReady, groups }
}

/** 分类标签的排序依据，与 TagsModel.tagHub 的 sort 字面量联合对齐 */
type TagHubSort = 'count' | 'views' | 'hotWeek' | 'hotMonth' | 'name'

/** 排序方向，与 TagsModel.tagHub 的 order 字面量联合对齐 */
type TagHubOrder = 'desc' | 'asc'

/** 数值型排序依据的取值器（name 是唯一走字符串比较的依据，单独处理） */
const SORT_METRIC: Record<
  Exclude<TagHubSort, 'name'>,
  (t: TagGroupItem) => number
> = {
  count: (t) => t.vnCount,
  views: (t) => t.views,
  hotWeek: (t) => t.viewsWeek,
  hotMonth: (t) => t.viewsMonth,
}

/**
 * 按「依据 + 方向」排列分类标签。
 *
 * count + desc 就是 getTagGroups 的规范顺序（收录数降序 + 中文名升序），
 * 直接原样返回；其余组合在这里读时排序 —— 全量列表只算一份，不值得为
 * 每种排序各算一遍。必须**先排序再切片**，否则「按浏览次数取前 N」会退化
 * 成「收录数前 N 条里再按浏览次数排」，两个口径完全不是一回事（实测 恋爱
 * 661 收录 / 2.7 万浏览，处女丧失 869 收录 / 36 浏览，两者经常不在同一批
 * 候选里）。
 *
 * hotWeek / hotMonth 是时间窗热度（本周 / 本月 tag_view 浏览量），窗口内
 * 数据会随事件增长而变化。方向只翻转主键，并列时一律回落规范次序
 * （收录数降序 + 中文名升序），保证输出稳定、可比对。
 */
function sortTagItems(
  list: TagGroupItem[],
  sort: TagHubSort = 'count',
  order: TagHubOrder = 'desc',
): TagGroupItem[] {
  if (sort === 'count' && order === 'desc') return list
  const sorted = [...list]
  const dir = order === 'asc' ? 1 : -1
  if (sort === 'name') {
    sorted.sort(
      (a, b) =>
        dir * zhCollator.compare(a.name, b.name) || b.vnCount - a.vnCount,
    )
    return sorted
  }
  const metric = SORT_METRIC[sort]
  sorted.sort(
    (a, b) =>
      dir * (metric(a) - metric(b)) ||
      b.vnCount - a.vnCount ||
      zhCollator.compare(a.name, b.name),
  )
  return sorted
}

export const Tags = {
  async gameTags({ id }: TagsModel.gameTags) {
    // 判断 id 是否为数字
    const idIsNumber = /^\d+$/.test(id)

    // kungal-only 条目（无 vn 行）没有 VNDB 标签数据，直接返回空数组。
    // 必须先 resolveDisplayId 归一到展示身份（CONTRACT §7）：否则 /kgX 的
    // 别名写法会走到下面 innerJoin(vn) 的零行分支，被误判成 404。
    if (!idIsNumber) {
      const canonicalId = await resolveDisplayId(id)
      if (canonicalId && isKungalDisplayId(canonicalId)) {
        // 形状与下面查库分支一致（{ tags: [...] }），前端 TagsCard 直接消费。
        return { tags: [] as Array<Record<string, any>> }
      }
    }

    // 查询数据库
    const items = await db
      .select({
        tags: sql<Array<Record<string, any>>>`COALESCE(
          (SELECT json_agg(
            json_build_object(
              'tag_data', CASE WHEN z.id IS NOT NULL THEN
                json_build_object(
                  'id', t.id,
                  'name', t.name,
                  'description', t.description,
                  'zht_name', z.name,
                  'zht_description', z.description
                )
              ELSE NULL END
            )
          )
          FROM (
            SELECT tv.tag, AVG(tv.vote) AS avg_vote
            FROM ${tagsVn} tv
            WHERE tv.vid = ${vn.id} AND tv.vote > 0
            GROUP BY tv.tag
            HAVING AVG(tv.vote) > 1
          ) sub
          INNER JOIN ${tags} t ON t.id = sub.tag
          LEFT JOIN ${zhtags} z ON z.id = t.id AND z.exhibition = TRUE
          ), '[]'::json
        )`,
      })
      .from(alistb)
      .innerJoin(vn, eq(alistb.vid, vn.id))
      .where(
        idIsNumber
          ? or(eq(alistb.vid, id), eq(alistb.other, Number(id)))
          : eq(vn.id, id),
      )
      .limit(1)
      .then((r) => r[0])

    if (!items) {
      throw status(404, `没有找到数据: id=${id}`)
    }

    return items
  },
  async tag({ tagId }: TagsModel.tagId) {
    // 新增 ancestorPaths —— 层级是 DAG，同一个标签可能有多条到根的路径
    // （g513 Netorare 同时属于 Jealousy 与 Sex with Others 两条链）。
    // ancestors 保持旧的扁平语义（扁平 + 最短距离）仅供不关心分支的调用方使用；
    // 面包屑改用 ancestorPaths，否则把不同分支按深度拼成一条线会渲染出
    // 「Drama > Sexual Content > …」这类并不存在的祖先链。
    const items = await db
      .select({
        id: tags.id,
        name: tags.name,
        description: tags.description,
        cat: tags.cat,
        meta: tags.meta,
        vnCount: tags.vnCount,
        zht_name: zhtags.name,
        zht_description: zhtags.description,
      })
      .from(tags)
      .innerJoin(zhtags, eq(tags.id, zhtags.id))
      .where(eq(tags.id, tagId))
      .limit(1)
      .then((r) => r[0])

    if (!items) {
      throw status(404, `Tag ${tagId} 不存在`)
    }

    const { childrenOf, parentsOf } = await loadTagEdges()
    const ancestorPathIds = getTagAncestorPaths(tagId, parentsOf)
    const descendants = await getTagDescendantIds(tagId, childrenOf)
    // 只有直接子标签（depth=1）需要展示名称；全部后代只用来算 descendantCount。
    // 旧实现把全部后代（g1 有 1403 个）的标签行也整批查出来再过滤，纯浪费。
    const directChildrenRaw = descendants.filter((c) => c.depth === 1)
    const [labelMap, directChildren, descendantCountRows] = await Promise.all([
      fetchTagLabelMap([...new Set(ancestorPathIds.flat())]),
      fetchTagLabels(directChildrenRaw),
      descendants.length > 0
        ? db.execute(sql`
            SELECT count(*)::int AS cnt
            FROM ${tags} t
            INNER JOIN ${zhtags} z ON z.id = t.id
            WHERE t.id = ANY(${sql.param(descendants.map((r) => r.id))}::text[])
          `)
        : Promise.resolve([{ cnt: 0 }]),
    ])
    const descendantCount = Number(
      (descendantCountRows[0] as { cnt?: number } | undefined)?.cnt ?? 0,
    )

    const labelOf = (id: string) =>
      labelMap.get(id) ?? { id, name: null, zht_name: null }
    // 每条路径直接渲染成一行面包屑（根 → … → 直接父级）
    const ancestorPaths = ancestorPathIds.map((path) => path.map(labelOf))
    // 兼容字段：扁平祖先集合（不区分分支），保持旧的「最短距离降序」语义。
    // 这里走 fetchTagLabels（innerJoin zhtags），未本地化的祖先会被过滤掉；
    // 同样过滤，避免旧调用方拿到必然 404 的节点。未本地化的祖先只出现在
    // ancestorPaths 里（那里必须保留，否则链路会断），由前端渲染成不可点击文本。
    const depthOf = new Map<string, number>()
    for (const path of ancestorPathIds) {
      path.forEach((id, index) => {
        const depth = path.length - index
        const prev = depthOf.get(id)
        if (prev === undefined || depth < prev) depthOf.set(id, depth)
      })
    }
    const ancestors = [...depthOf.keys()]
      .filter((id) => Boolean(labelMap.get(id)?.zht_name))
      .map((id) => ({ ...labelOf(id), depth: depthOf.get(id) ?? 0 }))
      .sort((a, b) => b.depth - a.depth || a.id.localeCompare(b.id))

    // 直接子标签（深度=1）用于页面折叠展示；全部后代仅用于计数参考。
    // 两者不能混用：g360「其他要素」有 430 个后代，但直接子标签只有 94 个。
    const result = {
      ...structuredClone(items),
      // VNDB 原文含 BBCode 标记，展示前清理；本地化描述保持原样
      description: items.description
        ? stripVndbMarkup(items.description)
        : items.description,
      ancestors,
      ancestorPaths,
      children: directChildren,
      descendantCount,
    }
    return result
  },
  async tagGames({
    tagId,
    pageSize,
    pageIndex,
    includeChildren = false,
  }: TagsModel.tagGames) {
    const offset = pageIndex * pageSize

    // includeChildren 对齐 VNDB `tag` 过滤器的语义：命中该标签或任意后代标签。
    // 不开启时等价于 VNDB 的 `dtag`（仅直接标注）。
    //
    // 两条路径都在单条 SQL 里用 COUNT(*) OVER() 同时取当页 vid 与总数：
    //   - includeChildren=true：读迁移 0037 的 galrc_tag_vid_pairs（标签子树覆盖表，
    //     触发器增量维护），按 (tag, vid DESC) 索引取页，不再运行时扫 tags_vn 去重；
    //   - includeChildren=false：tags_vn 按 tag 索引直接取直接标注行（量小，毫秒级）。
    // 重字段（titles/images/other_datas）只对当页组装。
    const rows = includeChildren
      ? ((await db.execute(sql`
          SELECT vid, COUNT(*) OVER()::int AS total_count
          FROM galrc_tag_vid_pairs
          WHERE tag = ${tagId}
          ORDER BY vid DESC
          LIMIT ${pageSize} OFFSET ${offset}
        `)) as Array<{ vid?: string | null; total_count?: number | string }>)
      : ((await db.execute(sql`
          SELECT m.vid AS vid, COUNT(*) OVER()::int AS total_count
          FROM (
            SELECT DISTINCT ${tagsVn.vid} AS vid
            FROM ${tagsVn}
            WHERE ${tagsVn.tag} = ${tagId}
          ) m
          WHERE EXISTS (SELECT 1 FROM ${alistb} a WHERE a.vid = m.vid)
          ORDER BY m.vid DESC
          LIMIT ${pageSize} OFFSET ${offset}
        `)) as Array<{ vid?: string | null; total_count?: number | string }>)
    const pageIds = rows
      .map((row) => row.vid)
      .filter((id): id is string => typeof id === 'string')
    let totalCount = rows[0] ? Number(rows[0].total_count ?? 0) : 0
    // 越界页：OFFSET 超出结果集时窗口函数随空结果一起消失，只补这一次纯计数。
    if (rows.length === 0 && offset > 0) {
      const countRows = (await db.execute(
        includeChildren
          ? sql`SELECT count(*)::int AS cnt FROM galrc_tag_vid_pairs WHERE tag = ${tagId}`
          : sql`
              SELECT count(*)::int AS cnt
              FROM ${alistb} a
              WHERE a.vid IN (
                SELECT tv.vid FROM ${tagsVn} tv WHERE tv.tag = ${tagId}
              )
            `,
      )) as Array<{ cnt?: number }>
      totalCount = Number(countRows[0]?.cnt ?? 0)
    }
    const hydrated =
      pageIds.length === 0
        ? []
        : await db
            .select({
              id: vn.id,
              olang: vn.olang,
              titles: sql<
                Array<{
                  lang: string | null
                  official: boolean | null
                  title: string | null
                  latin: string | null
                }>
              >`COALESCE(
                (SELECT json_agg(row_to_json(vnt.*)) FROM ${vnTitles} vnt WHERE vnt.id = ${vn.id}),
                '[]'::json
              )`,
              images: sql<{
                id: string
                height: number | null
                width: number | null
                c_sexual_avg: number | null
                url: string | null
                thumbhash?: string | null
                imageUrl?: string | null
              } | null>`(SELECT row_to_json(img.*)
                FROM (SELECT id, height, width, c_sexual_avg, url FROM ${images} img WHERE img.id = ${vn.cImage}) img
              )`,
              other: alistb.other,
              other_datas: sql`(SELECT row_to_json(od.*)
                FROM (
                  SELECT o.*, ${alistb.other} AS other,
                    COALESCE(
                      (SELECT json_agg(row_to_json(om_sub.*))
                       FROM (
                         SELECT om.*,
                           (SELECT row_to_json(m.*) FROM ${media} m WHERE m.hash = om.media_hash) AS media
                         FROM ${otherMedia} om WHERE om.other_id = o.id
                       ) om_sub
                      ), '[]'::json
                    ) AS other_media
                  FROM ${others} o WHERE o.id = ${alistb.other}
                ) od
              )`,
            })
            .from(vn)
            .innerJoin(alistb, eq(alistb.vid, vn.id))
            .where(inArray(vn.id, pageIds))

    // 排序由 pageIds 决定（IN 查询不保证顺序）：按 pageIds 顺序回填。
    const hydratedById = new Map(hydrated.map((item) => [item.id, item]))
    const items = pageIds
      .map((id) => hydratedById.get(id))
      .filter((item): item is NonNullable<typeof item> => !!item)

    const kungalRows =
      items.length > 0
        ? await db
            .select({
              vndbId: kungalWorks.vndbId,
              coverUrl: kungalWorks.coverUrl,
              coverWidth: kungalWorks.coverWidth,
              coverHeight: kungalWorks.coverHeight,
              coverThumbhash: kungalWorks.coverThumbhash,
            })
            .from(kungalWorks)
            .where(
              inArray(
                kungalWorks.vndbId,
                items.map((item) => item.id),
              ),
            )
        : []
    const kungalMap = new Map(kungalRows.map((row) => [row.vndbId, row]))

    // Transform image URLs: replace VNDB host with configured CDN
    for (const item of items) {
      const img = item.images as Record<string, unknown> | null
      const kungal = kungalMap.get(item.id)
      if (
        shouldUseKungalCover(
          {
            url: kungal?.coverUrl,
            width: kungal?.coverWidth,
            height: kungal?.coverHeight,
          },
          Boolean(img?.id || img?.url),
        )
      ) {
        ;(item as any).images = {
          ...(img ?? { c_sexual_avg: 0 }),
          id: null,
          url: kungal?.coverUrl,
          imageUrl: kungal?.coverUrl,
          width: kungal?.coverWidth,
          height: kungal?.coverHeight,
          thumbhash: kungal?.coverThumbhash,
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
    const totalPages = Math.ceil(totalCount / pageSize)

    return {
      items,
      currentPage: pageIndex,
      totalPages,
      totalCount,
    }
  },
  async tagAllGet({ pageSize, pageIndex, keyword, id }: TagsModel.tagAll) {
    const offset = pageIndex * pageSize

    // 构建 keyword 与 id 的组合条件，用于两个查询复用
    const keywordConditions: SQL[] = []
    if (keyword) {
      // or() with 3 valid conditions never returns undefined
      keywordConditions.push(
        or(
          like(zhtags.name, `%${keyword}%`),
          like(zhtags.alias, `%${keyword}%`),
          like(zhtags.description, `%${keyword}%`),
        )!,
      )
    }
    if (id) {
      keywordConditions.push(like(tags.id, `%${id}%`))
    }
    const combinedFilter: SQL | undefined =
      keywordConditions.length > 0
        ? keywordConditions.length === 1
          ? keywordConditions[0]
          : and(...keywordConditions)
        : undefined

    // 1. 查询分页数据（单次 .where() 调用）
    const dataQuery = db
      .select({
        id: tags.id,
        zh_name: zhtags.name,
        zh_description: zhtags.description,
        zh_alias: zhtags.alias,
        exhibition: zhtags.exhibition,
      })
      .from(tags)
      .innerJoin(zhtags, eq(tags.id, zhtags.id))

    const data = await (combinedFilter
      ? dataQuery.where(combinedFilter)
      : dataQuery
    )
      .orderBy(asc(tags.id))
      .limit(pageSize)
      .offset(offset)

    // 2. 查询总数（与 data 查询使用相同过滤条件）
    const countQuery = db
      .select({ count: count() })
      .from(tags)
      .innerJoin(zhtags, eq(tags.id, zhtags.id))

    const totalCountResult = await (combinedFilter
      ? countQuery.where(combinedFilter)
      : countQuery
    ).then((r) => r[0])

    const totalCount = Number(totalCountResult?.count || 0)
    const totalPages = Math.ceil(totalCount / pageSize)

    return {
      items: data,
      currentPage: pageIndex,
      totalPages,
      totalCount,
    }
  },
  /**
   * 标签库 hub：按 VNDB 标签树的五个顶层主题平铺，每类给出预览标签。
   *
   * 分类直接对应 VNDB 的 5 个 meta 根标签，一一映射、互斥无重叠：
   *   g20 Character → 角色与关系      g1  Theme  → 题材与世界观
   *   g24 Plot      → 剧情与情节      g22 Setting→ 世界观与舞台
   *   g674 Style    → 玩法与风格
   *
   * 刻意不照搬参考站（dg.zi0.in/tags）的「成人内容」分类：VNDB 的 cat 是内容
   * 分级轴而非主题轴，与标签树大量交叉（g1 Theme 下有 608 个 cat=ero 标签）。
   * 若按 ero 单独分组，就得让同一个标签同时出现在两个分类里。
   * 分类归属由 tags_relations 的祖先关系推导，因此依赖层级同步已跑过。
   *
   * 完整分类树来自 getTagGroups()，这里只做预览截断。
   * 「每个分类下还有多少标签」由 tagCount 诚实给出，前端的「查看全部」
   * 走 tagGroup() 拿未截断的全量列表。
   *
   * sort + order 在切片之前生效，前端的「依据（收录数 / 总浏览量 / 本周 /
   * 本月 / 名称）」与「方向（倒序 / 正序）」两个筛选因此拿到的是真正的前
   * N 名，而不是在某一批预览里二次排序。
   */
  async tagHub(
    {
      group,
      limit = 24,
      sort = 'count',
      order = 'desc',
    }: TagsModel.tagHub = {} as TagsModel.tagHub,
  ) {
    const { groups } = await getTagGroups()
    const categories = groups
      .filter((g) => !group || g.key === group)
      .map((g) => ({
        key: g.key,
        name: g.name,
        slug: g.slug,
        description: g.description,
        sortOrder: g.sortOrder,
        tagCount: g.tags.length,
        previewTags: sortTagItems(g.tags, sort, order).slice(0, limit),
      }))

    return { categories }
  },
  /**
   * 标签库分类页：某一分类下的**全部**标签（不截断）。
   *
   * hub 的 previewTags 只给前 N 条，limit 上限 500 —— 而单个分类实测可超
   * 1000 个标签，所以「查看全部」必须走这个接口。分类不存在（例如层级未
   * 同步时访问 cont 之外的降级分类）时返回 category: null，由页面兜底。
   */
  async tagGroup({ group }: TagsModel.tagGroup) {
    const { groups } = await getTagGroups()
    const found = groups.find((g) => g.key === group)
    if (!found) return { category: null }
    return {
      category: {
        key: found.key,
        name: found.name,
        slug: found.slug,
        description: found.description,
        sortOrder: found.sortOrder,
        tagCount: found.tags.length,
        tags: found.tags,
      },
    }
  },
  async tagCategories(): Promise<
    Record<
      string,
      Array<{ id: string; name: string; vnCount: number; views: number }>
    >
  > {
    // 与详情页口径一致：仅展示已本地化（zhtags 存在）的标签，避免点进去 404
    // vnCount = 站内收录（alistb 存在）的关联游戏数，与标签详情页列表口径一致
    // views = 累计 tag_view 浏览量（供排序）
    const [rows, countMap, viewMap] = await Promise.all([
      db
        .select({
          id: tags.id,
          cat: tags.cat,
          name: zhtags.name,
        })
        .from(tags)
        .innerJoin(zhtags, eq(zhtags.id, tags.id)),
      // 与 tagHub / tagGroup 共用同一段聚合 SQL
      getTagGameCountMap(),
      getTagViewCountMap(),
    ])

    const grouped: Record<
      string,
      Array<{ id: string; name: string; vnCount: number; views: number }>
    > = {
      cont: [],
      ero: [],
      tech: [],
    }
    for (const r of rows) {
      const list = grouped[r.cat ?? ''] ?? grouped.cont
      list.push({
        id: r.id,
        name: r.name || r.id,
        vnCount: countMap.get(r.id) ?? 0,
        views: viewMap.get(r.id) ?? 0,
      })
    }
    for (const list of Object.values(grouped)) {
      list.sort((a, b) => zhCollator.compare(a.name, b.name))
    }

    return grouped
  },
  async tagEdit({
    zh_name,
    exhibition,
    zh_alias,
    zh_description,
    id,
  }: TagsModel.tagEdit) {
    try {
      await db
        .update(zhtags)
        .set({
          name: zh_name,
          exhibition,
          alias: zh_alias,
          description: zh_description,
        })
        .where(eq(zhtags.id, id))
      await purgeTagPages(String(id))
      return true
    } catch {
      return false
    }
  },

  async tagFileAdd({ file }: TagsModel.tagFileAdd) {
    const text = await file.text()
    const datas = JSON.parse(text)
    const datass = datas.map(
      (item: {
        id: number
        name: string
        exhibition: boolean
        alias: string
        description: string
      }) => ({
        id: item.id,
        name: item.name,
        exhibition: item.exhibition,
        alias: item.alias,
        description: item.description,
      }),
    )

    // 分批 upsert：一次 3015 行会超出 Postgres 参数上限（单列 65535，
    // 但这里每行 4 列仍受 statement 体积与参数总数约束，分批更稳）。
    // set 里必须用 incoming（EXCLUDED 语义），写成 zhtags.xxx 会自赋值成空操作。
    const BATCH = 500
    for (let i = 0; i < datass.length; i += BATCH) {
      await db
        .insert(zhtags)
        .values(datass.slice(i, i + BATCH))
        .onConflictDoUpdate({
          target: zhtags.id,
          set: {
            name: sql`excluded.name`,
            exhibition: sql`excluded.exhibition`,
            alias: sql`excluded.alias`,
            description: sql`excluded.description`,
          },
        })
    }

    await purgeByTags(['page-tags'])
    return true
  },
  async tagAllFileDwn() {
    const datas = await db
      .select({
        id: zhtags.id,
        name: zhtags.name,
        exhibition: zhtags.exhibition,
        alias: zhtags.alias,
        description: zhtags.description,
      })
      .from(zhtags)
    return datas
  },
}
