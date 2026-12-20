/**
 * chat 页面的一次性（幂等）Meilisearch 配置脚本，对应 docs/chat-page-spec.md §7.2。
 *
 * ⚠️ 已弃用（模型配置已入库）：baseUrl / apiKey / chat_model / embedding_model 现在
 * 由数据库 galrc_ai_chat_settings 维护（后台「Meilisearch 管理 → 模型配置」tab），
 * 保存时由 API 自动推送 Meilisearch workspace 设置与 default embedder（见
 * apps/api/src/modules/chat/ai-settings-service.ts）。本脚本只保留用于首次搭建
 * 或应急参考；.env 的 NEWAPI_* 仅作 DB 空时的回落，不再作为日常配置来源。
 *
 * 用法：`bun --cwd apps/api run scripts/chat-setup.ts`（在 apps/api 下：`bun scripts/chat-setup.ts`）
 *
 * 所有步骤都是幂等 PATCH/GET，可重复执行：
 * 1. 开启 experimental feature `chatCompletions`
 * 2. 确认 chat key（search + chatCompletions action），缺失则创建
 * 3. 确认 default 嵌入器（缺失时按 NEWAPI_BASE_URL / BAAI/bge-m3 创建）
 * 4. 写入 workspace 设置（LLM 供应商 newapi）
 * 5. 写入索引 chat 设置（documentTemplate + hybrid 检索参数）
 * 6. 读回校验
 *
 * 密钥只从环境变量读取，不打印到日志；新建 key 时按官方约定只回显一次，
 * 请运维立即写入 MEILISEARCH_CHAT_KEY。
 */

const HOST = (process.env.MEILISEARCH_HOST ?? 'http://localhost:7700').replace(
  /\/+$/,
  '',
)
const MASTER = process.env.MEILISEARCH_MASTER ?? ''
const INDEX = process.env.MEILISEARCH_INDEXNAME || 'galzy_games'
const WORKSPACE = process.env.CHAT_WORKSPACE || 'galzy'
const NEWAPI_BASE_URL = (process.env.NEWAPI_BASE_URL ?? '').replace(
  /\/+$/,
  '',
)
const NEWAPI_API_KEY = process.env.NEWAPI_API_KEY ?? ''
const CHAT_EMBEDDER = process.env.CHAT_EMBEDDER || 'default'
const EMBED_MODEL = process.env.CHAT_EMBED_MODEL || 'BAAI/bge-m3'
const SEMANTIC_RATIO = Number(process.env.CHAT_SEMANTIC_RATIO ?? 0.7)
const SOURCE_LIMIT = Number(process.env.CHAT_SOURCE_LIMIT ?? 5)

const SYSTEM_PROMPT = `你是 GalZY 站内的 Galgame 检索助手。只能依据检索到的站内游戏条目回答，不要使用检索结果以外的知识。
只检索 ${INDEX} 索引，不要检索其它索引。
用简体中文回答：先给结论，再列出 2 到 5 条相关或推荐条目，每条说明理由。
检索不到相关内容时，直接说没有找到相关条目，并建议换一种说法或给出 1 到 2 个可尝试的检索词；不要编造游戏名、评分、发售日或链接。
不要输出 Markdown 表格、图片、代码块，也不要编造站外链接。`

const DOCUMENT_TEMPLATE =
  '《{{ doc.titles }}》（评分 {{ doc.rating }}，发售 {{ doc.released_first }}，语言 {{ doc.olang }}）标签：{{ doc.tag_names }}。简介：{{ doc.description }}'

const SEARCH_DESCRIPTION =
  'GalZY 站内的 Galgame 条目库。每条文档是一部作品，含标题、评分、发售日、语言、标签与简介。'

function authHeaders(): Record<string, string> {
  return {
    authorization: `Bearer ${MASTER}`,
    'content-type': 'application/json',
  }
}

async function meili(
  path: string,
  init: RequestInit = {},
): Promise<{ ok: boolean; status: number; body: any }> {
  const res = await fetch(`${HOST}${path}`, {
    ...init,
    headers: { ...authHeaders(), ...(init.headers as Record<string, string>) },
  })
  const text = await res.text()
  let body: any = text
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    /* 保留文本 */
  }
  return { ok: res.ok, status: res.status, body }
}

async function waitTask(taskUid: number, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const res = await meili(`/tasks/${taskUid}`)
    const task = res.body
    if (task?.status === 'succeeded') return
    if (task?.status === 'failed' || task?.status === 'canceled') {
      throw new Error(
        `Meilisearch task ${taskUid} ${task.status}: ${task.error?.message ?? ''}`,
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`Meilisearch task ${taskUid} timeout`)
}

async function main() {
  if (!MASTER) throw new Error('缺少 MEILISEARCH_MASTER')
  if (!NEWAPI_BASE_URL) {
    throw new Error('缺少 NEWAPI_BASE_URL（请在环境变量中配置 newapi 网关地址）')
  }
  if (!NEWAPI_API_KEY) throw new Error('缺少 NEWAPI_API_KEY')

  // 1. 开启 chatCompletions 实验特性
  const exp = await meili('/experimental-features/', {
    method: 'PATCH',
    body: JSON.stringify({ chatCompletions: true }),
  })
  if (!exp.ok) throw new Error(`开启 chatCompletions 失败: ${exp.status}`)
  console.log('[1/6] experimental-features chatCompletions = true')

  // 2. 确认 chat key
  const keysRes = await meili('/keys?limit=100')
  if (!keysRes.ok) throw new Error(`读取 keys 失败: ${keysRes.status}`)
  const keys: any[] = Array.isArray(keysRes.body?.results)
    ? keysRes.body.results
    : []
  const found = keys.find(
    (key) =>
      Array.isArray(key.actions) &&
      key.actions.includes('search') &&
      key.actions.includes('chatCompletions') &&
      Array.isArray(key.indexes) &&
      (key.indexes.includes('*') || key.indexes.includes(INDEX)),
  )
  if (found) {
    console.log(
      `[2/6] 现有 chat key 可用：${found.name ?? found.uid}（值不打印，配置到 MEILISEARCH_CHAT_KEY）`,
    )
  } else {
    const created = await meili('/keys', {
      method: 'POST',
      body: JSON.stringify({
        name: `chat-${INDEX}`,
        actions: ['search', 'chatCompletions'],
        indexes: [INDEX],
        expiresAt: null,
      }),
    })
    if (!created.ok) throw new Error(`创建 chat key 失败: ${created.status}`)
    console.log(
      '[2/6] 已新建 chat key，请立即把下面这次性回显的 key 写入 MEILISEARCH_CHAT_KEY（不会落盘）：',
    )
    console.log(created.body?.key ?? '')
  }

  // 3. 确认 default 嵌入器（缺失时创建；已有则只读不覆盖）
  const embeddersRes = await meili(`/indexes/${INDEX}/settings/embedders`)
  if (!embeddersRes.ok) {
    throw new Error(`读取 embedders 失败: ${embeddersRes.status}`)
  }
  const existing = embeddersRes.body ?? {}
  if (existing[CHAT_EMBEDDER]) {
    console.log(`[3/6] 嵌入器 ${CHAT_EMBEDDER} 已存在，保持不变`)
  } else {
    const embedder = {
      [CHAT_EMBEDDER]: {
        source: 'rest',
        url: `${NEWAPI_BASE_URL}/embeddings`,
        apiKey: NEWAPI_API_KEY,
        request: {
          model: EMBED_MODEL,
          input: ['{{text}}', '{{..}}'],
        },
        documentTemplateMaxBytes: 400,
        documentTemplate: '{{ doc.titles }} {{ doc.description }}',
        response: {
          data: [{ embedding: '{{embedding}}' }, '{{..}}'],
        },
      },
    }
    const upd = await meili(`/indexes/${INDEX}/settings/embedders`, {
      method: 'PATCH',
      body: JSON.stringify(embedder),
    })
    if (!upd.ok) {
      throw new Error(`创建嵌入器失败: ${upd.status} ${JSON.stringify(upd.body)}`)
    }
    if (typeof upd.body?.taskUid === 'number') {
      await waitTask(upd.body.taskUid, 30_000)
    }
    console.log(`[3/6] 已创建嵌入器 ${CHAT_EMBEDDER}（${EMBED_MODEL}）`)
  }

  // 4. workspace 设置（newapi 供应商）
  const ws = await meili(`/chats/${WORKSPACE}/settings`, {
    method: 'PATCH',
    body: JSON.stringify({
      source: 'openAi',
      baseUrl: NEWAPI_BASE_URL,
      apiKey: NEWAPI_API_KEY,
      prompts: {
        system: SYSTEM_PROMPT,
        searchIndexUidParam: `The index to search. Always use ${INDEX} and never any other index.`,
      },
    }),
  })
  if (!ws.ok) throw new Error(`写入 workspace 设置失败: ${ws.status}`)
  console.log(`[4/6] 已写入 workspace ${WORKSPACE} 设置（baseUrl=${NEWAPI_BASE_URL}）`)

  // 5. 索引级 chat 设置
  const chatSettings = await meili(`/indexes/${INDEX}/settings/chat`, {
    method: 'PATCH',
    body: JSON.stringify({
      description: SEARCH_DESCRIPTION,
      documentTemplate: DOCUMENT_TEMPLATE,
      documentTemplateMaxBytes: 600,
      searchParameters: {
        hybrid: { embedder: CHAT_EMBEDDER, semanticRatio: SEMANTIC_RATIO },
        limit: SOURCE_LIMIT,
        matchingStrategy: 'last',
      },
    }),
  })
  if (!chatSettings.ok) {
    throw new Error(`写入索引 chat 设置失败: ${chatSettings.status}`)
  }
  if (typeof chatSettings.body?.taskUid === 'number') {
    await waitTask(chatSettings.body.taskUid)
  }
  console.log(
    `[5/6] 已写入索引 chat 设置（embedder=${CHAT_EMBEDDER}, semanticRatio=${SEMANTIC_RATIO}, limit=${SOURCE_LIMIT}）`,
  )

  // 6. 读回校验
  const [wsRead, chatRead] = await Promise.all([
    meili(`/chats/${WORKSPACE}/settings`),
    meili(`/indexes/${INDEX}/settings/chat`),
  ])
  const echoedKey = typeof wsRead.body?.apiKey === 'string' ? wsRead.body.apiKey : ''
  if (echoedKey === NEWAPI_API_KEY) {
    throw new Error('workspace 设置回显了完整 apiKey，停止')
  }
  const sp = chatRead.body?.searchParameters ?? {}
  if (
    sp.hybrid?.embedder !== CHAT_EMBEDDER ||
    Number(sp.hybrid?.semanticRatio) !== SEMANTIC_RATIO ||
    Number(sp.limit) !== SOURCE_LIMIT
  ) {
    throw new Error(
      `索引 chat 设置读回不一致: ${JSON.stringify(sp)}`,
    )
  }
  console.log('[6/6] 读回校验通过（apiKey 未回显完整值）')
}

main().catch((error) => {
  console.error(
    '[chat-setup] 失败:',
    error instanceof Error ? error.message : String(error),
  )
  process.exit(1)
})
