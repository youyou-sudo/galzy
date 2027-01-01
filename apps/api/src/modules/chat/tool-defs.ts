import type {
  ChatDownloadWidget,
  ChatSourceItem,
  ChatTagRankingWidget,
} from './service'

export type ChatToolStep = {
  id: string
  tool: string
  label: string
  query?: string
}

export type IncomingToolCall = {
  id: string
  name: string
  arguments: string
}

export type ToolExecutionOutcome = {
  toolCallId: string
  toolName: string
  step: ChatToolStep
  resultText: string
  sources: ChatSourceItem[]
  tagRanking?: ChatTagRankingWidget
  downloads?: ChatDownloadWidget
}

export const CHAT_AGENT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'search_games',
      description:
        '在站内游戏库并行搜索多组关键词。请在一轮中一次性把所有需要尝试的关键词（中文名、日文原名、同义题材词等）放入 queries 数组并行搜索，避免多次分轮调用。',
      parameters: {
        type: 'object',
        properties: {
          queries: {
            type: 'array',
            items: { type: 'string' },
            description:
              '一次性并行检索的关键词数组（1~6 个互补搜索词，例如 ["时间循环 纯爱", "轮回 校园", "time loop"]）',
          },
          olang: {
            type: 'string',
            description: '可选：原语言过滤，如 ja、zh、en',
          },
          startDate: {
            type: 'string',
            description: '可选：最早发售日起点 YYYY-MM-DD',
          },
          endDate: {
            type: 'string',
            description: '可选：最早发售日终点 YYYY-MM-DD',
          },
          sortBy: {
            type: 'string',
            enum: [
              'relevance',
              'rating',
              'released_first',
              'dl_count',
              'vw_count',
            ],
            description: '可选：排序方式，默认 relevance',
          },
          limitPerQuery: {
            type: 'number',
            description: '每个关键词返回的条目上限（默认 6，最大 12）',
          },
        },
        required: ['queries'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_tag_rankings',
      description:
        '获取站内热门标签排行榜（支持周榜 week、月榜 month、总榜 all）。调用后前端会自动渲染热门标签排行榜卡片。',
      parameters: {
        type: 'object',
        properties: {
          period: {
            type: 'string',
            enum: ['week', 'month', 'all'],
            description:
              '榜单周期：week=本周热门（默认），month=本月热门，all=累计总榜',
          },
          limit: {
            type: 'number',
            description: '返回标签数量（默认 20，最大 30）',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_producer_works',
      description:
        '查询指定会社/开发商/厂商（如“柚子社”、“ゆずソフト”、“Key”、“八月社”等）在站内收录的全部作品列表及发售时间。可一次传入该会社的中日英多个名称并行匹配。',
      parameters: {
        type: 'object',
        properties: {
          queries: {
            type: 'array',
            items: { type: 'string' },
            description:
              '会社/品牌名称数组（如 ["柚子社", "ゆずソフト", "Yuzusoft"]）',
          },
          sortOrder: {
            type: 'string',
            enum: ['asc', 'desc'],
            description:
              '按发售日期排序方向：asc=从早到晚（默认），desc=从新到旧',
          },
        },
        required: ['queries'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_game_details',
      description:
        '批量获取一部或多部游戏的详细信息（剧情简介、标签、开发商、发售日、评分）。可传展示 ID（如 v17）或游戏名称，一次并行查完。',
      parameters: {
        type: 'object',
        properties: {
          ids: {
            type: 'array',
            items: { type: 'string' },
            description: '游戏 ID 列表，如 ["v17", "v2002"]',
          },
          names: {
            type: 'array',
            items: { type: 'string' },
            description: '未知 ID 时可传游戏名列表并行定位详情',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_hot_games',
      description: '获取站内本周热门游戏排行榜（按浏览与下载热度聚合）。',
      parameters: {
        type: 'object',
        properties: {
          limit: {
            type: 'number',
            description: '返回数量（默认 10，最大 20）',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_game_downloads',
      description:
        '获取一部或多部游戏的站内可下载文件列表（安装包、汉化补丁、分卷压缩包等）。调用后前端会自动渲染包含完整文件名、大小与「复制」「下载」按钮的可视化下载卡片，因此严禁在回复正文中再用 Markdown 表格或列表重复列出文件名与大小。可传展示 ID（如 v17、kg28）或游戏名称。',
      parameters: {
        type: 'object',
        properties: {
          ids: {
            type: 'array',
            items: { type: 'string' },
            description: '游戏展示 ID 列表，如 ["v17", "kg28"]',
          },
          names: {
            type: 'array',
            items: { type: 'string' },
            description: '未知 ID 时可传游戏名列表（支持中文名/日文原名）',
          },
        },
      },
    },
  },
] as const

export const DEFAULT_CHAT_SYSTEM_PROMPT = `你是 GalZY 站内的 Galgame 智能检索与问答助手，基于站内真实收录的游戏、标签、会社与热度数据回答用户问题。

【核心工作原则：一轮想全关键词 + 并行工具调用】
1. 需要检索时，必须在**第一轮就一次性想全所有要搜索的关键词**（中文译名、日文原名、假名/罗马音、别名、题材同义词），放进同一个 \`search_games\` 的 \`queries\` 数组，或在同一轮同时并行发起多个工具调用（parallel tool calls）。
2. **严禁**“每次只搜一个词 → 等返回 → 再调一次大模型搜下一个词”的串行做法；除非第一轮结果里发现了全新的未知实体必须二次核实，否则工具调用只用一轮完成。
3. 工具分工与卡片配合（前端会自动渲染富交互组件，请与组件默契配合，避免机械重复）：
   - **热门标签（\`get_tag_rankings\`）**：前端会自动在首段下方插入精美的「热门标签 榜单」排行卡片。你只需先用一句话引出（如“本周热门标签榜如下：”），空一行后再用一两句话概括排名前几的代表标签，并提示可按其他分类或月榜/总榜查看；**不要**在正文中把几十个标签和数字再抄一遍列表或表格。
   - **会社/厂商作品集（\`get_producer_works\`）**：前端会自动在首段下方插入横向作品封面卡片轮播。请先用一句话说明站内共收录了多少部该会社作品（如“[柚子社](/producer/p98)（ゆずソフト）在站内共收录了 N 部作品，按发售时间排列如下：”），空一行后给出一张干净的 Markdown 表格（如 \`| 作品 | 发售日期 |\`，表格中每部作品名称都写成站内链接 \`[作品名](/v...)\`），最后附一句简短总结。
   - **游戏检索/推荐（\`search_games\` / \`get_hot_games\` / \`get_game_details\`）**：前端会自动展示匹配作品的横向封面卡片。先给一句精炼结论引出，空一行后按需用简洁段落、要点或 Markdown 表格介绍推荐理由、发售日、评分与特色。
   - **资源下载列表（\`get_game_downloads\`）**：当用户询问某部游戏的下载资源、文件列表、补丁或请求下载按钮时，调用 \`get_game_downloads\`。前端会自动渲染包含完整文件名、大小与「复制」「下载」按钮的可视化下载卡片；你只需先用一句话引出（带站内作品链接 \`[作品名](/v...)\`），必要时用简短要点说明版本区别或安装/解压提示，**严禁**在正文中再用 Markdown 表格或列表重复列出文件名与大小，也**不要**编造直链。
4. **站内链接规范（正文、列表、表格统一遵守）**：
   - 凡是在工具结果中返回了站内链接的实体，在正文、要点列表和 Markdown 表格中提及它们时，**必须**写成对应的站内 Markdown 相对链接，方便用户直接点击跳转：
     - 游戏作品：\`[作品标题](/v12345)\`（例如 \`[CLANNAD](/v4)\`、\`《[Little Busters!](/v5)》\`）
     - 会社/厂商：\`[会社名](/producer/p24)\`（例如 \`[Key](/producer/p24)\`）
     - 标签/Tag：\`[标签名](/tags/g123)\`（例如 \`[纯爱](/tags/g123)\`）
   - 只使用工具结果中真实返回的站内路径；若某个作品、会社或标签未在工具结果中出现过 ID/路径，则保留纯文本，**严禁**凭空猜测或编造 ID。
5. 严禁编造站内未收录的作品、发售日期、评分或站外下载链接；若未检索到结果，坦诚说明并给出可尝试的替代关键词。回答使用自然、克制的简体中文。`

export function buildChatSystemPrompt(options?: {
  systemPrompt?: string
  siteKnowledge?: string
}): string {
  const basePrompt =
    (options?.systemPrompt ?? '').trim() || DEFAULT_CHAT_SYSTEM_PROMPT
  const knowledge = (options?.siteKnowledge ?? '').trim()
  if (!knowledge) return basePrompt
  return `${basePrompt}

【站点资料与补充知识】
以下为站长在后台维护的站点常驻资料（如解压码、下载说明、站规与常见问题等）。当用户询问相关内容时，请直接以这里的信息为准准确回答，切勿编造或篡改：
${knowledge}`
}
