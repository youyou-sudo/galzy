# chat 页面详细规格：Meilisearch 对话式搜索 + newapi 模型

| 项 | 值 |
|---|---|
| 状态 | 待评审（本规格定稿前不进入实现） |
| 作者角色 | 规划师 |
| 适用仓库 | galzy（apps/api、apps/web） |
| 依据 | 任务 #18；Meilisearch 官方文档（抓取时间 2026-12-19，文档 OpenAPI 标注版本 1.60.2）；本仓库现有代码 |
| 交付物 | 本文档（`docs/chat-page-spec.md`） |
| 相关规格 | `docs/chat-history-spec.md`（会话列表存储、游客身份与 20 次提问限额；本文决策表 1.3/1.4 与 §3.1、§3.4、§3.5、§3.6、§4.1、§4.5、§5.3、§5.4、§6.1、§6.6、§7.1、§8.1、§11 的相关条目已按它修订，见本文 §13 变更记录 v2；每分钟上限与 Q1–Q3、游客身份的定稿见 v3；Redis 故障时登录用户 409 `busy` 的对应描述见 v4） |

本文档只写规格，不包含实现代码，也不代替评估员验收。凡属推断而非已验证事实的内容标为「假设 A#」，在 §9 汇总并写明依据与验证方法。

## 0. 原始需求与本规格的对应关系

| 原始需求 | 本规格条目 |
|---|---|
| 1 接口形态：chat completions 的请求/响应/SSE/引用/hybrid 关系；两侧差异由谁适配；依据链接 | §2.1–§2.6、§4.1–§4.7、§12 |
| 2 数据流：提问 → 检索 → 生成 → 引用 → 多轮上下文与截断 | §3.1–§3.6 |
| 3 页面与路由：路径、导航关系、登录态/权限、移动端布局 | §5.1–§5.5 |
| 4 交互：输入、发送/停止、流式动画、错误与超时、无结果降级、空状态示例问题 | §6.1–§6.8 |
| 5 配置项：模型、网关、embedder、超时与重试全部走服务端环境变量；前端不直连 newapi、不出现密钥 | §7.1–§7.4 |
| 6 非目标 | §8 |

## 1. 决策摘要

| # | 决策 | 状态 |
|---|---|---|
| 1.1 | 对话编排放在 Meilisearch：galzy API 调 `POST /chats/{workspace}/chat/completions`，由 Meilisearch 完成检索与工具循环；newapi 作为 OpenAI 兼容的 LLM 后端（workspace `source: "openAi"` + 自定义 `baseUrl`）。galzy API 只做 SSE 中继、引用归一化、限流、错误映射。 | 推荐（决策 D1，依据 §2.5；G1 通过后生效） |
| 1.2 | 验证门 G1（§10 迭代 0）失败时切备用路径 B：galzy API 用现有 `default` 嵌入器做 hybrid 检索，再调 newapi `/chat/completions` 生成。浏览器侧契约（§4.1）不变。 | 已确认（回退方案） |
| 1.3 | 路由 `/chat`；游客与登录用户都可发问，游客按 (浏览器 ID, IP) 累计 20 次限额；不需要管理员权限。 | 已确认（D2 已修订；细则见 `chat-history-spec.md` §3–§4、本文 §5.3） |
| 1.4 | 会话与消息持久化：登录用户存入 PostgreSQL（会话列表可切换）；游客只存浏览器本地（localStorage）。多轮上下文仍由客户端随请求携带。 | 已确认（修订原「本期不做历史持久化」；细则见 `chat-history-spec.md` §2、§6） |
| 1.5 | 本期不按用户偏好过滤 R18，页面写明。后续用第二个 workspace 或第二索引解决。 | 待用户确认（决策 D4，§8.3） |
| 1.6 | 导航入口先放「工具」下拉面板第一项，不动桌面主导航顺序。 | 待用户确认（决策 D3，§5.2） |

待确认决策（每项都给出推荐，用户可改）：

| 编号 | 决策 | 选项 | 推荐 | 影响条目 |
|---|---|---|---|---|
| D1 | 适配归属 | A：Meilisearch 编排 + newapi 作 LLM 后端；B：galzy API 自编排（embedder 检索 + LLM 生成） | A；G1 失败自动切 B | §2.5、§10 迭代 0 |
| D2 | 谁能发问 | 游客可直接提问（20 次限额）；仅登录用户 | 已定：游客 20 次限额 + IP 维度兜底（原「仅登录用户」已废弃） | §5.3、§4.5、`chat-history-spec.md` §3–§4 |
| D3 | 导航入口 | 「工具」下拉面板第一项；一级导航 | 工具下拉面板第一项 | §5.2 |
| D4 | R18 过滤 | 本期不过滤 + 页面说明；先做健康模式的第二个 workspace | 本期不过滤 | §8.3 |

---

## 2. 接口形态（需求 1）

### 2.1 官方端点与请求（已核对官方参考页）

来源：<https://www.meilisearch.com/docs/reference/api/chats/request-a-chat-completion>，能力说明 <https://www.meilisearch.com/docs/capabilities/agentic_search/advanced/chats_api>。

| 项 | 官方规定 |
|---|---|
| 方法与路径 | `POST /chats/{workspace_uid}/chat/completions` |
| 前置条件 | 实例开启实验特性 `chatCompletions`：`PATCH /experimental-features/` 请求体 `{ "chatCompletions": true }`（<https://www.meilisearch.com/docs/reference/api/experimental-features/configure-experimental-features>） |
| 鉴权 | `Authorization: Bearer <key>`；key 必须同时带 `search` 与 `chatCompletions` 两个 action（官方有「Default Chat API Key」） |
| 请求体必填 | `messages`（数组）、`model`（字符串，供应商模型 ID，按请求指定，不在 workspace 里） |
| 流式 | 只支持 `"stream": true`；`stream: false` 返回 501，错误码 `unimplemented_non_streaming_chat_completions` |
| 其它请求字段 | OpenAI 兼容：`temperature`、`top_p`、`max_tokens` / `max_completion_tokens`、`stop`、`tools`、`tool_choice`、`stream_options` 等，由 Meilisearch 透传给 LLM 供应商 |
| 响应 | `text/event-stream`。每行 `data: <JSON>`，JSON 为 OpenAI `chat.completion.chunk` 形状；以 `data: [DONE]` 结束 |
| 文本增量 | `choices[0].delta.content` |
| 工具增量 | `choices[0].delta.tool_calls[]`（按 `index` 聚合分片；`function.arguments` 是分片到达的 JSON 字符串） |
| 结束 | `choices[0].finish_reason` 非空，随后 `data: [DONE]` |
| 错误 | 401 `missing_authorization_header`；404 `chat_not_found`（workspace 不存在）；429 表示 LLM 供应商限流；502/504 表示上游不可用，官方建议降级到普通搜索 |
| 状态 | 端点无状态。多轮必须把 `_meiliAppendConversationMessage` 的参数与 assistant 回答一起放回下一次的 `messages` |

### 2.2 三个 Meilisearch 工具（引用与进度的唯一来源）

官方规定 Meilisearch 拦截以下三个工具、不转发给 LLM 供应商；工具定义里的参数 schema 必须与文档一致，否则工具不工作（<https://www.meilisearch.com/docs/capabilities/agentic_search/advanced/chats_api#tools-reference>）。

| 工具 | 参数 | 用途 | 到达顺序 |
|---|---|---|---|
| `_meiliSearchProgress` | `call_id`、`function_name`、`function_parameters`（JSON 字符串，含 `q`、`index_uid`） | 检索进度 | 1 |
| `_meiliSearchSources` | `call_id`、`documents[]`（只含索引的 displayed attributes） | 引用来源 | 2 |
| `_meiliAppendConversationMessage` | `role`、`content`、`tool_calls`、`tool_call_id` | 内部工具调用与结果回填给客户端，客户端下一轮原样带回 | 随流出现 |

两个事件通过同一个 `call_id` 关联。响应顺序固定：进度 → 来源 → 回答文本。一次提问可能触发多次检索（多个 `call_id`）。

### 2.3 索引级 chat 设置

`PATCH /indexes/{uid}/settings/chat`（<https://www.meilisearch.com/docs/reference/api/settings/update-chat>）：

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `description` | string | `""` | 告诉 LLM 这个索引装什么 |
| `documentTemplate` | string | 全部可搜索字段 | Liquid 模板，决定每条文档送给 LLM 的文本 |
| `documentTemplateMaxBytes` | integer | 400 | 渲染后模板的字节上限，超出截断 |
| `searchParameters` | object | `{}` | LLM 检索该索引时套用的搜索参数 |

`searchParameters` 的字段（已核对 OpenAPI 的 `ChatSearchParams`）：`hybrid`（`embedder` 必填，`semanticRatio` 0.0–1.0）、`limit`、`sort`、`distinct`、`matchingStrategy`、`attributesToSearchOn`、`rankingScoreThreshold`。**不含 `filter`**，因此不能通过索引设置做固定的 R18 过滤。

官方对对话场景的建议：`semanticRatio` 取 0.6–0.8，`limit` 取 3–5（<https://www.meilisearch.com/docs/capabilities/agentic_search/advanced/chats_api#index-chat-settings>）。

模板可先用 `POST /render-template` 预览（`template.kind = "chatDocumentTemplate"`，需带 `indexUid` 与 `embedder`），不消耗模型额度（<https://www.meilisearch.com/docs/reference/api/render-templates/render-template>）。

### 2.4 workspace 设置（LLM 供应商）

`PATCH /chats/{workspace_uid}/settings`，workspace 不存在时创建（<https://www.meilisearch.com/docs/reference/api/chats/update-settings-of-a-chat-workspace>）。字段：`source`、`baseUrl`、`apiKey`、`prompts.{system, searchDescription, searchQParam, searchFilterParam, searchIndexUidParam}`，以及仅 Azure 使用的 `orgId`、`projectId`、`apiVersion`、`deploymentId`。

`source` 枚举与必填项（官方 provider 矩阵）：

| source | 必填 | 可选 | 说明 |
|---|---|---|---|
| `openAi` | `apiKey` | `baseUrl` | `baseUrl` 用于走自定义端点 |
| `mistral` | `apiKey`、`baseUrl` | | |
| `azureOpenAi` | `apiKey`、`baseUrl`、`orgId`、`projectId`、`apiVersion` | `deploymentId` | |
| `vLlm` | `baseUrl` | `apiKey` | |

`apiKey` 只写：GET workspace 设置不回显。轮换时重新 PATCH。

### 2.5 两侧差异与适配归属

| 项 | Meilisearch 期望 | newapi 提供 | 适配方 |
|---|---|---|---|
| LLM 端点 | `{baseUrl}/chat/completions`，官方示例的 `baseUrl` 形如 `https://api.mistral.ai/v1` | `https://<newapi-host>/v1/chat/completions`（OpenAI 兼容；真实地址由部署方通过 `NEWAPI_BASE_URL` 注入，不写进仓库） | Meilisearch：`source: "openAi"` + `baseUrl: "https://<newapi-host>/v1"`。具体拼接路径以 G1 抓包确认（假设 A3） |
| 认证 | `Authorization: Bearer <apiKey>` | 相同 | 无差异 |
| 模型名 | 请求体 `model` 原样透传 | `deepseek-v4.1-flash-1214` | 无差异（假设 A3） |
| 流式 | 必须 `stream: true` 的 SSE | OpenAI 兼容 SSE | 无差异（假设 A7） |
| 工具调用 | 模型必须按 strict schema 调用三个 `_meili*` 工具 | 网关只透传，能力取决于模型 | 模型侧；G1 验证（假设 A2），失败走路径 B |
| 检索 | Meilisearch 自己执行（hybrid 参数见 §2.3） | 不参与 | Meilisearch |
| 引用 | `_meiliSearchSources.documents` 只含 displayed attributes | 不参与 | galzy API 归一化为来源卡片（§3.3） |
| 错误 | 401 / 404 / 429 / 501 / 502 / 504 | 网关自身错误码 | galzy API 统一映射（§4.4） |
| 超时 | 请求级没有超时参数 | 无 | galzy API 自己设首字节、空闲、总时长超时（§4.6） |

结论：**本期由 Meilisearch 适配 newapi**，方式是 workspace 设置里的 `source`、`baseUrl`、`apiKey`。galzy API 不直接调用 newapi 的对话接口；newapi 的嵌入接口只被 Meilisearch 的嵌入器 `default` 调用。

备用路径 B（仅当 G1 失败时启用）：

- 检索：galzy API 调 `POST /indexes/{galzy_games}/search`，参数 `hybrid: { embedder: "default", semanticRatio: CHAT_SEMANTIC_RATIO }`、`limit: CHAT_SOURCE_LIMIT`。
- 生成：galzy API 调 `POST {NEWAPI_BASE_URL}/chat/completions`，`stream: true`，不带 tools；system prompt 由服务端拼装（含系统提示词与检索到的文档模板文本）。
- 引用：直接取检索 hits（不依赖模型输出）。
- 对外契约：§4.1 不变；`status` 事件只在发起检索时发一次（`stage: "searching"`），`sources` 在检索完成后发，`delta` 与 `done` 同形；`done.nextHistory` 只含 user/assistant 两条。

### 2.6 验证门 G1（迭代 0 必须做完，产出抓包）

逐条执行并保存输出（密钥用环境变量注入，不写进文档或日志）：

1. `PATCH /experimental-features/` 开启 `chatCompletions`，`GET /experimental-features` 确认返回 `chatCompletions: true`。
2. `GET /keys` 找到带 `search` + `chatCompletions` 的 key，或新建一把只覆盖 `galzy_games` 的 key。
3. `GET /indexes/galzy_games/settings/embedders` 确认存在 `default` 嵌入器，`url` 指向 newapi 的 `/v1/embeddings`、`request.model` 为 `BAAI/bge-m3`（假设 A4）。
4. `GET /indexes/galzy_games/settings/displayed-attributes` 记录结果（假设 A5）。
5. `PATCH /chats/galzy/settings` 写入 `source: "openAi"`、`baseUrl`、`apiKey`、`prompts.system`，再 `GET` 确认 `apiKey` 不回显。
6. `PATCH /indexes/galzy_games/settings/chat` 写入 `description`、`documentTemplate`、`documentTemplateMaxBytes`、`searchParameters`；用 `POST /render-template` 预览两条真实文档的渲染结果，确认字节数不超上限、字段没渲染成空串。
7. 用 `curl -N` 发一次带三个工具的请求，确认：
   - 流里出现 `_meiliSearchProgress` 与 `_meiliSearchSources` 的 `tool_calls` 分片，且 `documents` 非空；
   - 出现 `delta.content` 文本与 `finish_reason`，最后是 `data: [DONE]`；
   - 同样请求改成两轮（把第一轮 `_meiliAppendConversationMessage` 参数与回答放回 `messages`），第二轮能正确理解指代。
8. 同一请求故意把 `model` 改成不存在的名字，记录错误形态（供 §4.4 映射）。

判定：第 7 步全部通过则路径 A 成立；任一子项失败则记录现象并转路径 B。

---

## 3. 数据流（需求 2）

### 3.1 端到端时序

1. 用户在 `/chat` 输入问题并点发送。客户端把 `history`（首轮为 `[{ role: "user", content }]`）与 `conversationId` POST 到 `/api/chat/stream`，带同源 cookie。
2. web 路由 `apps/web/src/api/chat.ts` 把 cookie 透传到 API 的 `POST /chat/stream`（`${process.env.API_HOST ?? "http://localhost:3001"}`，同现有 `api/proxy.ts` 的写法），并把上游响应体原样直通给浏览器。web 层不做业务判断。
3. API 路由（`apps/api/src/modules/chat/index.ts`，`prefix: "/chat"`）做身份判定（登录用户或有 cookie 的游客，见 `chat-history-spec.md` §3.4）、校验请求体、限流与并发、游客硬配额扣减（`chat-history-spec.md` §4），截断历史（§3.4），组装 Meilisearch 请求（§4.3），发起 `fetch`。
4. 上游返回非 200：按 §4.4 返回 JSON 错误，此时还没有写 SSE 头。
5. 上游返回 200：API 写 SSE 响应头并逐块读取上游 SSE，按 §4.3 映射成 galzy 事件（`status` / `sources` / `delta` / `done` / `error`）写出。
6. Meilisearch 内部：模型决定检索 → 用索引 `chat.searchParameters` 对 `galzy_games` 做 hybrid 检索 → 检索进度与来源文档作为工具调用回到流里 → 文档按 `documentTemplate` 渲染后交给模型 → 模型生成回答。
7. 客户端按事件更新 UI：`status` 更新检索提示，`sources` 渲染来源卡片，`delta` 追加文本，`done` 收尾并保存 `nextHistory`。
8. 流结束：客户端关闭 reader；API 记录一条结构化日志（§3.6）。

### 3.2 索引、嵌入器与 hybrid 权重

| 项 | 取值 | 来源 |
|---|---|---|
| 索引 | `MEILISEARCH_INDEXNAME`，默认 `galzy_games` | 现有 `.env.example` |
| 嵌入器 | `default`（`CHAT_EMBEDDER` 可覆盖） | `apps/api/src/modules/search/embedders.ts` 的 `DEFAULT_EMBEDDER_NAME` |
| 嵌入模型 | `BAAI/bge-m3`，由 `default` 嵌入器的 `request.model` 指定 | 任务给定；核对见假设 A4 |
| hybrid 权重 | `searchParameters.hybrid = { embedder: "default", semanticRatio: 0.7 }`（`CHAT_SEMANTIC_RATIO`） | 官方建议 0.6–0.8 |
| 每次检索条数 | `searchParameters.limit = 5`（`CHAT_SOURCE_LIMIT`） | 官方建议 3–5 |
| 匹配策略 | `searchParameters.matchingStrategy = "last"` | 与现有搜索页默认一致 |
| 其它 | 不设 `attributesToSearchOn`、`sort`、`distinct`、`rankingScoreThreshold` | 沿用索引设置 |

说明：

- `semanticRatio`、`limit` 是索引级 chat 设置，不在单次请求里传；调整要改设置（§7.2 的 setup 脚本）。
- v1 只让对话查 `galzy_games`。标签索引（`galrc_Tag`）与会社索引（`galrc_Producer`）不进 v1（§8）。
- 索引由现有 cron 任务实时更新，对话侧不需要额外同步。
- 检索用到的嵌入请求由 Meilisearch 发往嵌入器 `default` 的 `url`（指向 newapi 的 `/v1/embeddings`），galzy API 不参与。

### 3.3 引用归一化（`_meiliSearchSources` → 来源卡片）

输入是 `_meiliSearchSources.documents`：官方规定只含索引的 displayed attributes。本仓库没有设置 `displayedAttributes`，默认是 `*`，因此文档是完整形状（假设 A5）。

API 对每条文档输出 `SourceItem`：

| 字段 | 规则 | 可为空 |
|---|---|---|
| `id` | `String(doc.id ?? "")`；为空则丢弃该条 | 否（丢弃） |
| `titles_obj` | 原样透传（`Array<{ lang, title, latin? }>`） | 是（空数组） |
| `olang` | 原样透传 | 是 |
| `coverUrl` | `doc.images?.imageUrl ?? doc.images?.url ?? null`；缺 `imageUrl` 时按搜索模块 `backfillImageUrls` 的规则用 `images.id` 走 `buildCoverUrl` 回填 | 是 |
| `rating` | `doc.rating`（number） | 是 |
| `releasedFirst` | `doc.released_first`（string） | 是 |
| `url` | `"/" + id`，与站内游戏卡片的 `/:id` 路由一致 | 否 |

规则：

- 卡片标题由 web 用 `preferredTitleFrom(titles_obj, olang)`（`apps/web/src/lib/game-title.ts`）取，与站内卡片同口径；结果为空时回退到 `id`。
- 只转发上表字段。文档里的 `description`、`tags_obj`、`releases`、`otherData` 等不出现在事件里。
- 同一 `sources` 事件按 `id` 去重，顺序保持上游顺序；一次回答累计最多 10 条来源，超出丢弃并记日志。
- 多个 `call_id` 的来源在 UI 上合并成一个「来源」区，按首次出现顺序排列。

### 3.4 多轮上下文与截断

- 请求体的 `history` 由客户端提交：游客从浏览器本地存储拼出、登录用户从 `GET /chat/conversations/:id` 拼出，都是已存消息 + 新的 user 消息（首轮为 `[{ role: "user", content }]`）。登录用户的这一轮在流结束时落库（`chat-history-spec.md` §2.6）；游客不落库。
- 服务端只接受 `role ∈ { user, assistant, tool }`。出现 `system` 一律剥离（防止经请求体注入系统提示）。每条消息只保留 `role`、`content`、`tool_calls`、`tool_call_id`，其余字段剥离。
- 上限（默认值，均可配，见 §7.1）：
  - 消息条数 ≤ 12（`CHAT_MAX_HISTORY_MESSAGES`）；
  - 序列化字节 ≤ 24 KiB（`CHAT_MAX_HISTORY_BYTES`）；
  - 单条 `content` ≤ 2000 字符（`CHAT_MAX_MESSAGE_CHARS`）。
- 截断顺序：从最旧开始整轮删除（一条 user 与其后的 assistant / tool 消息算一轮），直到满足上限；永远保留最后一条 user 消息；单条超长时截断到上限并在末尾加 `…（已截断）`。
- 截断后若首条不是 `user`，继续从前面删除直到以 `user` 开头（避免孤立的 tool 消息）。
- 服务端把截断后的历史放进 `done.nextHistory` 返回；客户端下一轮原样发回。
- 客户端额外保留显示用的消息列表，最多 20 条，超出后最早的消息折叠（仅 UI，不影响 `history`）。
- 上下文超限（上游 400 且判定为长度问题）：API 把历史再减半重试一次（只在尚未输出任何文本前）；仍失败返回 `context_too_long`，客户端清空 `history` 并提示「这轮对话太长了，已开启新对话」。

### 3.5 取消与并发

- 用户点停止：客户端 abort `fetch` → web 路由 abort 上游 → API abort 对 Meilisearch 的 `fetch`。取消保护沿用 `apps/web/src/lib/proxy-fetch.ts` 的 `guardAbortStream` 思路：客户端断开时不抛 500，安静关闭。
- 同一用户同时只允许 1 个在途生成（键 `chat:inflight:{userId}`，TTL 90s）；游客用 `chat:inflight:guest:{browserId}`。已有在途时返回 409 `busy`。
- Redis 未启用（开发模式）时登录用户的并发检查与限流照旧跳过、不报错；游客的失败策略见 §4.5 与 `chat-history-spec.md` §4.6。

### 3.6 日志与隐私

- 每轮记一条结构化日志：`{ requestId, conversationId, userId, firstEventMs, firstTokenMs, sourceCount, finishReason, promptTokens, completionTokens, errorCode, elapsedMs }`。
- 不记录用户问题与回答正文，不写历史。游客路径的日志字段与禁记项见 `chat-history-spec.md` §7.2（只记 `guestKey`/`ipKey` 哈希，不记原始 IP 与浏览器 ID）。
- `NEWAPI_API_KEY` 只存在于 API 进程环境变量与 Meilisearch workspace 设置中；日志、错误消息、响应体里都不出现。

---

## 4. 接口契约

### 4.1 浏览器 ↔ web：`POST /api/chat/stream`

请求：

```http
POST /api/chat/stream
content-type: application/json
cookie: <同源 better-auth 会话 cookie>
```

```json
{
  "conversationId": "9f2c6b1e-6a0e-4a0d-9a3e-0e7b3a5c1d22",
  "history": [
    { "role": "user", "content": "有没有时间循环题材的纯爱游戏？" }
  ]
}
```

校验：`conversationId` 匹配 `^[A-Za-z0-9_-]{8,64}$`；登录用户还须拥有该会话，否则 404 `conversation_not_found`（游客的 `conversationId` 只在其浏览器本地有意义，服务端不校验）。`history` 为非空数组，最后一条必须是 `role: "user"`；字段白名单（`role`/`content`/`tool_calls`/`tool_call_id`）与上限（12 条 / 24 KiB / 单条 2000 字符）见 §3.4 与 `chat-history-spec.md` §5.3。不满足返回 400。身份判定见 `chat-history-spec.md` §3.4：未登录且未带 better-auth 会话 cookie 的请求按游客处理，受 20 次限额约束。

成功响应：`200`，响应头：

```
content-type: text/event-stream; charset=utf-8
cache-control: no-store
x-accel-buffering: no
```

响应体：`data: <JSON>\n\n` 行序列。事件类型由 JSON 的 `type` 字段区分，不使用 SSE 的 `event:` 行，不发送 `[DONE]`；收到 `done` 或 `error` 后客户端关闭 reader。

| `type` | 字段 | 何时发 | 次数 |
|---|---|---|---|
| `status` | `stage: "searching"`、`query?: string`、`index?: string` | 上游 `_meiliSearchProgress`（路径 B：发起检索时一次） | 0..n |
| `sources` | `callId: string`、`query?: string`、`items: SourceItem[]` | 上游 `_meiliSearchSources`（路径 B：检索完成后一次） | 0..n |
| `delta` | `text: string` | 上游 `choices[0].delta.content` 非空 | 1..n |
| `done` | `reason: "stop" \| "length"`、`nextHistory: Message[]`、`usage?: { promptTokens, completionTokens }`、`elapsedMs: number`、`guestQuota?: { limit, used, remaining }`（仅游客） | 上游 `finish_reason` 或 `[DONE]` | 成功时恰好 1 次 |
| `error` | `code: string`、`message: string`、`retryable: boolean` | 失败时替代 `done` | 失败时恰好 1 次 |

`SourceItem`：

```json
{
  "id": "v1234",
  "titles_obj": [{ "lang": "zh-Hans", "title": "…" }],
  "olang": "ja",
  "coverUrl": "https://…",
  "rating": 8.2,
  "releasedFirst": "2019-05-31",
  "url": "/v1234"
}
```

`coverUrl`、`rating`、`releasedFirst` 可为 `null`；`titles_obj` 可为空数组。

示例（截断）：

```
data: {"type":"status","stage":"searching","query":"时间循环 纯爱","index":"galzy_games"}

data: {"type":"sources","callId":"abc123","query":"时间循环 纯爱","items":[{"id":"v1234","titles_obj":[{"lang":"zh-Hans","title":"…"}],"olang":"ja","coverUrl":"https://…","rating":8.2,"releasedFirst":"2019-05-31","url":"/v1234"}]}

data: {"type":"delta","text":"可以看看下面这几部"}

data: {"type":"delta","text":"……"}

data: {"type":"done","reason":"stop","nextHistory":[{"role":"user","content":"有没有时间循环题材的纯爱游戏？"},{"role":"assistant","content":"可以看看下面这几部……"}],"usage":{"promptTokens":1515,"completionTokens":197},"elapsedMs":4321}
```

流开始后的失败示例：

```
data: {"type":"error","code":"upstream_timeout","message":"回答超时了，已停止生成","retryable":true}
```

流开始前的失败（普通 JSON 响应，带状态码）：

| HTTP | `code` | 触发 | 客户端动作 |
|---|---|---|---|
| 400 | `bad_request` | 请求体不合法 | 提示重试 |
| 400 | `context_too_long` | 上游上下文超限且重试后仍失败 | 清空 `history`，输入框保留原文，提示「这轮对话太长了，已开启新对话」 |
| 401 | `unauthenticated` | 携带的会话 cookie 已过期/失效，或 `CHAT_GUEST_ENABLED=false` 时的游客 | 跳 `/auth/login?return_to=/chat` |
| 404 | `conversation_not_found` | 登录用户向不存在或不属于自己的会话发问 | 提示会话不存在并回到新对话（`chat-history-spec.md` §5.4） |
| 409 | `busy` | 同用户（或同浏览器）已有在途生成 | 提示「上一个回答还在生成」 |
| 413 | `history_too_large` | 截断后仍超限 | 清空 `history` 后重发一次 |
| 413 | `payload_too_large` | 请求体超过 64 KiB | 提示内容过长 |
| 429 | `user_rate_limited` | 登录用户限流，带 `Retry-After`（秒） | 提示等待秒数，倒计时后可再发 |
| 429 | `guest_limit_reached` | 游客 (浏览器 ID, IP) 累计 20 次已用完；body 另带 `limit`、`used`，不带 `Retry-After` | 输入区换「登录后继续提问」按钮，已有消息仍可读 |
| 429 | `guest_ip_rate_limited` | 同一 IP 的游客提问超过分钟/日上限，带 `Retry-After` | 分钟窗口倒计时；日窗口提示「今天提问次数较多，登录后可继续」 |
| 429 | `rate_limited` | 上游供应商限流，重试后仍 429 | 提示「现在问的人有点多，稍等一下再试」+ 重试 |
| 503 | `chat_disabled` | `CHAT_ENABLED=false` 或配置缺失 | 「AI 问答暂未开放」+ 普通搜索入口 |
| 503 | `guest_quota_unavailable` | 游客配额依赖不可用（配额写库失败，或 Redis 已启用但故障） | 提示「游客提问暂时不可用，登录后可继续」+ 登录按钮 |
| 502 | `upstream_unavailable` | 上游不可用（重试后仍失败） | 降级卡片 + 普通搜索入口 |
| 504 | `upstream_timeout` | 首字节超时 | 降级卡片 + 普通搜索入口 |
| 500 | `internal_error` | 未分类异常 | 降级卡片，显示 `requestId` |

所有错误响应体：`{ "code": "…", "message": "中文可读文案", "requestId": "…" }`。

### 4.2 web ↔ api：`POST /chat/stream`

- 请求体、响应体、状态码与 §4.1 完全一致。
- web 路由文件 `apps/web/src/api/chat.ts`，挂到 `apps/web/src/api/index.ts`（与 `searchApi` 同层）。
- 转发 `cookie`（`cookiePass()`）、`content-type`；回传 `content-type`、`retry-after`；响应体不缓冲。
- 客户端断开时 abort 上游；上游超时按 §4.6 由 API 处理，web 只做兜底（复用 `lib/proxy-fetch.ts` 的取消保护）。

### 4.3 api ↔ Meilisearch：`POST /chats/{workspace}/chat/completions`

请求：

```http
POST {MEILISEARCH_HOST}/chats/{CHAT_WORKSPACE}/chat/completions
authorization: Bearer {MEILISEARCH_CHAT_KEY 或 MEILISEARCH_MASTER}
content-type: application/json
```

```json
{
  "model": "deepseek-v4.1-flash-1214",
  "stream": true,
  "temperature": 0.2,
  "max_tokens": 800,
  "messages": [ "…§3.4 截断后的 history…" ],
  "tools": [ "…三个 _meili* 工具，schema 逐字取自官方文档 §2.2…" ]
}
```

- 不传 `stream_options`；不传 `tool_choice`（让模型自行决定何时检索）。
- `max_tokens` 只在 `CHAT_MAX_TOKENS > 0` 时传；`temperature` 取 `CHAT_TEMPERATURE`。
- 三个工具的 `parameters` 必须与官方文档一致（缺字段工具不工作）。

上游事件到 galzy 事件的映射：

| 上游 | 处理 |
|---|---|
| `delta.tool_calls[]` 聚合后 `function.name === "_meiliSearchProgress"` | 解析 `function_parameters`（JSON 字符串）取 `q`、`index_uid`，发 `status` |
| `… "_meiliSearchSources"` | 归一化 `documents`（§3.3）发 `sources`；`query` 取同 `call_id` 的 progress |
| `… "_meiliAppendConversationMessage"` | 参数对象追加进 `nextHistory`，不下发浏览器 |
| `delta.content` 非空 | 发 `delta` |
| `finish_reason` 非空 | 记下 `reason`：`stop` → `stop`；`length` → `length`；其它值按 `stop` 处理并记日志 |
| `data: [DONE]` | 若还没发 `done`，补发 `done` |
| HTTP 非 200 | 按 §4.4 映射 |

工具分片聚合规则：

- 按 `tool_calls[].index` 聚合 `id`、`function.name`、`function.arguments`（字符串拼接）。
- 每次拼接后尝试 `JSON.parse(arguments)`：成功即处理并标记为已处理；失败继续等待。这样 `status` 与 `sources` 尽量实时到达。
- 流结束时仍未解析成功的工具调用丢弃，记一条 warn 日志（含 `call_id` 与截断后的 arguments 前 200 字符）。

`done.nextHistory` 的组成：

```
[ ...截断后的 history, ...按到达顺序的 _meiliAppendConversationMessage 参数, { role: "assistant", content: 完整回答文本 } ]
```

回答为空时不加最后一条。组装后再次按 §3.4 的上限裁剪，保证历史不会无限增长。

### 4.4 错误映射表（api 层）

| 上游现象 | 返回形态 | `code` | `retryable` | 用户文案 |
|---|---|---|---|---|
| 用户限流（本地计数） | HTTP 429 | `user_rate_limited` | false | 问得太快了，请 N 秒后再试 |
| 同用户并发 | HTTP 409 | `busy` | false | 上一个回答还在生成 |
| 上游 429（供应商限流） | HTTP 429 | `rate_limited` | true | 现在问的人有点多，稍等一下再试 |
| 上游 401（key 无效） | HTTP 503 | `chat_disabled` | false | AI 问答暂时不可用 |
| 上游 404 `chat_not_found` | HTTP 503 | `chat_disabled` | false | AI 问答暂时不可用 |
| 上游 400 且判定为上下文超限 | 减半重试一次；仍失败 → HTTP 400 | `context_too_long` | false | 这轮对话太长了，已开启新对话 |
| 上游 400（其它） | HTTP 502 | `upstream_unavailable` | true | AI 服务暂时不可用，可以先用普通搜索 |
| 上游 501 | HTTP 500 | `internal_error` | true | 出了点问题，请稍后再试（记 error 日志：本端始终发 `stream: true`，出现即配置错误） |
| 首字节超时 | HTTP 504 | `upstream_timeout` | true | 回答超时了，请重试 |
| 连接失败 / 上游 502 / 503 / 504 | HTTP 502 | `upstream_unavailable` | true | AI 服务暂时不可用，可以先用普通搜索 |
| 流中空闲超时 | SSE `error` | `upstream_timeout` | true | 回答超时了，已停止生成 |
| 流中断（无 `[DONE]` 断开） | SSE `error` | `upstream_unavailable` | true | 回答中断了，请重试 |
| 未分类异常 | HTTP 500 | `internal_error` | true | 出了点问题，请稍后再试 |

- 5xx 与 429 响应同时带 `Retry-After`（秒，仅 429 必带；`guest_limit_reached` 例外：配额累计不重置，不带 `Retry-After`）。
- 普通搜索入口由客户端用最后一条 user 消息拼：`/games?q=<encodeURIComponent(截断 80 字符)>`，服务端不重复回显。
- 每个错误响应与 `error` 事件都带 `requestId`（也写进服务端日志）。
- 上表只覆盖上游相关错误。游客配额、会话归属与会话数量相关的错误码（`guest_limit_reached`、`guest_ip_rate_limited`、`guest_quota_unavailable`、`conversation_not_found`、`conversation_limit_reached`、`payload_too_large`）见 §4.1 的错误表与 `chat-history-spec.md` §5.4。

### 4.5 限流与配额

登录用户（反滥用，不是额度）：

- 维度：登录用户（`session.user.id`）。
- 默认：每分钟 50 次（`CHAT_RATE_LIMIT_PER_MIN`，v3 由 10 上调）；每天 `CHAT_RATE_LIMIT_PER_DAY`，默认 **0 = 不限**（与「登录用户不限次数」的决策一致，原默认 100 被修订）。两条值均由用户确认，见 `chat-history-spec.md` §13 Q2。
- 实现：`apps/api/src/libs/redis/kv.ts` 的 `incrKv`。键 `chat:rl:min:{userId}:{floor(now/60000)}`（TTL 60s）与 `chat:rl:day:{userId}:{YYYY-MM-DD}`（TTL 86400s，该变量为 0 时跳过日窗口计数）。
- 超限返回 429 + `Retry-After`：分钟窗口给剩余秒数，天窗口给到次日 0 点的秒数。
- Redis 未启用时跳过登录用户的限流与并发检查（与仓库其他限流点一致）。

游客（额度与兜底，细则见 `chat-history-spec.md` §4）：

- 硬配额：同一 (浏览器 ID, IP) 累计 20 次（`CHAT_GUEST_QUOTA_LIMIT`），记 PostgreSQL `galrc_chat_guest_quota`，累计不重置；满额返回 429 `guest_limit_reached`。
- IP 维度：同一 IP 每 UTC 日 60 次（`CHAT_GUEST_IP_DAILY_LIMIT`）、每分钟 50 次（`CHAT_GUEST_IP_PER_MIN`，v3 由 10 上调），记 Redis，超限返回 429 `guest_ip_rate_limited` + `Retry-After`。游客身份维持 (浏览器 ID, IP) 组合键，不引入浏览器指纹（`chat-history-spec.md` §3、§13）。
- 游客在途并发：键 `chat:inflight:guest:{browserId}`。
- 失败策略与登录用户不同：Redis 已启用但故障时游客请求返回 503 `guest_quota_unavailable`，不静默放行；同一故障下登录用户的在途锁获取失败（`acquireChatLock` → `acquireLockKv` 经 `safeRedisOp` 降级为 `false`），请求返回 409 `busy`，属既有行为、本特性不改（`chat-history-spec.md` §4.6、§12 G7）；Redis 未启用的开发模式下 IP 维度用进程内 Map 计数，硬配额照常查库。

### 4.6 超时与重试

| 配置 | 默认 | 含义 |
|---|---|---|
| `CHAT_FIRST_BYTE_TIMEOUT_MS` | 15000 | 发起 fetch 到收到响应头与第一行 `data:` 的上限 |
| `CHAT_IDLE_TIMEOUT_MS` | 30000 | 上游相邻两个 chunk 的最大间隔 |
| `CHAT_TOTAL_TIMEOUT_MS` | 90000 | 单轮生成总时长上限，到点发 `error`（`upstream_timeout`） |
| `CHAT_MAX_RETRIES` | 1 | 未向浏览器写出任何事件前的重试次数 |
| `CHAT_RETRY_BASE_MS` | 1000 | 退避基数，第 n 次等待 `base × 2^(n-1)` |

- 只在未向浏览器写出任何事件前重试；只对 429、502、503、504、网络错误、首字节超时重试。
- 流已经开始后不重试，直接发 `error` 事件。
- 重试对用户透明；重试耗尽才返回错误。

### 4.7 兼容规则

- 事件字段只增不改；客户端忽略未知 `type` 与未知字段。
- 上游出现非 `_meili*` 的工具调用时忽略。
- Meilisearch 升级后重跑 §2.6 的 G1 第 7 步。

---

## 5. 页面与路由（需求 3）

### 5.1 路由

| 项 | 规格 |
|---|---|
| 路由文件 | `apps/web/src/pages/chat/index.tsx`，`defineRoute("/chat")`，`.config({ mode: "ssr" })` |
| 渲染 | 纯 SSR 壳，无 loader 取数；会话由根布局按 personalized 路径注入 |
| head | `title: "AI 问答 | GalZY"`；description 写"用自然语言问站内游戏库"；`noindex: true`（与 `/topics/create` 同样写法） |
| 个性化 | 在 `apps/web/src/lib/is-personalized-path.ts` 的 `PERSONALIZED_PATTERNS` 增加 `^\/chat\/?$`，根布局在服务端 seed 会话；`isCdnBypassed` 随之跳过 CDN（`no-store`） |
| 与 `/search` 的关系 | 并存。`/search` 仍重定向到 `/games?q=`；`/chat` 不替代 `/games` 列表搜索，空状态与错误卡片提供 `/games?q=` 入口 |
| 面包屑 | 首页 → AI 问答（复用 `components/shared/breadcrumb`，与 `/tools` 一致） |

### 5.2 站点导航

- 在 `apps/web/src/components/header/nav-config.ts` 的 `nav` 增加条目：
  `chat: { type: "internal", label: "AI 问答", description: "用自然语言问站内游戏库", icon: Sparkles, to: "/chat" }`（`Sparkles` 来自 `lucide-react`）。
- `toolMenuKeys` 改为 `["chat", "tools", "plate"]`：桌面「工具」下拉面板与移动端工具分组都自动带上，改一处两边生效。
- 桌面主导航顺序（`desktopNavEntries`）不动。
- `/tools` 页（`apps/web/src/components/tools/tools-page.tsx`）增加一张指向 `/chat` 的工具卡，与 `toolMenuKeys` 保持一致。
- 决策 D3：备选是把「AI 问答」提为一级导航（会改 `desktopNavEntries` 的顺序，需要产品确认）。

### 5.3 登录态与权限

- **游客可以直接提问**（D2 已修订）：每个 (浏览器 ID, IP) 累计 20 次，细则见 `chat-history-spec.md` §3–§4。依据：先让新访客试到效果，再用登录承接；成本由 20 次上限与 IP 维度兜底控制。
- 身份由 `@web/lib/use-auth-session` 的 `useAuthSession()` 读取（根布局已 seed `['auth']`）；游客身份是 web 层下发的 `galzy_guest_id` cookie（`chat-history-spec.md` §3.1–§3.2），前端不读也不生成它。
- 游客界面：正常输入；输入区显示「游客剩余 N/20 次」；剩 0 次时输入区替换为「登录 / 注册」按钮（`/auth/login?return_to=/chat`），已有本地会话仍可读、可切换。示例问题可点即发（不再跳登录）。
- 已登录：正常输入，输入区不显示次数；会话与消息存服务端，侧栏显示会话列表（`chat-history-spec.md` §5.2、§6）。
- 管理员没有额外权限，也不提供管理界面（§8）。
- API 侧 `POST /chat/stream` 按 `chat-history-spec.md` §3.4 判定身份：带 better-auth 会话 cookie 且会话失效、或 `CHAT_GUEST_ENABLED=false` 时的游客返回 401 `unauthenticated`；普通游客正常受理。
- 会话在生成中过期：API 返回 401 时客户端保留输入内容并跳登录；登录后回到页面，服务端会话列表可恢复，游客本地会话仍保留在浏览器里，登录后侧栏不显示，退出登录后又能看到；不迁移、不删除（`chat-history-spec.md` §13 Q1）。

### 5.4 页面结构与布局

新增组件放 `apps/web/src/components/chat/`：

```
pages/chat/index.tsx                 route + head + 面包屑
└─ components/chat/chat-page.tsx     容器：状态机、会话列表、请求、滚动
   ├─ chat-sidebar.tsx               桌面左侧会话栏（新建 + 列表）
   ├─ chat-mobile-bar.tsx            移动端顶栏（菜单 + 当前标题 + 新建）
   ├─ chat-conversation-list.tsx     会话列表主体（侧栏与抽屉共用，见 chat-history-spec.md §6）
   ├─ chat-rename-dialog.tsx / chat-delete-dialog.tsx
   ├─ chat-history-store.ts          会话读写抽象：游客 localStorage / 登录用户 BFF
   ├─ chat-header.tsx                标题、说明、免责声明
   ├─ chat-empty.tsx                 空状态：4 条示例问题
   ├─ chat-messages.tsx              消息列表
   │  ├─ chat-user-message.tsx       用户气泡
   │  └─ chat-assistant-message.tsx  助手块
   │     ├─ chat-status-line.tsx     检索提示（进行中 / 结束后收起）
   │     ├─ chat-markdown.tsx        安全 Markdown 渲染（§5.5）
   │     ├─ chat-sources.tsx         来源卡片区
   │     └─ chat-message-actions.tsx 复制 / 重试 / 普通搜索
   ├─ chat-error-card.tsx            错误与降级卡片
   └─ chat-composer.tsx              输入区（textarea + 发送/停止 + 游客剩余次数 / 到限登录按钮）
```

桌面上侧栏与聊天列并排（侧栏 260px），移动端侧栏收进 `Sheet` 抽屉；断点与交互细则见 `chat-history-spec.md` §6.2。

| 断点 | 布局 |
|---|---|
| 桌面（≥ md） | 左侧 260px 会话栏 + 右侧内容列 `max-w-3xl`；输入区 sticky 在列底部；来源卡片 2 列网格 |
| 移动（< md） | 全宽 `px-4`；会话栏收进 `Sheet` 抽屉，顶栏一条 `chat-mobile-bar`；输入区 `sticky bottom-0` 加 `env(safe-area-inset-bottom)` 内边距；来源卡片横向滚动（`snap-x`，每张约 62vw）；消息区底部预留输入区高度，最后一条不被遮住 |
| 输入区 | 1–4 行自适应，超过 4 行内部滚动；生成中保持可见但禁用 |
| 顶栏 | 沿用站点 Header（固定，根布局已有 `pt-14` 让位） |

复用：`Link`（`@web/lib/nav`）、shadcn `Button` / `Textarea`、`sonner` toast（复制成功）、`@unpic/react` 的 `Image`（封面，失败时显示占位块）、`components/shared/breadcrumb`。

### 5.5 安全（模型输出的渲染）

- 新增 `chat-markdown.tsx`：`react-markdown` + `remark-gfm` + `remark-breaks`，**不挂 `rehype-raw`**。现有 `SmartMarkdown` 与 `CommentMarkdown` 都挂了 `rehypeRaw`，会把模型输出的 HTML 当 DOM 注入，不能用于模型输出。
- 自定义 `components`：`a` 只允许 `http(s)`，带 `target="_blank" rel="noopener noreferrer nofollow"`；站内 `/{id}` 走 `Link`；`img` 不渲染（模型不能引外部图片）。
- 来源卡片只用服务端归一化后的字段（§3.3），链接固定为站内 `/{id}`。
- 用户输入按 React 默认转义回显，不渲染为 HTML。

---

## 6. 交互与状态（需求 4）

### 6.1 页面状态机

| 状态 | 进入条件 | 界面 | 退出 |
|---|---|---|---|
| `conversation_loading` | 登录用户切换/恢复会话，`GET /chat/conversations/:id` 未返回 | 消息区骨架；输入区禁用；侧栏可用 | 加载完成 → `idle` 或 `done`（有历史消息时直接显示） |
| `guest_limit_reached` | 游客剩余次数为 0（`done.guestQuota`、`GET /api/chat/quota` 或 429 `guest_limit_reached`） | 输入区替换为「登录 / 注册」按钮与说明；消息区与本地会话仍可读可切换 | 登录后按登录用户路径进入 `idle` |
| `idle` | 初始 / 清空对话 | 空状态 + 示例问题；输入区可用 | 发送 → `submitting` |
| `submitting` | 点了发送，还没收到首个事件 | 用户气泡入列；助手块显示「正在检索…」骨架与停止按钮；输入区禁用 | 收到 `status`/`sources`/`delta` → `searching`/`streaming`；`done` → `done`；错误 → `error` |
| `searching` | 收到 `status` | 助手块显示「正在检索：query」，多次检索合并为「已检索 n 次」 | 收到 `delta` → `streaming`；`done` → `done` 或 `no_results` |
| `streaming` | 收到 `delta` | 文本追加 + 光标；停止按钮可用；来源卡片在 `sources` 到达时先出现 | `done` → `done`；`error` → `error`；用户停止 → `stopped` |
| `done` | 收到 `done` | 光标消失；来源卡片；操作行（复制 / 重试 / 普通搜索） | 发送下一条 → `submitting` |
| `stopped` | 用户点停止 | 保留已生成文本，末尾标注「已停止生成」；操作行可用 | 重试或发送 → `submitting` |
| `error` | 收到 `error` 事件或非 200 响应 | 保留已生成文本（若有）；错误卡片（文案 + 重试 + 普通搜索） | 重试 → `submitting` |
| `no_results` | `done` 且来源为空且回答为空 | 「没有找到相关游戏」+ 示例问题 + 普通搜索链接 | 点示例 → `submitting` |
| `unauthenticated` | 携带的会话 cookie 已失效，或 `CHAT_GUEST_ENABLED=false` 时的游客（普通未登录不再进入此状态，改走游客路径） | 输入区换登录按钮；示例问题点击跳登录 | 登录后回到页面 → `idle` |

### 6.2 输入与发送

- 占位符：「问点什么，比如：有没有时间循环题材的纯爱游戏？」
- 可发送条件：`trim()` 后非空；长度 ≤ 2000 字（超出时禁用发送并显示「最多 2000 字」）；当前无在途生成；已登录。
- 键盘：桌面 Enter 发送、Shift+Enter 换行；移动端（`matchMedia("(pointer: coarse)")`）Enter 换行，靠发送按钮发送；中文输入法组合期间（`isComposing`）不触发 Enter 发送。
- 发送后清空输入框并把原文压入显示列表；重试时复用同一条 history，不重复压入用户消息。
- 生成中输入框禁用但文本保持可见，可点停止按钮。

### 6.3 流式渲染与动画

- 客户端把连续 `delta` 按 50ms 合并一次状态更新（或 rAF），避免每个分片一次重渲染。
- 文本用 `chat-markdown.tsx` 渲染；未闭合的 Markdown（如未闭合代码块）按当前文本渲染，不抛错。
- 生成中文本末尾显示闪烁光标；新消息进入时 150ms 淡入；不做逐字打字机（本身就是流式）。
- `sources` 到达即渲染来源卡片，不等回答结束；同一回答多次检索时按 id 合并追加。
- 自动滚动：距底 ≤ 80px 时跟随到底；用户上滚后停止跟随，右下角出现「回到底部」按钮，新内容到达时按钮带小圆点。
- 无障碍：答案容器 `aria-live="polite"`、流式中 `aria-busy="true"`；发送/停止按钮有 `aria-label`。

### 6.4 停止生成

- 生成中发送按钮变为停止按钮。
- 点击 → `AbortController.abort()` → 立即停止读取，保留已收到的文本，状态转 `stopped`，末尾标注「已停止生成」。
- 停止时的 history：客户端把 `{ role: "user", content }` 与（部分文本非空时）`{ role: "assistant", content: 已收到的部分文本 }` 追加到 history，保证后续追问的指代不丢。
- 停止后发送按钮立即恢复可用。

### 6.5 引用展示

- 卡片内容：封面缩略图（约 64×88）、标题（`preferredTitleFrom`，为空回退 id）、副标题「评分 · 发售年」（缺失的项不显示）、整卡可点 → `/{id}`。
- 卡片区标题「来源（n）」；按首次出现顺序，同一 id 只出现一次。
- 不做文本内 `[1]` 编号与卡片的一一对应：模型不保证按来源顺序编号，官方也把编号列为可选 UI 模式之一（<https://www.meilisearch.com/docs/capabilities/agentic_search/how_to/display_source_documents#common-ui-patterns>）。此取舍写进 §8。
- 没有来源时不渲染卡片区。

### 6.6 错误、超时与降级

| 场景 | 显示位置 | 文案 | 操作 |
|---|---|---|---|
| 会话失效或游客关闭（401 `unauthenticated`） | 输入区换按钮 | 「登录后即可提问」 | 登录 |
| 用户限流（429 `user_rate_limited`） | 输入区上方提示条 | 「问得太快了，请 N 秒后再试」（按 `Retry-After` 倒计时） | 倒计时结束恢复发送 |
| 游客配额用完（429 `guest_limit_reached`） | 输入区换按钮 | 「游客提问次数已用完」「登录或注册后可以继续提问」 | 登录 / 注册；已有消息仍可读（`chat-history-spec.md` §6.3） |
| 游客 IP 限流（429 `guest_ip_rate_limited`） | 输入区上方提示条 | 分钟窗口「请 N 秒后再试」；日窗口「今天提问次数较多，登录后可继续」 | 倒计时或登录 |
| 游客配额不可用（503 `guest_quota_unavailable`） | 输入区上方提示条 | 「游客提问暂时不可用，登录后可继续」 | 重试 / 登录 |
| 会话不存在（404 `conversation_not_found`） | 提示条 + 回到新对话 | 「这个会话不存在或已被删除」 | 自动选中列表第一项或进入空状态 |
| 供应商限流（429 `rate_limited`） | 助手块错误卡片 | 「现在问的人有点多，稍等一下再试」 | 重试 |
| 在途冲突（409 `busy`） | 提示条 | 「上一个回答还在生成」 | 无（等待当前回答结束） |
| 首字节超时（504） | 助手块错误卡片 | 「回答超时了，请重试」 | 重试 / 普通搜索 |
| 上游不可用（502 / 503 `upstream_unavailable`） | 助手块错误卡片 | 「AI 服务暂时不可用，可以先用普通搜索」 | 重试 / 普通搜索 |
| 服务关闭或配置缺失（503 `chat_disabled`） | 助手块错误卡片 | 「AI 问答暂未开放」 | 普通搜索 |
| 流中空闲超时 / 总时长超时 | 助手块错误卡片（保留已生成文本） | 「回答超时了，已停止生成」 | 重试 |
| 流中断（无 `[DONE]`） | 同上 | 「回答中断了，请重试」 | 重试 |
| 上下文过长（`context_too_long`） | 助手块错误卡片 | 「这轮对话太长了，已开启新对话」 | 自动清空 history，输入框保留原文，点发送即开新对话 |
| 客户端网络断开（fetch reject） | 助手块错误卡片 | 「网络不太好，请检查连接后重试」 | 重试 |
| 未分类（500 `internal_error`） | 助手块错误卡片 | 「出了点问题，请稍后再试（requestId: …）」 | 重试 / 普通搜索 |

- 「普通搜索」链接由客户端用最后一条 user 消息拼：`/games?q=` + `encodeURIComponent(问题.slice(0, 80))`。
- 重试沿用同一条 history 与原问题，不新增用户消息气泡。

### 6.7 空状态与示例问题

- 标题「问问 GalZY」；副标题「用自然语言找游戏、问设定、要推荐。回答基于站内游戏库检索，引用的条目可点开查看。」
- 示例问题 4 条（点击即发送）：
  1. 有没有类似《CLANNAD》的校园日常向纯爱游戏？
  2. 最近一年评分最高的悬疑向作品有哪些？
  3. 推荐几款 10 小时以内能通关的短篇 Galgame。
  4. 有哪些讲时间循环或轮回题材的作品？
- 免责声明一行：「回答由 AI 生成，可能不准确；请以引用的游戏条目为准。」
- 游客（未登录）与登录用户都可点示例直接发送；游客到限后点击走登录提示（`chat-history-spec.md` §6.3）。

### 6.8 滚动与键盘

- 进入页面不自动聚焦输入框（避免移动端自动弹键盘）；桌面端在用户点击输入框后聚焦。
- 桌面端输入框聚焦且生成中按 `Esc` 触发停止。
- 发送后焦点留在输入框；错误卡片出现时把焦点移到「重试」按钮（`aria-live` 已播报错误）。

---

## 7. 配置清单（需求 5）

### 7.1 环境变量（全部在 API 服务端；web 不新增环境变量）

| 变量 | 默认 | 使用方 | 说明 |
|---|---|---|---|
| `CHAT_ENABLED` | `false` | api | 总开关。`false` 时 `/chat/stream` 返回 503 `chat_disabled`，页面显示「暂未开放」 |
| `NEWAPI_BASE_URL` | `https://<newapi-host>/v1`（占位，部署时填真实值） | setup 脚本 | 写入 Meilisearch workspace 的 `baseUrl`；也是路径 B 的对话接口基址 |
| `NEWAPI_API_KEY` | 无（必填） | setup 脚本 | 密钥。写入 workspace 的 `apiKey`；不进日志、不进响应 |
| `CHAT_MODEL` | `deepseek-v4.1-flash-1214` | api | 请求体 `model` |
| `CHAT_WORKSPACE` | `galzy` | api + setup | Meilisearch chat workspace uid |
| `CHAT_EMBEDDER` | `default` | setup 脚本 | `searchParameters.hybrid.embedder` |
| `CHAT_SEMANTIC_RATIO` | `0.7` | setup 脚本 | 0–1；官方建议 0.6–0.8 |
| `CHAT_SOURCE_LIMIT` | `5` | setup 脚本 + api | 每次检索条数；同时是单个 `sources` 事件上限 |
| `CHAT_TEMPERATURE` | `0.2` | api | 请求体 `temperature` |
| `CHAT_MAX_TOKENS` | `800` | api | 请求体 `max_tokens`；`0` 表示不传 |
| `CHAT_MAX_HISTORY_MESSAGES` | `12` | api | §3.4 条数上限 |
| `CHAT_MAX_HISTORY_BYTES` | `24576` | api | §3.4 字节上限 |
| `CHAT_MAX_MESSAGE_CHARS` | `2000` | api | §3.4 单条上限，与输入框上限一致 |
| `CHAT_FIRST_BYTE_TIMEOUT_MS` | `15000` | api | §4.6 |
| `CHAT_IDLE_TIMEOUT_MS` | `30000` | api | §4.6 |
| `CHAT_TOTAL_TIMEOUT_MS` | `90000` | api | §4.6 |
| `CHAT_MAX_RETRIES` | `1` | api | §4.6 |
| `CHAT_RETRY_BASE_MS` | `1000` | api | §4.6 |
| `CHAT_RATE_LIMIT_PER_MIN` | `50`（v3 由 10 上调，见 `chat-history-spec.md` §13 Q2） | api | §4.5（登录用户） |
| `CHAT_RATE_LIMIT_PER_DAY` | `0`（不限；原文为 100，已修订并确认，见 `chat-history-spec.md` §13 Q2） | api | §4.5（登录用户） |
| `CHAT_GUEST_ENABLED` | `true` | api | 游客提问总开关；`false` 时游客请求返回 401 `unauthenticated` |
| `CHAT_GUEST_QUOTA_LIMIT` | `20` | api | 游客 (浏览器 ID, IP) 累计上限（`chat-history-spec.md` §4.1） |
| `CHAT_GUEST_IP_DAILY_LIMIT` | `60` | api | 同一 IP 每 UTC 日的游客提问上限（§4.5） |
| `CHAT_GUEST_IP_PER_MIN` | `50`（v3 由 10 上调，见 `chat-history-spec.md` §13 Q3） | api | 同一 IP 每分钟的游客提问上限（§4.5） |
| `CHAT_GUEST_HASH_SALT` | 回落 `BETTER_AUTH_SECRET` | api | IP 哈希用的盐；不进日志 |
| `CHAT_MAX_CONVERSATIONS_PER_USER` | `200` | api | 单用户会话数上限（`chat-history-spec.md` §5.2） |
| `MEILISEARCH_CHAT_KEY` | 回落 `MEILISEARCH_MASTER` | api | 调 `/chats/*` 用；需带 `search` + `chatCompletions` action |

复用现有变量：`MEILISEARCH_HOST`、`MEILISEARCH_MASTER`、`MEILISEARCH_INDEXNAME`、`REDIS_URL`（api）；`API_HOST`（web，已有）。

### 7.2 Meilisearch 侧一次性配置（幂等，由 `apps/api/scripts/chat-setup.ts` 执行）

脚本读同一套环境变量，按顺序执行；每一步都是幂等 PATCH，可在部署流程里重复跑。

1. `PATCH /experimental-features/`，body `{ "chatCompletions": true }`。
2. 确认 chat key：`GET /keys` 找 actions 同时含 `search` 与 `chatCompletions`、indexes 覆盖 `galzy_games` 的 key；没有则 `POST /keys` 新建（`actions: ["search", "chatCompletions"]`、`indexes: ["galzy_games"]`、`expiresAt: null`）。新建时 key 值只回显一次，脚本打印一次提示运维写入 `MEILISEARCH_CHAT_KEY`，不落盘。
3. `PATCH /chats/{CHAT_WORKSPACE}/settings`：
   - `source: "openAi"`
   - `baseUrl: NEWAPI_BASE_URL`
   - `apiKey: NEWAPI_API_KEY`
   - `prompts.system`（下方提示词）
4. `PATCH /indexes/{MEILISEARCH_INDEXNAME}/settings/chat`：
   - `description`：「GalZY 站内的 Galgame 条目库。每条文档是一部作品，含标题、评分、发售日、语言、标签与简介。」
   - `documentTemplate`（Liquid，见下）
   - `documentTemplateMaxBytes: 600`
   - `searchParameters: { "hybrid": { "embedder": CHAT_EMBEDDER, "semanticRatio": CHAT_SEMANTIC_RATIO }, "limit": CHAT_SOURCE_LIMIT, "matchingStrategy": "last" }`
5. 读回校验：`GET /chats/{CHAT_WORKSPACE}/settings` 的 `apiKey` 不应回显；`GET /indexes/{MEILISEARCH_INDEXNAME}/settings/chat` 应与环境变量一致。

系统提示词（`prompts.system`，中文，作为脚本常量，改动走代码评审）：

```text
你是 GalZY 站内的 Galgame 检索助手。只能依据检索到的站内游戏条目回答，不要使用检索结果以外的知识。
用简体中文回答：先给结论，再列出 2 到 5 条相关或推荐条目，每条说明理由。
检索不到相关内容时，直接说没有找到相关条目，并建议换一种说法或给出 1 到 2 个可尝试的检索词；不要编造游戏名、评分、发售日或链接。
不要输出 Markdown 表格、图片、代码块，也不要编造站外链接。
```

文档模板（`documentTemplate`，Liquid）：

```text
《{{ doc.titles }}》（评分 {{ doc.rating }}，发售 {{ doc.released_first }}，语言 {{ doc.olang }}）标签：{{ doc.tag_names }}。简介：{{ doc.description }}
```

模板注意：`titles`、`tag_names` 是数组字段，渲染形式以 `POST /render-template`（`template.kind = "chatDocumentTemplate"`，带 `indexUid` 与 `embedder`）的预览结果为准；若渲染成 JSON 文本或空串，改为取首个元素（如 `doc.titles_obj[0].title`）并在 G1 第 6 步定稿。

### 7.3 前端约束

- 浏览器只请求同源 `/api/chat/stream`；web 与 api 都不向浏览器暴露 `NEWAPI_*`、`MEILISEARCH_*`。
- 不新增任何以 `NEXT_PUBLIC_` / `VITE_` 开头的变量；页面代码不出现 newapi 域名。
- `.env.example`（根目录与 `apps/api`）补新变量占位，`NEWAPI_API_KEY` 留空并注明「向运维索取，只配在 API 服务端」。

### 7.4 配置变更流程

| 改什么 | 操作 |
|---|---|
| 模型、网关、embedder、语义权重、检索条数 | 改 env → 重跑 `chat-setup` → 滚动重启 api |
| 超时、重试、限流、历史上限 | 改 env → 滚动重启 api |
| 系统提示词、文档模板 | 改脚本常量 → 代码评审 → 部署时重跑 `chat-setup` |

---

## 8. 非目标（需求 6）

### 8.1 本期不做

- 游客会话的跨设备同步；游客会话在登录/注册后迁移入库（`chat-history-spec.md` §13 Q1 已确认：不迁移、不删除）
- 会话分享链接与公开只读会话；切换会话后后台继续生成；重新生成
- 文件、图片、语音的上传与语音输出
- 文本内 `[n]` 编号引用与逐句引用
- 标签索引、会社索引、攻略、论坛帖子的对话（只查 `galzy_games`）
- 管理后台的对话配置界面（配置走 env + `chat-setup`）
- 答案缓存、预生成推荐问题
- 英文或多语言提示词版本
- 会话导出、整段复制（只提供单条回答复制）
- 赞 / 踩等用户反馈收集

### 8.2 取舍与理由

| 取舍 | 理由 |
|---|---|
| 历史由客户端随请求携带 | 与现有 `history` 契约一致；登录用户的一轮落库（`chat-history-spec.md` §2.6），游客不落库。多副本与滚动重启都不丢上下文 |
| 本期主路径是 Meilisearch 编排，路径 B 仅作回退 | 需求指定 Meilisearch 对话式搜索；检索与工具循环由 Meilisearch 负责，省掉自写多轮工具协议 |
| 不做内联编号引用 | 模型不保证编号与来源顺序一致，错配比没有编号更糟 |
| 只支持流式 | 官方 chat completions 只接受 `stream: true`（非流式返回 501） |

### 8.3 已知限制

- R18 过滤：索引 chat 设置的 `searchParameters` 不含 `filter`（已核对官方 OpenAPI），本期不能按用户偏好过滤。页面写明「回答基于全库条目」。后续方案：健康模式用第二个 workspace（在系统提示词里要求模型传 filter）或第二个不含 R18 的索引。**决策 D4 待用户确认。**
- 费用：newapi 按 token 计费。登录用户按 §4.5 的每分钟限流反滥用（日限默认不限），游客按 20 次累计与 IP 维度上限控制；仍没有全局日预算，需要时在 newapi 侧设置额度上限。

---

## 9. 假设清单

| 编号 | 假设 | 依据 | 验证方法 | 不成立时 |
|---|---|---|---|---|
| A1 | 线上 Meilisearch 实例（compose 固定 v1.56.2）支持 `chatCompletions` 实验特性 | 官方文档 OpenAPI 标 1.60.2；版本号取自 `docker-compose.local.yml` 注释 | G1 第 1 步 | 升级实例，或走路径 B |
| A2 | `deepseek-v4.1-flash-1214` 经 newapi 支持 OpenAI function calling（strict schema）并流式返回 `tool_calls` | 任务给定模型与网关；官方工具机制要求模型调用三个 `_meili*` 工具 | G1 第 7 步 | 走路径 B |
| A3 | `source: "openAi"` + 自定义 `baseUrl` 会调用 `{baseUrl}/chat/completions` 并原样透传 `model` | 官方 `baseUrl` 示例形如 `https://api.mistral.ai/v1` | G1 第 7 步 + newapi 侧请求日志 | 调整 baseUrl 写法，或走路径 B |
| A4 | 索引 `galzy_games` 的 `default` 嵌入器已指向 newapi 的 `/v1/embeddings`、模型 `BAAI/bge-m3` | 任务给出嵌入模型；`embedders.ts` 默认名 `default`；后台可配 | G1 第 3 步 | 运维补配嵌入器 |
| A5 | `displayedAttributes` 为默认 `*`，来源文档含 `titles_obj`、`images` | 仓库内没有 `updateDisplayedAttributes` 调用 | G1 第 4 步 | 来源卡退化为 id + 链接，或补 displayedAttributes |
| A6 | 模型上下文足以容纳 3 轮历史与 5×600 字节文档模板 | 官方建议 `limit` 3–5、模板默认 400 字节 | G1 第 7 步用 3 轮历史跑一次 | 降低历史轮数或模板字节 |
| A7 | newapi 的流式响应是 OpenAI 兼容 SSE（`data:` 行 + `[DONE]`） | newapi 是 OpenAI 兼容网关 | G1 第 7 步 | 走路径 B 并在 api 侧做格式转换 |
| A8 | API 容器能出网访问 `https://<newapi-host>` | 网关是公网地址 | 部署后 curl 一次 | 配出网代理或换内网地址 |
| A9 | cookie 经 `/api/chat/stream` 透传到 API 后 `auth` 宏能识别会话 | 与现有 BFF 同一 cookie 透传机制（`cookiePass`） | 迭代 1 冒烟 | 改用 Eden 客户端调用 |
| A10 | 索引 chat 设置的 `searchParameters` 不支持 `filter` | 已核对官方 OpenAPI 的 `ChatSearchParams` | 已核对 | 无（按 §8.3 限制处理） |

---

## 10. 迭代计划

角色：后端工程师、前端工程师、运维、评估员（验收）。批次串行，迭代 2 可与迭代 1 的后半段并行（用 mock SSE 对契约）。

| 批次 | 目标 | 负责人角色 | 前置依赖 | 交付物 | 完成条件（对应 §11 验收点） |
|---|---|---|---|---|---|
| 迭代 0：G1 验证门 | 判定路径 A 是否成立 | 后端工程师 + 运维 | `NEWAPI_API_KEY` 可用；Meilisearch 可达 | §2.6 八步的抓包与结论（A 或 B） | G1 第 1–8 步都有结果；第 7 步通过走 A，否则记录失败项并切 B |
| 迭代 1：API | `POST /chat/stream` 可用 | 后端工程师 | 迭代 0 | `apps/api/src/modules/chat/{index,model,service}.ts`；`apps/api/scripts/chat-setup.ts`；env 样例更新 | V1.1–V1.5、V2.1、V2.3、V2.4、V2.5 |
| 迭代 2：Web 壳与路由 | 页面可打开、可发问、能看到流 | 前端工程师（后端配合联调） | 迭代 1 的 §4.1 契约（可先 mock） | `pages/chat/index.tsx`、`api/chat.ts`、`components/chat/*` 骨架、`nav-config`、`is-personalized-path` | V3.1–V3.4 |
| 迭代 3：交互完整 | 停止、错误、降级、引用、多轮 | 前端工程师 | 迭代 2 | 状态机全量、来源卡片、错误卡片、安全 Markdown、滚动跟随 | V3.5、V4.1–V4.6 |
| 迭代 4：收尾与验收 | 可上线 | 后端工程师 + 运维；评估员验收 | 迭代 1–3 | 日志字段、限流与超时实测记录、部署说明（含 `chat-setup` 执行顺序）、G1 复跑记录 | V2.2、V5.1–V5.4、V6.1–V6.2；评估员逐项给出结论 |

批次之间的约定：

- 迭代 1 结束时冻结 §4.1 契约（字段只增不改，§4.7）。
- 迭代 2 用 mock SSE 开发，不依赖真实模型额度。
- 评估员只在迭代 4 做正式验收；每批的完成条件由对应负责人自测并留记录。
- 本表只覆盖 `/chat` 从无到有的四轮。会话列表存储与游客 20 次限额的迭代（数据层与迁移、游客路径、登录用户会话 CRUD、前端会话列表、收尾验收）见 `chat-history-spec.md` §11，排在迭代 1 之后衔接本表。

---

## 11. 验收清单

每条都写可观测的判定方式。评估员按组给结论（PASS / ISSUES / BLOCKED）。

### 需求 1 接口形态

| 编号 | 判定 |
|---|---|
| V1.1 | api 发出的请求体含 `model`、`stream: true`、`messages`、`tools`（三个 `_meili*` 工具的 schema 与官方文档一致）。抓包或单测断言 |
| V1.2 | 上游返回 501 时 api 返回 500 `internal_error` 并记 error 日志（本端始终发 `stream: true`）。用 mock 上游验证 |
| V1.3 | 路径 A 下 api 不直接调用 newapi 的 `/chat/completions`；`NEWAPI_BASE_URL` 只出现在 `chat-setup` 与 Meilisearch workspace 设置里。代码检索 + newapi 请求日志确认来源是 Meilisearch |
| V1.4 | `sources` 事件每条只含 §3.3 的 7 个字段。抓一次真实流比对 |
| V1.5 | §4.4 每一行至少一条 mock 用例覆盖。测试记录 |

### 需求 2 数据流

| 编号 | 判定 |
|---|---|
| V2.1 | `GET /indexes/galzy_games/settings/chat` 的 `hybrid.embedder = default`、`semanticRatio = 0.7`、`limit = 5`，与 env 一致 |
| V2.2 | 连续两轮提问，第二轮使用指代（如「那第二款呢」），回答能对上上一轮来源。人工会话记录 |
| V2.3 | 发送 20 条历史、单条 3000 字：api 截断，`done.nextHistory` 条数 ≤ 12、字节 ≤ 24 KiB。单测 + 抓包 |
| V2.4 | 请求结束后 DB 与 Redis 里没有对话正文，只有 `chat:rl:*`、`chat:inflight:*` 计数键 |
| V2.5 | mock 上游发两次 `sources`：来源按 id 合并去重，累计 ≤ 10 条 |

### 需求 3 页面与路由

| 编号 | 判定 |
|---|---|
| V3.1 | `GET /chat` 返回 200，HTML 含 `noindex`，响应头 `cache-control: no-store` |
| V3.2 | 桌面「工具」下拉与移动端工具分组都出现「AI 问答」，点击进入 `/chat` |
| V3.3 | 游客与登录用户都能发问（游客受 20 次限额）。`CHAT_GUEST_ENABLED=false` 时：未登录输入区是登录按钮、点示例问题跳 `/auth/login?return_to=/chat`、直接 POST `/api/chat/stream` 返回 401（等同修订前的判定）。游客路径的完整判定见 `chat-history-spec.md` §12 G2/G9 |
| V3.4 | 登录后可发送并看到流式回答与来源卡片 |
| V3.5 | 375×812 视口：输入区贴底、不遮挡最后一条消息、来源卡片横向滚动、页面无横向溢出 |

### 需求 4 交互

| 编号 | 判定 |
|---|---|
| V4.1 | 发送后 1 秒内出现「正在检索…」或首个事件；把 `CHAT_FIRST_BYTE_TIMEOUT_MS` 调到 500ms 并 mock 慢上游，触发 504 错误卡片 |
| V4.2 | 点停止后 300ms 内停止更新，已生成文本保留并标注「已停止生成」，服务端日志无 500 |
| V4.3 | mock 502、504、429、流中断四种场景，错误卡片文案与 §6.6 一致，带重试与普通搜索按钮，普通搜索链接正确 |
| V4.4 | mock `sources` 为空且回答为空 → 显示 `no_results` 文案与示例问题 |
| V4.5 | 空状态 4 条示例问题，点击即发送（游客也能直接发；`CHAT_GUEST_ENABLED=false` 时跳登录） |
| V4.6 | 回答含 `<img src=x onerror=alert(1)>`、`<script>`、`[x](javascript:alert(1))` 时，DOM 中无 script / img，危险链接不生成可点 `href` |

### 需求 5 配置

| 编号 | 判定 |
|---|---|
| V5.1 | env 清单与 §7.1 一致；根与 `apps/api` 的 `.env.example` 有占位，`NEWAPI_API_KEY` 为空 |
| V5.2 | 构建产物里检索不到 newapi 域名与 `NEWAPI_` 字样（`grep -r` 于 `apps/web/.furin/build` 与 `apps/web/src`） |
| V5.3 | 用假 key 跑一轮，响应体、事件、错误消息、日志里都不含该 key |
| V5.4 | `CHAT_ENABLED=false` 时 `/chat/stream` 返回 503 `chat_disabled`，页面显示「暂未开放」 |

### 需求 6 非目标

| 编号 | 判定 |
|---|---|
| V6.1 | 刷新 `/chat`：游客会话与消息仍在（浏览器本地），登录用户会话从 API 恢复；DB 只新增 `chat-history-spec.md` §2 的三张表，无上传与语音入口 |
| V6.2 | 请求与索引设置只涉及 `galzy_games`，没有其它索引 |

---

## 12. 参考资料

官方文档（抓取时间 2026-12-19）：

- Request a chat completion：<https://www.meilisearch.com/docs/reference/api/chats/request-a-chat-completion>
- Chats API（工具、SSE、错误、限制）：<https://www.meilisearch.com/docs/capabilities/agentic_search/advanced/chats_api>
- Update settings of a chat workspace：<https://www.meilisearch.com/docs/reference/api/chats/update-settings-of-a-chat-workspace>
- Get settings of a chat workspace：<https://www.meilisearch.com/docs/reference/api/chats/get-settings-of-a-chat-workspace>
- Reset the settings of a chat workspace：<https://www.meilisearch.com/docs/reference/api/chats/reset-the-settings-of-a-chat-workspace>
- List chat workspaces：<https://www.meilisearch.com/docs/reference/api/chats/list-chat-workspaces>
- Update chat（索引级设置）：<https://www.meilisearch.com/docs/reference/api/settings/update-chat>
- Configure experimental features：<https://www.meilisearch.com/docs/reference/api/experimental-features/configure-experimental-features>
- Render template：<https://www.meilisearch.com/docs/reference/api/render-templates/render-template>
- Display source documents：<https://www.meilisearch.com/docs/capabilities/agentic_search/how_to/display_source_documents>
- Handle errors and fallbacks：<https://www.meilisearch.com/docs/capabilities/agentic_search/how_to/handle_errors_and_fallbacks>
- Configure guardrails：<https://www.meilisearch.com/docs/capabilities/agentic_search/how_to/configure_guardrails>
- Optimize chat prompts：<https://www.meilisearch.com/docs/capabilities/agentic_search/how_to/optimize_chat_prompts>
- Document template best practices：<https://www.meilisearch.com/docs/capabilities/hybrid_search/advanced/document_template_best_practices>

仓库内依据：

- `apps/api/src/libs/meilisearch/index.ts`：`MeiliClient`
- `apps/api/src/modules/search/embedders.ts`：`DEFAULT_EMBEDDER_NAME`、`buildRestEmbedders`
- `apps/api/src/modules/search/service.ts`：`backfillImageUrls`、现有搜索实现
- `apps/api/src/modules/moderation/llm.ts`：现有 OpenAI 兼容 fetch 写法（路径 B 可复用）
- `apps/api/src/libs/redis/kv.ts`：`incrKv`
- `apps/web/src/api/search.ts`、`apps/web/src/lib/proxy-fetch.ts`：web 路由与流式取消保护
- `apps/web/src/lib/is-personalized-path.ts`、`apps/web/src/lib/cdn-cache.ts`
- `apps/web/src/components/header/nav-config.ts`
- `apps/web/src/lib/game-title.ts`：`preferredTitleFrom`
- `apps/web/src/components/SmartMarkdown.tsx`：含 `rehypeRaw`，不能用于模型输出

---

## 13. 变更记录

| 日期 | 版本 | 变更 |
|---|---|---|
| 2026-12-19 | v1 | 初稿：接口形态与适配归属、数据流、页面与路由、交互与状态、配置清单、非目标、假设、迭代计划、验收清单 |
| 2026-12-19 | v2 | 按 `docs/chat-history-spec.md` 修订：D2 改为游客可发问（20 次限额 + IP 兜底）；§1.4/§3.4/§8.1/§8.2 改为会话持久化（游客本地、登录入库）；§3.1/§3.5/§4.1/§4.4/§4.5/§6.1/§6.6 增补游客身份、限额、错误码与 `guestQuota`；§5.3/§5.4 改写为游客可发问并增会话侧栏；§7.1 增 6 个环境变量并改 `CHAT_RATE_LIMIT_PER_DAY` 默认值为 0；§11 的 V3.3/V6.1 随之改写 |
| 2026-12-19 | v3 | 按 `chat-history-spec.md` §13 的已确认决策定稿：`CHAT_RATE_LIMIT_PER_MIN` 与 `CHAT_GUEST_IP_PER_MIN` 默认值由 10 上调为 50（§4.5、§7.1）；游客身份维持 (浏览器 ID, IP) 组合键、不引入浏览器指纹（§4.5 游客段）；登录后本地游客会话不显示但保留、退出登录后可见（§5.3、§8.1） |
| 2026-12-20 | v4 | 按 `chat-history-spec.md` v3（§4.6、§12 G7）同步 §4.5 游客失败策略段：Redis 已启用但故障时，登录用户请求返回 409 `busy`（既有 `acquireChatLock` 行为，本特性不改），游客仍为 503 `guest_quota_unavailable` |
