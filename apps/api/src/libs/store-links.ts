/**
 * 「正版购买 / 官方页面」链接：把 kungal 的 refs 锚点表映射成可点击的商店链接。
 *
 * 数据来源：`galrc_kungal_works.refs`（jsonb，`[{ source, external_id }]`，由
 * kungal 同步落库；source 可能是 vndb / bangumi / dlsite / steam / dmm / getchu /
 * erogamescape / curated / howlongtobeat / official_site / web …）。这里只认
 * 「能买到正版」与「官方页面」两类来源，其余（如 vndb、bangumi、erogamescape、
 * curated 等纯目录锚点）一律忽略。
 *
 * 契约：没有可用链接就返回空数组（永不返回 null），前端据此隐藏「正版购买」入口；
 * 返回的顺序固定（dlsite → steam → dmm → getchu → official_site → web），每个来源
 * 只取第一条命中项，url 必须是 http/https 绝对地址，否则丢弃。
 *
 * 本文件刻意不 import 任何东西（不引 drizzle、不引 kungal-api/normalize）：它同时被
 * API 服务层与前端 type-only 引用，保持零运行时依赖。
 */

/** 一条「正版购买 / 官方页面」链接。 */
export interface StoreLink {
  /** 规范化后的 refs source（小写，如 `dlsite`）。 */
  source: string
  /** 展示用中文/品牌名（DLsite、Steam、FANZA、Getchu、官方网站、相关页面）。 */
  label: string
  /** http/https 绝对地址。 */
  url: string
}

/** refs 行：跨源精确锚点。 */
interface ParsedRef {
  source: string
  externalId: string
}

/** 历史库里的 refs 是「jsonb 里装 JSON 字符串」（双编码），先解一层。 */
function unwrapJson(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

/**
 * 容错解析 refs：接受真正的 jsonb 数组与双编码 JSON 字符串，解析失败/形状不符
 * 一律返回空数组；每项 source 去空格转小写、external_id 去空格，缺任一则跳过。
 */
function parseRefs(value: unknown): ParsedRef[] {
  const raw = unwrapJson(value)
  if (!Array.isArray(raw)) return []
  const out: ParsedRef[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const source = String((entry as { source?: unknown }).source ?? '')
      .trim()
      .toLowerCase()
    const externalId = String(
      (entry as { external_id?: unknown }).external_id ?? '',
    ).trim()
    if (!source || !externalId) continue
    out.push({ source, externalId })
  }
  return out
}

/** 只接受 http/https 绝对地址，返回原串（不做归一化，保留录入时的写法）。 */
function httpUrl(value: string): string | null {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' ? value : null
  } catch {
    return null
  }
}

/** DLsite 作品编号：两位字母 + 至少 6 位数字（RJ / VJ / BJ / RE …）。 */
const DLSITE_ID = /^([A-Za-z]{2})(\d{6,})$/
/** 纯数字商品号（Steam app id / Getchu 商品号）。 */
const NUMERIC_ID = /^\d{3,}$/

/**
 * DMM / FANZA 的三种 cid 家族（库里的 2.7k 条 dmm refs 全部落在这三类里）：
 * - `d_NNNNNN`：DL 同人（dc/doujin）；
 * - `brand_NNNN`、`brand_NNNNpack`：DL 版 PC 游戏（dlsoft）；
 * - `NNNNaaNNNN`、`NNNNaaNNNNp`：旧编号的 PC 游戏通贩（mono/pcgame）。
 * 其余形态（`h_...` 是动画 DVD、带 `_t`/`_2` 后缀的变体等）一律不出链接：
 * 宁可少一个入口，也不要把用户送到 404 或另一个商品页。
 */
const DMM_DOUJIN = /^d_\d+$/
const DMM_DLSOFT = /^[a-z][a-z0-9]*_\d+[a-z]*$/i
const DMM_MONO = /^\d+[a-z]+\d+[a-z]?$/i

/** dlsite 前缀 → 站点：VJ 是 Pro（美少女ゲーム），BJ 是 Books，其余（RJ 等）Maniax。 */
function dlsiteService(prefix: string): string {
  if (prefix === 'VJ') return 'pro'
  if (prefix === 'BJ') return 'books'
  return 'maniax'
}

/**
 * dlsite 商品 ID → 作品页。
 *
 * kungal 侧的 `RE` 编号与 `RJ` 同号并存（库中 99 个 RE 里有 97 个同作品的 RJ
 * 同时存在，且 RJ 页面能打开对应作品）：DLsite 只认 RJ，故这里换成 RJ 再拼。
 *
 * 返回的是站方（DLsite）提供的带追踪参数的推广链接：
 * `https://www.dlsite.com/<service>/dlaf/=/t/s/link/work/aid/galzy/id/<ID>.html`
 * 用户点击后会先在 DLsite 侧落一次跳转/追踪（aid=galzy），再到商品页。
 */
function dlsiteUrl(externalId: string): string | null {
  const match = DLSITE_ID.exec(externalId)
  if (!match) return null
  const prefix = match[1].toUpperCase()
  const code = prefix === 'RE' ? `RJ${match[2]}` : `${prefix}${match[2]}`
  return `https://www.dlsite.com/${dlsiteService(prefix)}/dlaf/=/t/s/link/work/aid/galzy/id/${encodeURIComponent(code)}.html`
}

/** dmm cid → FANZA 商品页（按 cid 家族分流，见上面三个正则的注释）。 */
function dmmUrl(externalId: string): string | null {
  if (DMM_DOUJIN.test(externalId)) {
    return `https://www.dmm.co.jp/dc/doujin/-/detail/=/cid=${externalId}/`
  }
  if (DMM_DLSOFT.test(externalId)) {
    return `https://dlsoft.dmm.co.jp/detail/${externalId}/`
  }
  if (DMM_MONO.test(externalId)) {
    return `https://www.dmm.co.jp/mono/pcgame/-/detail/=/cid=${externalId}/`
  }
  return null
}

/** 来源规则：顺序即输出顺序。 */
const RULES: Array<{
  source: string
  label: string
  toUrl: (externalId: string) => string | null
}> = [
  {
    source: 'dlsite',
    label: 'DLsite',
    toUrl: dlsiteUrl,
  },
  {
    source: 'steam',
    label: 'Steam',
    toUrl: (externalId) =>
      NUMERIC_ID.test(externalId)
        ? `https://store.steampowered.com/app/${externalId}/`
        : null,
  },
  {
    source: 'dmm',
    label: 'FANZA',
    toUrl: dmmUrl,
  },
  {
    source: 'getchu',
    label: 'Getchu',
    toUrl: (externalId) =>
      NUMERIC_ID.test(externalId)
        ? `https://www.getchu.com/soft.phtml?id=${externalId}`
        : null,
  },
  {
    source: 'official_site',
    label: '官方网站',
    toUrl: (externalId) => httpUrl(externalId),
  },
  {
    source: 'web',
    label: '相关页面',
    toUrl: (externalId) => httpUrl(externalId),
  },
]

/**
 * refs → 正版购买链接（按固定来源顺序，每来源最多一条）。
 *
 * 入参是 `galrc_kungal_works.refs` 原值（可能是 null / 数组 / 双编码字符串）；
 * 无可用链接时返回 `[]`，调用方直接把它放进响应，前端空数组即隐藏入口。
 */
export function storeLinksFromRefs(refs: unknown): StoreLink[] {
  const parsed = parseRefs(refs)
  if (parsed.length === 0) return []

  // 同一来源可能有多个 ID（getchu 常一次给 2~3 个、dmm 常有多个版本），
  // 按 kungal 侧顺序保留全部候选，再由规则取第一条「能拼出链接」的。
  const idsBySource = new Map<string, string[]>()
  for (const ref of parsed) {
    const ids = idsBySource.get(ref.source)
    if (ids) {
      ids.push(ref.externalId)
    } else {
      idsBySource.set(ref.source, [ref.externalId])
    }
  }

  const links: StoreLink[] = []
  const seen = new Set<string>()
  for (const rule of RULES) {
    const ids = idsBySource.get(rule.source)
    if (!ids) continue
    for (const externalId of ids) {
      const candidate = rule.toUrl(externalId)
      if (!candidate) continue
      const url = httpUrl(candidate)
      if (!url || seen.has(url)) continue
      seen.add(url)
      links.push({ source: rule.source, label: rule.label, url })
      // 每个来源只出第一条可用链接：菜单里同一商店出现两行没有意义
      break
    }
  }
  return links
}
