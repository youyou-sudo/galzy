# chat 会话历史与游客提问限额规格

| 项 | 值 |
|---|---|
| 状态 | 已定稿 v4（2026-12-20）：v3 的 Q1–Q3 与游客身份结论不变（见 §13）；v4 按任务 #30 用户拍板的 D1–D5 增补 R1–R4 的数据层部分（新表 `galrc_chat_usage`、`galrc_ai_chat_settings`、迁移 0040 与删除置空、悬浮入口的会话/配额口径、移除 ChatHeader），见 §2.8–§2.9 与 §15；评审签字后进入迭代 1（照旧不进入实现直至签字） |
| 作者角色 | 规划师 |
| 适用仓库 | galzy（apps/api、apps/web、docs） |
| 依据 | 任务 #24 的用户已定决策；任务 #28 的用户确认（§13 Q1–Q3、游客身份）；任务 #30 的用户拍板（2026-12-20，D1–D5，§15）；`docs/chat-page-spec.md` v1 与 v5；PR #57（eta/task-21）现状代码，提交 `f05fa73`；仓库内 Drizzle 迁移流程（`AGENTS.md`、`apps/api/src/db/up.ts`） |
| 交付物 | 本文档（`docs/chat-history-spec.md`），并在 `docs/chat-page-spec.md` 中引用与修订冲突条目 |
| 关系 | 本文是 `docs/chat-page-spec.md` 的增补与修订：不改该文档的接口形态、数据流与交互约定，只增会话存储、游客身份、限额计数、会话 CRUD、前端会话列表与相应验收点 |

本文只写规格，不包含实现代码，也不代替评估员验收。标「已确认」的条目来自任务 #24 的用户决策；标「规划决策 P#」的是本文补定的实现口径；标「假设 A#」的是未验证事实，在 §9 汇总并写明依据与验证方法。

## 0. 原始需求与本规格的对应关系

| 原始需求（任务 #24「规格必须写清」） | 本规格条目 |
|---|---|
| 1 数据模型：会话/消息表结构、索引、外键与删除级联、迁移方式、消息与模型的映射 | §2（2.1–2.7） |
| 2 游客身份：浏览器 ID 的生成与保存、cookie 属性、首次访问如何建立 | §3（3.1–3.5） |
| 3 限额计数：key 构成、IP 取值与信任边界、存储介质与降级、原子性、累计不重置、清 cookie 后的 IP 维度阻断 | §4（4.1–4.9） |
| 4 接口：登录用户会话 CRUD、游客走同一条 `/chat/stream` 的历史上限与字段白名单、超限错误码与响应体、匿名请求的其他保护 | §5（5.1–5.7） |
| 5 前端：侧栏/抽屉交互、游客与登录用户 UI 差异、本地存储失败降级、刷新/切会话状态恢复、流式中途切换会话 | §6（6.1–6.9） |
| 6 安全：游客输入不进库、日志隐私、XSS、越权 | §7（7.1–7.6） |
| 7 §11 风格验收清单：游客与登录用户两条路径、限额边界（第 20 次成功、第 21 次拒绝、并发） | §12（M、G、U、S、F 五组） |
| 8 本期不做的事与已确认的决策 | §8、§13（Q1–Q3 与游客身份，已确认） |
| 9 任务 #30（2026-12-20）R1–R4：Chat 用量统计、大模型 API 配置入 DB、悬浮客服入口、移除顶部 ChatHeader | §2.8–§2.9、§15（数据模型、迁移、隐私）；`docs/chat-page-spec.md` §13（接口、页面、交互） |

---

## 1. 决策摘要

### 1.1 已确认（任务 #24 给定，不再讨论）

| 编号 | 决策 |
|---|---|
| 1.1.1 | 游客可以直接提问。原 `chat-page-spec.md` 的决策 D2「仅登录用户可发问」被本决策取代。 |
| 1.1.2 | 游客限额口径：每发一条消息（含追问）算 1 次；同一 (浏览器 ID, IP) 合计 20 次；打开 `/chat` 页面不计次。满 20 次后服务端拒绝，前端提示注册/登录。 |
| 1.1.3 | 游客会话与消息只保存在浏览器本地，服务端不落库。 |
| 1.1.4 | 登录用户不限次数，会话与消息保存到用户数据库（PostgreSQL / Drizzle），按用户隔离。 |
| 1.1.5 | 游客身份维持 `(browserId, ipHash)` 组合键，不引入真实浏览器指纹（任务 #28，用户选 A）。`browserId` 仍由 cookie `galzy_guest_id` 下发（§3.1、§3.2）。理由：VPN 与共享出口下多个用户共用一个 IP，只按 IP 认人会让一位游客用掉别人的额度。 |
| 1.1.6 | Q1 选 A：登录后侧栏只显示服务端会话；本地游客会话保留在浏览器里，退出登录后又能看到；不迁移、不删除。 |
| 1.1.7 | Q2 选 A：`CHAT_RATE_LIMIT_PER_DAY` 默认 `0`（不限），登录用户只保留每分钟上限，默认 `50` 次/分钟（`CHAT_RATE_LIMIT_PER_MIN`，原默认 10 上调）。 |
| 1.1.8 | Q3 选 A：IP 维度默认 60 次/UTC 日（`CHAT_GUEST_IP_DAILY_LIMIT`）+ 50 次/分钟（`CHAT_GUEST_IP_PER_MIN`，原 10 上调）；不启用「仅按 browserId」的二级上限（原选项 D）。 |

### 1.2 规划决策（本文补定，实现按此执行；有异议在评审时提出）

| 编号 | 决策 | 依据 |
|---|---|---|
| P1 | 游客会话与消息存 `localStorage`（不用 IndexedDB），键 `galzy.chat.guest.v1`。 | §6.4：游客累计最多 20 条提问，本地数据总量 < 500 KB；读写是整块 JSON，无需索引或游标；仓库已有 `useLocalStorageState` 同款降级写法；IndexedDB 异步事务对这一点数据量没有收益，还多一层失败模式。 |
| P2 | 浏览器 ID 存在 cookie `galzy_guest_id`，由 web 层（`/api/chat/*` 路由）下发，不由浏览器 JS 生成或读取。 | §3.1：`HttpOnly` 让页面脚本（含第三方脚本）读不到，降低泄露；cookie 由现有中继自动转发给 API，请求体里不需要也不接受浏览器 ID 字段。 |
| P3 | 20 次硬配额记在 PostgreSQL 表 `galrc_chat_guest_quota`（不记 Redis），IP 维度的分钟/日上限记 Redis。 | §4.2：「累计不重置」需要跨 Redis 重启、跨 API 副本仍然成立；仓库 Redis 只当短时原语用（`AGENTS.md`「Redis 使用（无业务缓存）」），不保证持久化。IP 维度的日窗口本来就是会重置的限流，沿用 `incrKv`。 |
| P4 | 硬配额在通过全部前置门禁后、发起上游请求之前原子扣减；若本轮在写出任何 SSE 事件之前失败，退回 1 次。 | §4.4：并发下必须「先扣后发」才不会超发；未产生任何事件的失败没有消耗 LLM 成本，不应计入。 |
| P5 | Redis 已启用但故障时，游客请求返回 503 `guest_quota_unavailable`（不静默放行）；Redis 未启用（开发模式）时游客的 IP 维度用进程内 Map 计数，硬配额照常查库。 | §4.6：游客可以匿名消耗真实 LLM 额度，静默放行等于无限额；已登录用户维持 `chat-page-spec.md` §4.5 的现有行为不变。 |
| P6 | 登录用户的 `POST /chat/stream` 仍由客户端提交 `history`（字段与上限沿用 §3.4），服务端在该轮结束时把这一轮的消息落库。 | 与现有契约兼容（`chat-page-spec.md` §4.1/§3.4 的 `history` 语义不变），游客与登录用户共用一条流式代码路径；跨设备恢复由客户端用 `GET /chat/conversations/:id` 重建 `history`。 |
| P7 | 登录用户的会话 CRUD 走仓库现有 BFF（`defineBff` + `bffFn`）；只有 `/api/chat/stream` 与 `/api/chat/quota` 是 web 原始路由。 | CRUD 是普通 JSON，BFF 已带 cookie 透传与注册表；流式与游客 cookie 下发需要直接控制响应头，留在 `apps/web/src/api/chat.ts`。 |
| P8 | 服务端不校验登录用户提交的 `history` 是否等于该会话已存消息。 | 伪造历史只影响用户自己的上下文与自己会话里落库的内容，不构成越权；校验需要逐条比对与额外查询，收益不足。见假设 A7。 |
| P9 | 允许删除会话，但删除正在流式生成的那条会话前，前端先确认并停止生成。服务端若在流结束落库时发现会话已被删除，跳过落库并记一条日志。 | §6.7、§7.4：避免外键冲突和「删除后又被写回来」。 |

### 1.3 本文修订的旧决策

| 旧条目（`chat-page-spec.md`） | 旧内容 | 修订后 |
|---|---|---|
| 决策摘要 1.3 / D2 / §5.3 | 仅登录用户可发问，未登录只有登录按钮 | 游客可直接提问，受 §4 的 20 次限额与 IP 维度上限约束；到限或游客功能关闭时才回到登录按钮 |
| 决策摘要 1.4 / §3.4 / §8.1 / §8.2 / V6.1 | 本期不做历史持久化，刷新即清空，DB 无新增表 | 登录用户会话与消息入库并可在侧栏切换；游客会话存浏览器本地；刷新不再清空 |
| §4.5 | 只有登录用户维度限流 | 增加游客维度（IP 分钟/日）与游客硬配额；登录用户日限默认改为不限，登录与游客的每分钟上限默认都是 50（§1.1.7、§1.1.8、§13） |
| §4.1 / §4.4 / §6.6 | 只有登录路径的错误码 | 增补 `guest_limit_reached`、`guest_ip_rate_limited`、`guest_quota_unavailable`、`conversation_not_found`、`conversation_limit_reached`、`payload_too_large` |

---

## 2. 数据模型（需求 1）

三张 v1 表（§2.1–§2.3）与两张 v4 新表（§2.8 `galrc_chat_usage`、§2.9 `galrc_ai_chat_settings`），全部在 `apps/api/src/db/schema/chat.ts`（并在 `apps/api/src/db/schema/index.ts` 导出 `export * from './chat'`）。表名沿用 `galrc_` 前缀，列名沿用仓库现有表的 camelCase 写法（如 `galrc_comments.userId`、`createdAt`）；`galrc_ai_chat_settings` 沿用 `galrc_ai_moderation_settings` 的 snake_case 列名（`api_base`、`api_key`、`chat_model`、`embedding_model`、`updated_at`），接口字段用 camelCase。

### 2.1 `galrc_chat_conversations`（登录用户会话）

| 列 | 类型 | 约束 / 默认 | 说明 |
|---|---|---|---|
| `id` | varchar(64) | PRIMARY KEY | 服务端生成的 UUID v4（`crypto.randomUUID()`），不接受客户端指定 |
| `userId` | varchar(255) | NOT NULL，外键 → `galrc_user(id)` ON DELETE CASCADE | 归属用户。类型与 `galrc_comments.userId` 一致，长度足以容纳 Better Auth 的 text id |
| `title` | varchar(120) | NOT NULL，DEFAULT '新对话' | 会话标题。业务上限 60 个字形（见 §5.2），列宽 120 是给迁移期与异常输入留余量 |
| `createdAt` | timestamptz | NOT NULL，DEFAULT now() | |
| `updatedAt` | timestamptz | NOT NULL，DEFAULT now() | 列表排序键。每轮落库、重命名时更新 |

索引：

- 主键 `(id)`。
- `idx_galrc_chat_conversations_user_updated`：`(userId, updatedAt DESC, id DESC)`。列表查询与键集游标（§5.2）都走这条索引，不需要额外排序。

### 2.2 `galrc_chat_messages`（登录用户消息）

| 列 | 类型 | 约束 / 默认 | 说明 |
|---|---|---|---|
| `id` | varchar(64) | PRIMARY KEY | 服务端生成的 UUID v4 |
| `conversationId` | varchar(64) | NOT NULL，外键 → `galrc_chat_conversations(id)` ON DELETE CASCADE | 会话删除时消息级联删除 |
| `seq` | integer | NOT NULL | 会话内序号，从 1 开始，按写入顺序递增 |
| `role` | varchar(16) | NOT NULL，CHECK `role IN ('user','assistant','tool')` | 与 `chat-page-spec.md` §3.4 允许的角色一致；`system` 永不落库 |
| `content` | text | NOT NULL，DEFAULT '' | 消息文本。`user` ≤ 2000 字符（`CHAT_MAX_MESSAGE_CHARS`）；`assistant` 为模型输出；`tool` 可以为空串 |
| `model` | varchar(64) | NULL | 仅 `assistant`：生成时的 `CHAT_MODEL` 取值，便于事后核对模型版本 |
| `finishReason` | varchar(16) | NULL，CHECK `finishReason IS NULL OR finishReason IN ('stop','length','aborted')` | 仅 `assistant`：`stop` / `length` 来自上游 `finish_reason`（映射规则同 `chat-page-spec.md` §4.3）；`aborted` 表示用户点停止时的部分回答 |
| `usage` | jsonb | NULL | 仅 `assistant`：`{ promptTokens, completionTokens }`，取自上游 `usage`（事件 `done.usage` 同源）。上游未给时为 NULL |
| `sources` | jsonb | NULL | 仅 `assistant`：`SourceItem[]`，每项只含 `chat-page-spec.md` §3.3 的 7 个字段，已按 id 去重、累计 ≤ 10。没有来源时为 NULL |
| `toolCalls` | jsonb | NULL | 仅 `role IN ('assistant','tool')` 的 Meilisearch 内部消息：`_meiliAppendConversationMessage` 的 `tool_calls` 原样保存，用于重建下一轮的 `history` |
| `toolCallId` | varchar(128) | NULL | 同上，`_meiliAppendConversationMessage` 的 `tool_call_id` |
| `createdAt` | timestamptz | NOT NULL，DEFAULT now() | |

索引与约束：

- UNIQUE `idx_galrc_chat_messages_conversation_seq`：`(conversationId, seq)`。读取一条会话按 `seq` 排序走这条唯一索引；`seq` 的唯一性也是并发写入的兜底。
- 主键 `(id)`。
- CHECK 约束是本仓库的第一次使用（现有 schema 没有 `check()`）；Drizzle 0.45 支持 `check()`，随迁移一起建。若评审不同意引入 CHECK，则 `role` 与 `finishReason` 由服务层白名单保证，并在 §7 记录该退化。

### 2.3 `galrc_chat_guest_quota`（游客配额，不含任何消息内容）

| 列 | 类型 | 约束 / 默认 | 说明 |
|---|---|---|---|
| `browserId` | varchar(64) | 主键组成 | 浏览器 ID（§3）。cookie 正常时为 UUID v4；无有效 cookie 时为 `ephemeral:<uuid>`（46 字符） |
| `ipHash` | varchar(64) | 主键组成 | `HMAC-SHA256(ip, CHAT_GUEST_HASH_SALT)` 的 hex，不存原始 IP（§4.1） |
| `used` | integer | NOT NULL，DEFAULT 0 | 该 (browserId, ipHash) 已消耗次数。业务上限由 `CHAT_GUEST_QUOTA_LIMIT`（默认 20）控制，不写死在表约束里 |
| `firstUsedAt` | timestamptz | NOT NULL，DEFAULT now() | |
| `lastUsedAt` | timestamptz | NOT NULL，DEFAULT now() | 用于保留期清理（§4.5） |

索引：

- 主键 `(browserId, ipHash)`。扣减与读取都按这对键做单行操作。
- `idx_galrc_chat_guest_quota_ip`：`(ipHash, lastUsedAt)`。供运维排查「某个 IP 下有多少浏览器 ID」。

这张表不存消息文本、不存会话 ID、不存历史，只有计数与两个标识。游客消息的原文只存在于浏览器本地（§7.1）。

### 2.4 关系与删除级联

```
galrc_user (id)
   │ 1:N  ON DELETE CASCADE
   ▼
galrc_chat_conversations (id, userId, title, createdAt, updatedAt)
   │ 1:N  ON DELETE CASCADE
   ▼
galrc_chat_messages (id, conversationId, seq, role, content, ...)

galrc_chat_guest_quota (browserId, ipHash, used, ...)   独立，无外键

galrc_chat_usage (id, userId NULL, conversationId NULL, guestKeyHash, model,
                  promptTokens, completionTokens, totalTokens, finishReason, createdAt)
   userId         → galrc_user(id)                    ON DELETE SET NULL（删用户行保留）
   conversationId → galrc_chat_conversations(id)      ON DELETE SET NULL（删会话行保留）

galrc_ai_chat_settings (id 恒为 1, enabled, api_base, api_key, chat_model,
                        embedding_model, updated_at)   单行配置表，独立，无外键
```

- 删除一个会话：`galrc_chat_messages` 的行随之删除（外键 CASCADE）；v4 起该会话的 `galrc_chat_usage` 行保留，`conversationId` 置 NULL（删除会话不丢统计）。应用层只删会话行，不再手工删消息。
- 删除一个用户：会话与消息全部随之删除（两级 CASCADE）；`galrc_chat_usage` 行保留，`userId` 置 NULL（后台排行归入「游客/已删除」，见 §15.1.2）。
- `galrc_chat_guest_quota` 与用户无关：游客登录或注册不会带走它，也不受用户删除影响（这是「累计不重置」的一部分）。
- `galrc_chat_usage` 的游客行没有会话外键（`conversationId` 恒为 NULL），与 `galrc_chat_guest_quota` 也无外键关系。
- `galrc_ai_chat_settings` 是单行配置表，不与任何表关联，删除用户或会话不影响它。

### 2.5 消息与模型的映射（存什么、不存什么）

| 数据 | 是否落库 | 说明 |
|---|---|---|
| 用户消息原文 | 存（`role='user'`） | 截断前的原文，但不超过 `CHAT_MAX_MESSAGE_CHARS`（2000 字符）；与请求体里的最后一条 user 消息同文 |
| 模型回答文本 | 存（`role='assistant'`） | 与前端收到的文本一致 |
| Meilisearch 内部消息（`_meiliAppendConversationMessage`） | 存（`role` 与 `tool_calls`/`tool_call_id`） | 下一轮的 `history` 需要它们才能保持上下文；它们本身就出现在现有 `done.nextHistory` 里 |
| 来源卡片（`sources`） | 存（`sources` jsonb） | 重开会话要重新显示来源卡片；只存 §3.3 归一化后的 7 个字段 |
| 模型名 | 存（`model`） | 换模型后能看出某条回答由哪个模型生成 |
| token 用量 | 存（`usage` jsonb），并另写一行 `galrc_chat_usage` | 上游给出就存，没有为 NULL（§2.8 同口径）；`galrc_chat_usage` 覆盖登录与游客，供后台统计（§15.1） |
| 游客 token 用量 | 存（`galrc_chat_usage`，`userId` NULL、`guestKeyHash`） | 只含模型名、三个 token 数、结束原因与浏览器 ID 哈希；不含问题/回答文本、来源、原始 IP（§2.8） |
| 结束原因 | 存（`finishReason`） | `stop` / `length` / `aborted` |
| 检索参数与进度（`_meiliSearchProgress` 的 `q`、`index_uid`、`call_id`） | 不存 | 临时状态：`call_id` 是上游一次性标识；搜索词可从用户消息复现；`status` 事件只是过程提示。少一份用户输入副本也少一份隐私面 |
| `status` / `sources` 的 `callId` / 上游原始文档 | 不存 | 与 §3.3 一致：只保留归一化字段 |
| 系统提示词、上游请求体与响应头、`MEILISEARCH_*` | 不存 | 不入库、不进响应。`NEWAPI_BASE_URL` / `NEWAPI_API_KEY` 的 DB 覆盖值只存在 `galrc_ai_chat_settings`（§2.9），读取永不回显 apiKey |
| 用户对会话的标题（用户改过的） | 存（`title`） | 重命名覆盖自动标题 |

### 2.6 每轮的落库内容（写入规则）

一轮请求落库的时机与内容按 §4.4 执行，具体形状：

1. 事务开始：`SELECT id FROM galrc_chat_conversations WHERE id = $1 AND "userId" = $2 FOR UPDATE`。无行说明会话已被删除：跳过落库，记一条 `persist_skipped` 日志，提交空事务结束（§1.2 P9）。
2. 取 `seq = COALESCE(MAX(seq),0)`（在同一事务里，已被第 1 步的行锁串行化）。
3. 写入顺序：请求 `history` 中的最后一条 user 消息（若该会话最后一条已存消息就是同文的 `role='user'`，则跳过，避免重试造成重复）→ `_meiliAppendConversationMessage` 追加的每条内部消息（按到达顺序）→ 最后的 `assistant` 消息（文本非空时）。
4. `UPDATE galrc_chat_conversations SET "updatedAt" = now()`；若 `title` 仍等于 '新对话' 且这是该会话第一条 user 消息，则同时把 `title` 设为该问题的前 30 个字形（不足 30 不截断，截断时末尾加 `…`）。取字形用 `Intl.Segmenter('zh', { granularity: 'grapheme' })`，运行时没有则退化为 `slice(0, 30)`。
5. 提交。

触发落库的三种结束方式：

| 结束方式 | 落库内容 |
|---|---|
| `done`（`stop` 或 `length`） | 第 3 步全部；`assistant.finishReason` 取 `done.reason` |
| 客户端断开（stop）且已收到部分文本 | user + 已追加的内部消息 + 部分文本（`finishReason='aborted'`）；部分文本为空则只落 user 与内部消息 |
| `error` 事件或上游失败 | 不落库（会话保持上一轮的状态）；客户端重试时第 3 步的「最后一条 user 同文跳过」规则保证不重复 |

### 2.7 迁移方式

沿用仓库现有 Drizzle 流程（`AGENTS.md`「Drizzle migration rules」）：

1. 在 `apps/api/src/db/schema/chat.ts` 写三张表，并在 `schema/index.ts` 导出。
2. `bun --cwd apps/api db:generate`。产物为 `apps/api/drizzle/0039_<随机名>.sql`（`meta/0039_snapshot.json` 与 `meta/_journal.json` 的新条目由 drizzle-kit 生成）。迁移文件不手写数据语句，只含 `CREATE TABLE`、`CREATE INDEX`、`ALTER TABLE ... ADD CONSTRAINT ... FOREIGN KEY ... ON DELETE CASCADE` 与 CHECK 约束。
3. 人工检查生成的 SQL：三张表名、`ON DELETE CASCADE` 出现两次（messages→conversations、conversations→users）、唯一索引 `(conversationId, seq)`、列表索引 `(userId, updatedAt DESC, id DESC)`、主键 `(browserId, ipHash)`。
4. `bun --cwd apps/api db:up`（`src/db/up.ts`，与启动自动迁移同一实现，幂等，日志表 `drizzle.__drizzle_migrations`）。
5. `bun --cwd apps/api db:check` 校验 schema 与迁移快照一致。
6. 禁用 `db:push` 与 `drizzle-kit migrate`（仓库已有规则）。
7. 回滚策略：三张表只被新代码读写，旧代码不引用它们。回滚部署时保留表与数据，不写删表迁移；重新上线后数据仍在。
8. 生产发布顺序：先 `db:up`（或依赖启动自动迁移）再滚动新 API 副本。空库上启动会自动建表，有 journal 的库只应用挂起项。

表定义草稿（规格的一部分，落地时写入 `apps/api/src/db/schema/chat.ts`）：

```ts
import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core'
import { users } from './auth'

export const chatConversations = pgTable(
  'galrc_chat_conversations',
  {
    id: varchar('id', { length: 64 }).primaryKey(),
    userId: varchar('userId', { length: 255 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 120 }).notNull().default('新对话'),
    createdAt: timestamp('createdAt', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userUpdatedIdx: index('idx_galrc_chat_conversations_user_updated').on(
      table.userId,
      table.updatedAt.desc(),
      table.id.desc(),
    ),
  }),
)

export const chatMessages = pgTable(
  'galrc_chat_messages',
  {
    id: varchar('id', { length: 64 }).primaryKey(),
    conversationId: varchar('conversationId', { length: 64 })
      .notNull()
      .references(() => chatConversations.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    role: varchar('role', { length: 16 }).notNull(),
    content: text('content').notNull().default(''),
    model: varchar('model', { length: 64 }),
    finishReason: varchar('finishReason', { length: 16 }),
    usage: jsonb('usage'),
    sources: jsonb('sources'),
    toolCalls: jsonb('toolCalls'),
    toolCallId: varchar('toolCallId', { length: 128 }),
    createdAt: timestamp('createdAt', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    conversationSeqUniq: uniqueIndex('idx_galrc_chat_messages_conversation_seq').on(
      table.conversationId,
      table.seq,
    ),
    roleCheck: check(
      'ck_galrc_chat_messages_role',
      sql`${table.role} in ('user', 'assistant', 'tool')`,
    ),
    finishReasonCheck: check(
      'ck_galrc_chat_messages_finish_reason',
      sql`${table.finishReason} is null or ${table.finishReason} in ('stop', 'length', 'aborted')`,
    ),
  }),
)

export const chatGuestQuota = pgTable(
  'galrc_chat_guest_quota',
  {
    browserId: varchar('browserId', { length: 64 }).notNull(),
    ipHash: varchar('ipHash', { length: 64 }).notNull(),
    used: integer('used').notNull().default(0),
    firstUsedAt: timestamp('firstUsedAt', { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp('lastUsedAt', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    pk: primaryKey({ name: 'pk_galrc_chat_guest_quota', columns: [table.browserId, table.ipHash] }),
    ipIdx: index('idx_galrc_chat_guest_quota_ip').on(table.ipHash, table.lastUsedAt),
  }),
)
```

迁移产物里必须能读到 `PRIMARY KEY ("browserId", "ipHash")`。

### 2.7.1 v4 增补的两张表与迁移 0040（2026-12-20）

1. 在 `apps/api/src/db/schema/chat.ts` 增 `chatUsage`（`galrc_chat_usage`，§2.8）与 `aiChatSettings`（`galrc_ai_chat_settings`，§2.9），import 补 `boolean`、`serial`；`schema/index.ts` 已导出 `./chat`，无需改动。
2. `bun --cwd apps/api db:generate`，产物 `apps/api/drizzle/0040_<随机名>.sql`（连同 `meta/0040_snapshot.json` 与 `meta/_journal.json` 新条目）。
3. 人工检查 SQL：
   - `galrc_chat_usage`：`id serial PRIMARY KEY`；`userId` 与 `conversationId` 两处 `REFERENCES ... ON DELETE SET NULL`；`ck_galrc_chat_usage_finish_reason` CHECK 含 `stop` / `length` / `aborted` / `error` 四值；`createdAt` 为 `timestamp with time zone NOT NULL DEFAULT now()`；索引 `idx_galrc_chat_usage_created (createdAt)` 与 `idx_galrc_chat_usage_user_created (userId, createdAt)`。
   - `galrc_ai_chat_settings`：`id integer PRIMARY KEY`，`enabled boolean NOT NULL DEFAULT false`，`api_base text NOT NULL DEFAULT ''`，`api_key text`（可空），`chat_model varchar(128) NOT NULL DEFAULT ''`，`embedding_model varchar(128) NOT NULL DEFAULT ''`，`updated_at timestamptz NOT NULL DEFAULT now()`。
4. `bun --cwd apps/api db:up`（幂等）→ `bun --cwd apps/api db:check` 无差异。
5. 回滚策略同 §2.7 第 7 步：两张表只被新代码读写，回滚部署保留表与数据，不写删表迁移。
6. 单行约束由服务层保证（保存用 `INSERT ... ON CONFLICT (id) DO UPDATE`，`id` 恒为 1），迁移不写数据语句；`updated_at` 由服务层写入 `now()`。

两张表的 Drizzle 定义草稿（落地时写入 `apps/api/src/db/schema/chat.ts`；import 补 `boolean`、`serial`）：

```ts
export const chatUsage = pgTable(
  'galrc_chat_usage',
  {
    id: serial('id').primaryKey(),
    userId: varchar('userId', { length: 255 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    guestKeyHash: varchar('guestKeyHash', { length: 64 }),
    conversationId: varchar('conversationId', { length: 64 }).references(
      () => chatConversations.id,
      { onDelete: 'set null' },
    ),
    model: varchar('model', { length: 128 }).notNull().default(''),
    promptTokens: integer('promptTokens'),
    completionTokens: integer('completionTokens'),
    totalTokens: integer('totalTokens'),
    finishReason: varchar('finishReason', { length: 16 }).notNull(),
    createdAt: timestamp('createdAt', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    createdIdx: index('idx_galrc_chat_usage_created').on(table.createdAt),
    userCreatedIdx: index('idx_galrc_chat_usage_user_created').on(
      table.userId,
      table.createdAt,
    ),
    finishReasonCheck: check(
      'ck_galrc_chat_usage_finish_reason',
      sql`${table.finishReason} in ('stop', 'length', 'aborted', 'error')`,
    ),
  }),
)

export const aiChatSettings = pgTable('galrc_ai_chat_settings', {
  id: integer('id').primaryKey(),
  enabled: boolean('enabled').notNull().default(false),
  apiBase: text('api_base').notNull().default(''),
  apiKey: text('api_key'),
  chatModel: varchar('chat_model', { length: 128 }).notNull().default(''),
  embeddingModel: varchar('embedding_model', { length: 128 })
    .notNull()
    .default(''),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
})
```

---

### 2.8 `galrc_chat_usage`（Chat 用量统计，R1.1）

每次提问一行，登录用户与游客都写。表结构：

| 列 | 类型 | 约束 / 默认 | 说明 |
|---|---|---|---|
| `id` | serial | PRIMARY KEY | 自增代理键 |
| `userId` | varchar(255) | NULL，外键 → `galrc_user(id)` ON DELETE SET NULL | 登录用户行的用户 id；游客行为 NULL；删除用户后置 NULL，行保留 |
| `guestKeyHash` | varchar(64) | NULL | 游客行的浏览器 ID 哈希：`sha256(browserId)` 的 64 位 hex（与 §7.2 日志 `guestKey` 同一哈希，这里取全长 64 位）；登录用户行为 NULL。不存原始 browserId 与 IP |
| `conversationId` | varchar(64) | NULL，外键 → `galrc_chat_conversations(id)` ON DELETE SET NULL | 登录用户行的会话 id；删除会话后置 NULL，统计不丢。游客行为 NULL（游客 conversationId 只在浏览器本地，不落库） |
| `model` | varchar(128) | NOT NULL，DEFAULT '' | 本轮实际使用的对话模型（DB `chatModel` 回落 `CHAT_MODEL` 的生效值，见 `chat-page-spec.md` §13.2.2） |
| `promptTokens` | integer | NULL | 上游 `done.usage.promptTokens`；上游未给为 NULL |
| `completionTokens` | integer | NULL | 上游 `done.usage.completionTokens`；上游未给为 NULL |
| `totalTokens` | integer | NULL | `promptTokens` 与 `completionTokens` 都有时为两者之和；上游单独给 total 时取上游值；都没有为 NULL |
| `finishReason` | varchar(16) | NOT NULL，CHECK `finishReason IN ('stop','length','aborted','error')` | 结束原因，映射见 `chat-page-spec.md` §13.1.2 |
| `createdAt` | timestamptz | NOT NULL，DEFAULT now() | 带时区；取请求受理时刻（提问发生时间），不是写行时刻 |

索引：

- 主键 `(id)`。
- `idx_galrc_chat_usage_created`：`(createdAt)`。时间段统计的范围过滤与按日分桶走这条索引。
- `idx_galrc_chat_usage_user_created`：`(userId, createdAt)`。用户排行的分组与时间范围过滤走这条索引。

规则：

- 写入时机与结束方式映射见 `chat-page-spec.md` §13.1.2；通过全部门禁的每一轮在结束时写 1 行（含 `done`、`aborted`、`error`），门禁拒绝的请求不写。
- 与 `galrc_chat_guest_quota` 独立：不参与配额扣减或退回；游客配额退回的那一轮仍记 1 行 `finishReason='error'`。
- 写入不绑在会话落库事务上，独立 INSERT；若会话已被删导致 `conversationId` 外键冲突，降级为 `conversationId = NULL` 重试一次。写入失败只记 `chat_usage_write_failed` 日志（含 `requestId`），不改变已完成的响应。
- 不含问题文本、回答文本、来源、原始 IP 或原始 browserId；`guestKeyHash` 不可逆。
- 不设读缓存（仓库规则），统计查询直连 PostgreSQL；本期不做清理任务，行不删。
- 删除用户 / 会话不删行（两处 `ON DELETE SET NULL`），后台排行把 `userId IS NULL` 的行统一归入「游客/已删除」（§15.1.2）。

### 2.9 `galrc_ai_chat_settings`（大模型 API 配置，R2.1）

单行表，`id` 恒为 1，形状沿用 `galrc_ai_moderation_settings`（列 snake_case、接口 camelCase）：

| 列 | 接口字段 | 类型 | 约束 / 默认 | 说明 |
|---|---|---|---|---|
| `id` | — | integer | PRIMARY KEY，恒为 1 | 单行；保存用 `INSERT ... ON CONFLICT (id) DO UPDATE`，重复保存不产生第二行 |
| `enabled` | `enabled` | boolean | NOT NULL，DEFAULT false | 聊天总开关；行存在时生效值取行（不回落到 env），见 `chat-page-spec.md` §13.2.2 |
| `api_base` | `apiBase` | text | NOT NULL，DEFAULT '' | 大模型网关基址（占位示例 `https://<your-newapi-host>/v1`）；空串回落 `NEWAPI_BASE_URL` |
| `api_key` | `apiKey`（只写） | text | NULL | 网关密钥；NULL 或空串回落 `NEWAPI_API_KEY`；读取接口与方法返回的视图都不含明文，只回 `hasApiKey` |
| `chat_model` | `chatModel` | varchar(128) | NOT NULL，DEFAULT '' | 对话模型；空串回落 `CHAT_MODEL` |
| `embedding_model` | `embeddingModel` | varchar(128) | NOT NULL，DEFAULT '' | 嵌入模型；空串回落 `CHAT_EMBED_MODEL`（默认 `BAAI/bge-m3`） |
| `updated_at` | `updatedAt` | timestamptz | NOT NULL，DEFAULT now() | 每次保存更新 |

- 无额外索引（主键查询单行）；不与其它表关联，删除用户或会话不影响它。
- `apiKey` 三态保存、回显规则、`getChatConfig()` 合并与 Meilisearch 推送见 `chat-page-spec.md` §13.2；API 与迁移操作口径见 §15.2。
- `api_key` 明文存库（与 `galrc_ai_moderation_settings.api_key` 同级别），数据库备份包含密钥，运维须知悉（§7.6）。

---

## 3. 游客身份（需求 2）

**已确认（任务 #28，用户选 A）：游客身份维持 `(browserId, ipHash)` 组合键，不引入真实浏览器指纹。** 这是本节与 §4 全部计数口径的前提，不再讨论。

- 组合键两半缺一不可：`browserId` 来自 cookie `galzy_guest_id`（§3.1、§3.2），`ipHash` 来自客户端 IP（§3.3）。硬配额 `(browserId, ipHash)` 记 PostgreSQL，IP 维度（每 UTC 日 60 次、每分钟 50 次）记 Redis（§4.1）。
- 不按 IP 单独认人的理由：VPN 与共享出口（校园网、公司 NAT、运营商 CGNAT）下多个用户共用一个 IP。只按 IP 认人时，一个人用完额度就挡住了同一出口的所有人。
- 不引入真实浏览器指纹的理由：指纹要用 canvas、字体、UA 组合这类跨站可识别的设备特征，为了挡住「清 cookie + 换 IP」这条路径而新增一份长期标识与隐私面；这条路径已由 IP 维度上限与登录用户不受限部分承接。
- 代价：清 cookie 会得到新的 `(browserId, ipHash)` 键，共享出口按 IP 池共享 60 次/日。两者都由已确认决策接受，见 §4.8 与假设 A3、A11。

### 3.1 浏览器 ID 的载体：cookie `galzy_guest_id`

| 项 | 值 |
|---|---|
| 名字 | `galzy_guest_id` |
| 值 | UUID v4（小写，36 字符），服务端 `crypto.randomUUID()` 生成 |
| 校验 | 服务端按 `^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$` 校验，不符视为缺失 |
| `Path` | `/` |
| `Max-Age` | `31536000`（365 天；在 Chrome 400 天上限以内） |
| `HttpOnly` | 是（浏览器 JS 读不到，`document.cookie` 里不出现） |
| `SameSite` | `Lax` |
| `Secure` | 请求协议为 https 时加；本地 http 开发不加 |
| `Domain` | 不设（host-only，不跨子域共享） |

选择 cookie 而不是 localStorage 作为身份载体的理由（规划决策 P2）：

1. `HttpOnly` 让页面脚本与第三方脚本拿不到它，减少追踪标识泄露面；localStorage 里的 ID 任何脚本都能读。
2. 现有 web 中继已经把 `cookie` 头原样转发给 API（`apps/web/src/api/chat.ts`），不需要新增字段，请求体里也就不存在「客户端可以随便填的浏览器 ID」。
3. 由服务端下发意味着同一份值同时被 API 与 web 看到，排障时看 cookie 头即可判断身份。

### 3.2 下发与首次访问

- 下发方是 web 层，具体在两个原始路由：`POST /api/chat/stream` 与 `GET /api/chat/quota`（`apps/web/src/api/chat.ts`）。理由是这两个路由是游客唯一会打的接口，且都需要自定义响应头；页面路由不需要承担这件事。
- 规则（两个路由同一实现）：
  1. 读请求 `cookie` 头里的 `galzy_guest_id`。值合法 → 沿用，不下发 `Set-Cookie`（避免每次请求把有效期往后滑）。
  2. 缺失或不合法 → 生成新 UUID，转发给 API 时用 `galzy_guest_id=<新值>` 覆盖/追加到 `cookie` 头，并在 web 响应上写 `Set-Cookie: galzy_guest_id=<新值>; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax`（https 时补 `; Secure`）。流式响应在首个字节前就会把响应头写出去，`Set-Cookie` 与 SSE 可以共存。
  3. 请求里带 better-auth 会话 cookie（匹配 `/(?:^|; )(?:__Secure-)?better-auth\./`，与 `apps/web/src/server/auth/server-session.ts` 同口径）→ 不下发游客 cookie（已登录用户不需要追踪标识）。
- 浏览器禁用 cookie 时：每个请求都会拿到一个新 ID，硬配额（§4.1）对这类用户实际不起作用，只剩 IP 维度上限（§4.8 与假设 A6）。这是明确接受的取舍，不额外拦截。
- API 侧：`browserId` 只从转发的 `cookie` 头取；取不到合法值时用 `ephemeral:<uuid>`（每次请求一个新的），**不接受请求体里的任何浏览器 ID 字段**。

### 3.3 客户端 IP 的取值与信任边界

- API 侧的取值函数与 `apps/api/src/modules/views/index.ts` 的 `getClientIp` 完全相同：先读 `x-client-ip` 头（截断到 64 字符），没有则回退 `server.requestIP(request)` 的 socket 地址；都没有则为 `null`。
- `x-client-ip` 由 web 中继写入，值是 `apps/web/src/lib/request-context.ts` 的 `getClientIp()`：`CF-Connecting-IP` 优先，其次 `X-Forwarded-For` 的第一段。中继必须**覆盖**该头而不是追加（客户端自带的 `x-client-ip` 被丢弃）。
- 信任边界（明确写下来）：
  - API 只在「请求来自 web 中继」的前提下信任 `x-client-ip` 与 `galzy_guest_id`。API 端口不得直接暴露到公网（现有部署假设，见假设 A1）。
  - API 从不读取请求自带的 `x-forwarded-for`、`x-real-ip`、`cf-connecting-ip`；这些头只由 web 层解释，而 web 层位于 Cloudflare 之后（假设 A2）。
  - 取不到 IP 时用字符串 `"unknown"` 参与哈希与计数（保守处理），并在日志里记一条 `client_ip_missing` 警告。此时所有取不到 IP 的游客共享同一个 IP 桶，需要运维修正代理头配置。
- `ipHash = HMAC-SHA256(ip, CHAT_GUEST_HASH_SALT)` 的 hex（64 字符）。`CHAT_GUEST_HASH_SALT` 未设置时回落 `BETTER_AUTH_SECRET`（仓库已有必填项）。数据库与 Redis 键里只出现 `ipHash`，不出现原始 IP。

### 3.4 身份判定顺序（`POST /chat/stream` 与 `GET /chat/quota` 共用）

| 序 | 请求特征 | 结论 | 后续 |
|---|---|---|---|
| 1 | 带 better-auth 会话 cookie，`auth.api.getSession` 返回用户 | 登录用户 | 走 §5.2 的会话归属校验，不受游客限额约束 |
| 2 | 带 better-auth 会话 cookie，`getSession` 为空（过期/失效） | 401 `unauthenticated` | 保持 `chat-page-spec.md` §4.1/§6.6 的现有行为：前端跳登录 |
| 3 | 不带 better-auth 会话 cookie，`CHAT_GUEST_ENABLED=true`（默认） | 游客 | 取 `browserId` 与 `ipHash`，走 §4 限额 |
| 4 | 不带 better-auth 会话 cookie，`CHAT_GUEST_ENABLED=false` | 401 `unauthenticated` | 页面输入区回到「登录后提问」按钮（与旧 D2 行为一致） |

### 3.5 游客身份不承载的东西

- 浏览器 ID 不是登录凭证：不能用来读取任何服务端数据；游客没有会话记录可读（服务端没有游客会话）。
- 它不写进数据库以外的任何外部系统；日志里只出现 `guestKey = sha256(browserId) 前 16 位 hex`（§7.2）。
- 服务端不因浏览器 ID 变化而退回任何配额；清 cookie 的后果见 §4.8。

---

## 4. 限额计数（需求 3）

### 4.1 计数维度与键

| 维度 | 键 | 上限（环境变量，默认） | 存储 | 作用 |
|---|---|---|---|---|
| 硬配额（用户决策的唯一额度） | `(browserId, ipHash)` | 累计 20 次（`CHAT_GUEST_QUOTA_LIMIT=20`） | PostgreSQL `galrc_chat_guest_quota` | 游客的同一条消息额度：累计、不重置 |
| IP 日上限 | `ipHash` | 60 次 / UTC 日（`CHAT_GUEST_IP_DAILY_LIMIT=60`） | Redis `chat:guest:rl:ip:day:{ipHash}:{YYYY-MM-DD}`，TTL 86400s | 清 cookie 或禁 cookie 时的兜底 |
| IP 分钟上限 | `ipHash` | 50 次 / 分钟（`CHAT_GUEST_IP_PER_MIN=50`） | Redis `chat:guest:rl:ip:min:{ipHash}:{floor(now/60000)}`，TTL 60s | 突发保护 |
| 游客在途并发 | `browserId` | 1 条在途流 | Redis 锁 `chat:inflight:guest:{browserId}`，TTL 90s | 防同一浏览器并发刷 |

- 分钟/日窗口的口径与 `chat-page-spec.md` §4.5 完全一致（UTC 自然日，键里带日期，首次自增时设 TTL）。
- 20 次的口径（已确认 1.1.2）：一条 `POST /chat/stream` 请求被接受即算 1 次，含追问、含点「重试」重发的同一条问题；打开 `/chat`、刷新、切换会话、`GET /chat/quota`、重命名、删除都不计次；被前置门禁拒绝的请求（400/401/404/409/413/429）不计次；在写出任何 SSE 事件前失败的请求按 §4.4 退回。

### 4.2 为什么硬配额放数据库、IP 维度放 Redis

- 「累计不重置」要求跨 Redis 重启、跨 API 副本、跨部署都成立。仓库的 Redis 只承诺非缓存原语（`AGENTS.md`：锁、幂等、限流、队列），本地 compose 开了 AOF（`docker-compose.local.yml`），生产实例的持久化配置不在仓库里，不能作为「永不重置」的依据。
- 20 次是一个小额度、低频、强一致的计数器，正好是一次单行 upsert 的成本；放在 PostgreSQL 里与用户数据同库，事务与备份都跟着走。
- IP 分钟/日上限是短时窗口的限流，与 `chat:rl:*` 同类，继续用 `apps/api/src/libs/redis/kv.ts` 的 `incrKv`，复用现有原语与故障策略。

### 4.3 原子性（并发不能都拿到第 19 次）

扣减用一条语句完成，不做「先 SELECT 再 UPDATE」：

```sql
INSERT INTO galrc_chat_guest_quota ("browserId", "ipHash", used, "firstUsedAt", "lastUsedAt")
VALUES ($1, $2, 1, now(), now())
ON CONFLICT ("browserId", "ipHash") DO UPDATE
  SET used = galrc_chat_guest_quota.used + 1,
      "lastUsedAt" = now()
  WHERE galrc_chat_guest_quota.used < $3
RETURNING used;
```

- 返回一行 `used` → 放行，并把 `used` 返回给本轮（`done.guestQuota` 用）。
- 不返回任何行 → 该键已到上限（`used >= $3`）→ 拒绝，返回 429 `guest_limit_reached`。
- 并发语义：`ON CONFLICT DO UPDATE` 会对目标行加行锁，`WHERE` 在锁内对最新已提交版本重新判断（PostgreSQL Read Committed 的 EvalPlanQual）。因此当 `used = 18` 时同时来 3 个请求，恰好两个拿到 19 与 20，第三个因 `used < 20` 不成立而不返回行。软件上不做任何读改写，也就不用额外加 `SELECT ... FOR UPDATE`。
- `$3` 取 `CHAT_GUEST_QUOTA_LIMIT`。该值 ≤ 0 时按 1 处理（不允许把额度调成无限）。
- 用 Drizzle 表达：`.onConflictDoUpdate({ target: [t.browserId, t.ipHash], set: { used: sql`${t.used} + 1`, lastUsedAt: sql`now()` }, setWhere: sql`${t.used} < ${limit}` }).returning({ used: t.used })`；落地时若 Drizzle 生成的 `setWhere` 与预期不符，改用 `db.execute(sql`...`)` 写同一条语句。

### 4.4 扣减时机与失败退回

在 `POST /chat/stream` 的门禁链里，顺序固定为（等价于 `chat-page-spec.md` §3.1 第 3 步的细化）：

| 序 | 门禁 | 不通过时 |
|---|---|---|
| 1 | `CHAT_ENABLED` | 503 `chat_disabled`（现有） |
| 2 | 身份判定（§3.4） | 401 `unauthenticated` |
| 3 | 请求体校验与历史裁剪（§5.3） | 400 `bad_request` / 413 `history_too_large` / 413 `payload_too_large` |
| 4 | 登录用户：会话归属校验（§5.2） | 404 `conversation_not_found` |
| 5 | 限流（登录用户 §4.5 现有；游客 IP 分钟/日） | 429 `user_rate_limited` / `guest_ip_rate_limited` |
| 6 | 在途锁（登录 `chat:inflight:{userId}`；游客 `chat:inflight:guest:{browserId}`） | 409 `busy` |
| 7 | 游客硬配额扣减（§4.3） | 429 `guest_limit_reached` |
| 8 | 调上游（现有 §4.3/§4.6） | 现有错误映射；游客退回 1 次 |
| 9 | 写出 SSE 事件 | — |

- 退回规则：本轮已经扣减（第 7 步成功）但**一个 SSE 事件都没写给浏览器**就结束时（上游 4xx/5xx、首字节超时、重试耗尽、客户端在首事件前断开、`chat_disabled` 之类的上游配置错误），执行
  `UPDATE galrc_chat_guest_quota SET used = GREATEST(used - 1, 0) WHERE "browserId" = $1 AND "ipHash" = $2`。
  每个请求用 `consumed` / `refunded` 两个布尔量保证最多退一次。
- 只要写出了至少一个事件（哪怕只是一条 `status`），就不退回：上游已经为这次检索或生成花了额度。
- 登录用户没有这一维度，第 7 步跳过。

### 4.5 「累计不重置」的语义与数据保留

- `used` 没有时间窗口：同一 `(browserId, ipHash)` 在第 1 天用掉 19 次、第 100 天用掉第 20 次，之后就一直是 429。
- `used` 不会因为 cookie 的 `Max-Age` 到期而清零（cookie 到期只会换一个新的 `browserId`，那是另一个键，见 §4.8）。
- 保留期：`lastUsedAt` 早于 400 天的行可以由运维清理（提供一条 `DELETE FROM galrc_chat_guest_quota WHERE "lastUsedAt" < now() - interval '400 days'` 的手工/定时语句）。400 天 > cookie 的 365 天，所以清理不会让任何仍在使用中的身份重置配额。本期不新增定时任务，清理语句写进运维说明。
- 首行写入失败（DB 不可用）按 §4.6 拒绝，不放行。

### 4.6 存储不可用时的降级与失败策略（不静默放行）

| 情形 | 游客 | 登录用户 |
|---|---|---|
| Redis 被配置关闭（`REDIS_ENABLED=false` 或非生产默认） | IP 分钟/日维度改用**进程内 Map** 计数（同一个固定窗口与上限、键数上限 10000 条、超限淘汰最旧）；硬配额仍走数据库，照常生效。启动时记一条 warn | 维持 `chat-page-spec.md` §4.5：跳过限流与并发检查 |
| Redis 已启用但连接失败/超时（`incrKv` / `acquireLockKv` 抛错） | **拒绝**：503 `guest_quota_unavailable`，正文「游客提问暂时不可用，登录后可继续」，记 error 日志（含 requestId 与 `guestKey`，不含消息原文） | 维持现状（本特性不改）：`checkRateLimit` 的 `incrKv` 经 `safeRedisOp` 降级为 `0`，不触发 429；随后 `acquireChatLock` → `acquireLockKv` 经 `safeRedisOp` 降级为 `false`，请求返回 409 `busy`（「上一个回答还在生成」） |
| PostgreSQL 不可用（配额 upsert 抛错） | **拒绝**：503 `guest_quota_unavailable`，记 error 日志 | 会话读写失败：`/chat/stream` 在流开始前返回 500 `internal_error` 且不扣上游 |
| 游客配额写入成功、上游失败 | 按 §4.4 退回 | — |

> 实现提示：`apps/api/src/libs/redis/kv.ts` 现有的 `incrKv` 通过 `safeRedisOp` 把故障吞成 `0`。游客路径不能直接用它的返回值判断，需要一个能区分「Redis 关闭」与「Redis 故障」的调用（新增 `incrKvStrict` 或给 `safeRedisOp` 增加 throw 选项），`REDIS_ENABLED=false` 走进程内 Map，`REDIS_ENABLED=true` 且抛错走 503。这是本规格要求改动的唯一既有基础函数。

### 4.7 门禁链与幂等

- 第 5、6 步（限流、在途锁）在硬配额之前：被限流或并发拒绝的请求不消耗配额。
- 第 7 步在发起上游之前：绝不会出现「已经调了模型才发现超额」。
- 同一个请求重发（用户点重试、浏览器重连）是一次新请求：第 7 步再扣 1 次，不幂等。理由是每次重试都会重新调用上游产生 token 成本。

### 4.8 清除 cookie 后只剩 IP 维度时如何阻断

- 清掉 `galzy_guest_id` 后，下一次请求拿到新 `browserId`，`(browserId, ipHash)` 是新键，硬配额从 0 开始。这是用户已定键的必然结果，按已确认决策接受（见假设 A3）。
- 阻断由 IP 维度承担：
  - 同一 `ipHash` 每 UTC 日最多 60 次游客提问（`CHAT_GUEST_IP_DAILY_LIMIT`），第 61 次返回 429 `guest_ip_rate_limited`，带 `Retry-After`（到下一个 UTC 0 点的秒数）。
  - 同一 `ipHash` 每分钟最多 50 次（`CHAT_GUEST_IP_PER_MIN`），超限返回同样的 `429 guest_ip_rate_limited`，`Retry-After` 为分钟窗口剩余秒数。
  - 因此单个 IP 每天最多换来 60 次游客提问，脚本靠清 cookie 刷量被压在 60 次/日。
- 代价：同一出口 IP 的多位游客（校园网、公司 NAT、运营商 CGNAT）共享 60 次/日。到限后页面提示登录，登录用户不受此限。数值由用户确认为 60 次/日 + 50 次/分钟，见 §13 Q3。

### 4.9 剩余次数的读取

- `GET /chat/quota`（§5.5）只读一次主键查询，不扣减、不写库：`SELECT used FROM galrc_chat_guest_quota WHERE "browserId" = $1 AND "ipHash" = $2`，无行时 `used = 0`。
- `remaining = max(CHAT_GUEST_QUOTA_LIMIT - used, 0)`。IP 维度的余量不返回给前端（它是防滥用兜底，触发时由错误码解释）。
- `done` 事件新增可选字段 `guestQuota: { limit, used, remaining }`（只对游客出现），前端据此更新显示，不需要再打一次 quota 接口；符合 `chat-page-spec.md` §4.7「事件字段只增不改」。

---

## 5. 接口契约（需求 4）

### 5.1 路由总览

| 层 | 方法与路径 | 鉴权 | 用途 |
|---|---|---|---|
| API | `POST /chat/stream` | 登录用户或游客 | 流式问答（契约沿用 `chat-page-spec.md` §4.2，增减见 §5.3） |
| API | `GET /chat/quota` | 登录用户或游客 | 游客剩余次数（§4.9） |
| API | `GET /chat/conversations` | 仅登录用户 | 会话列表 |
| API | `POST /chat/conversations` | 仅登录用户 | 新建会话 |
| API | `GET /chat/conversations/:id` | 仅登录用户 | 读取一个会话及其消息 |
| API | `PATCH /chat/conversations/:id` | 仅登录用户 | 重命名 |
| API | `DELETE /chat/conversations/:id` | 仅登录用户 | 删除（级联删消息） |
| web | `POST /api/chat/stream` | 透传 cookie + 补游客 cookie + `x-client-ip` | 现有中继，见 §5.5 |
| web | `GET /api/chat/quota` | 同上 | 游客剩余次数中继 |
| web BFF | `chat/conversations.*`（`bffFn`） | 透传 cookie | 会话 CRUD 的同源入口（§5.5） |
| API | `GET /chat/admin/usage/series`、`GET /chat/admin/usage/users` | 仅管理员（`isAdmin`） | 用量统计（`chat-page-spec.md` §13.1.3） |
| API | `GET /chat/admin/settings`、`PUT /chat/admin/settings` | 仅管理员（`isAdmin`） | 模型与网关配置读写（`chat-page-spec.md` §13.2.1） |

API 模块位置：`apps/api/src/modules/chat/`（现有 `index.ts` / `model.ts` / `service.ts`）；会话 CRUD 可以拆到 `apps/api/src/modules/chat/conversations.ts` 并在 `index.ts` 里挂到同一个 `/chat` 前缀下，避免 `service.ts` 继续膨胀。

### 5.2 登录用户会话 CRUD

共同约定：

- 全部要求有效会话（`auth.api.getSession`）。未登录返回 401，响应体沿用 `{ code: "unauthenticated", message, requestId }`（现有 `chatErrorResponse` 形状）。
- 所有查询都带 `userId = session.user.id` 条件；命中 0 行统一返回 404 `conversation_not_found`（不使用 403，不泄露「存在但不属于你」）。
- 所有的时间字段为 ISO 8601 UTC 字符串（`toISOString()`）。
- 所有错误响应体形状与 `chat-page-spec.md` §4.1 一致：`{ code, message, requestId }`。

**`GET /chat/conversations?limit=20&cursor=<opaque>`**

- `limit`：1–50，默认 20；越界或非数字 → 400 `bad_request`。
- `cursor`：不透明字符串（服务端生成 `base64url(updatedAt 的毫秒时间戳|id)`）；不合法 → 400 `bad_request`。
- 查询：`WHERE "userId" = $1 AND ("updatedAt", id) < ($cursorUpdatedAt, $cursorId) ORDER BY "updatedAt" DESC, id DESC LIMIT $limit + 1`。取 `limit + 1` 行判断是否还有更多。
- 200 响应：

```json
{
  "items": [
    { "id": "0d9f…", "title": "有没有时间循环题材的纯爱游戏？", "createdAt": "2026-12-19T15:20:00.000Z", "updatedAt": "2026-12-19T15:21:30.000Z" }
  ],
  "nextCursor": null
}
```

**`POST /chat/conversations`**

- 请求体：`{ "title"?: string }`。`title` 省略或为空串 → `新对话`；否则 `trim()`、去控制字符、按字形截断到 60，超过时直接 400 `bad_request`（客户端不该提交超长标题，截断只在自动标题时发生）。非字符串 → 400。
- 配额：单用户会话数达到 `CHAT_MAX_CONVERSATIONS_PER_USER`（默认 200）时返回 409 `conversation_limit_reached`。
- 201 响应：`{ id, title, createdAt, updatedAt }`。`id` 由服务端生成（UUID v4）。
- 新建的会话还没有任何消息；它只在客户端发送第一条消息后才有 `galrc_chat_messages` 行。

**`GET /chat/conversations/:id`**

- 查询参数：`limit`（1–500，默认 200）表示最多返回最近多少条消息。
- 200 响应：

```json
{
  "conversation": { "id": "0d9f…", "title": "…", "createdAt": "…", "updatedAt": "…" },
  "messages": [
    { "id": "…", "seq": 1, "role": "user", "content": "有没有时间循环题材的纯爱游戏？", "model": null, "finishReason": null, "usage": null, "sources": null, "createdAt": "…" },
    { "id": "…", "seq": 2, "role": "assistant", "content": "可以看看下面这几部…", "model": "deepseek-v4.1-flash-1214", "finishReason": "stop", "usage": { "promptTokens": 1515, "completionTokens": 197 }, "sources": [ /* SourceItem，§3.3 的 7 字段 */ ], "createdAt": "…" },
    { "id": "…", "seq": 3, "role": "tool", "content": "…", "tool_call_id": "call_1", "toolCalls": null, "createdAt": "…" }
  ],
  "hasMore": false
}
```

- 消息按 `seq` 升序；返回的是**最近 `limit` 条**（先取 `ORDER BY seq DESC LIMIT limit`，再反转为升序），`hasMore` 表示还有更早的消息。
- `role = 'tool'` 的行与带 `toolCalls` 的 assistant 行**照常返回**，因为客户端要用它们重建下一轮的 `history`（这与现有 `done.nextHistory` 的内容一致）；界面只渲染 `role IN ('user','assistant')` 且 `content` 非空的消息（§6.3）。
- `sources` 字段在读出时按 §3.3 的 7 字段白名单再过滤一次（防脏数据进前端）。

**`PATCH /chat/conversations/:id`**

- 请求体：`{ "title": string }`，必填；`trim()` 后 1–60 个字形，否则 400 `bad_request`。
- 200 响应：更新后的 `{ id, title, createdAt, updatedAt }`；`updatedAt` 随之更新（列表会把它排到最前，这是期望行为）。

**`DELETE /chat/conversations/:id`**

- 204，无响应体。消息由外键级联删除。
- 会话不存在或不属于当前用户 → 404 `conversation_not_found`。
- 若该会话正在被某个在途流使用：删除成功，流继续把回答发给浏览器，但流结束时的落库按 §2.6 第 1 步跳过（找不到会话行），并记 `persist_skipped`。

### 5.3 `POST /chat/stream` 的变更

请求体（`content-type: application/json`，`chat-page-spec.md` §4.1 的字段不变，只收紧了 `conversationId` 的字符集并明确白名单）：

```json
{
  "conversationId": "0d9f2c6b-1e6a-4a0d-9a3e-0e7b3a5c1d22",
  "history": [
    { "role": "user", "content": "有没有时间循环题材的纯爱游戏？" },
    { "role": "assistant", "content": "…", "tool_calls": [ /* 原样带回 */ ] },
    { "role": "tool", "content": "…", "tool_call_id": "call_1" },
    { "role": "user", "content": "那第二款呢" }
  ]
}
```

| 字段 | 规则 | 游客 | 登录用户 |
|---|---|---|---|
| `conversationId` | 字符串，`^[A-Za-z0-9_-]{8,64}$`。不满足 → 400 `bad_request` | 客户端生成的 UUID v4，只在本地有意义，服务端不做存在性检查 | 必须是当前用户拥有的会话 id；不存在或不属于自己 → 404 `conversation_not_found` |
| `history` | 非空数组；最后一条必须是 `role: "user"` 且 `content.trim()` 非空；否则 400 `bad_request` | 客户端从本地存储拼出：已存消息 + 新问题 | 客户端从 `GET /chat/conversations/:id` 的消息拼出 + 新问题；服务端不做一致性比对（规划决策 P8） |
| 消息字段白名单 | 每条只保留 `role`、`content`、`tool_calls`、`tool_call_id`；`role` 只接受 `user` / `assistant` / `tool`，`system` 与未知角色整条剥离（现有 `service.ts::cleanMessage` 的行为） | 同左 | 同左 |
| 条数上限 | 12 条（`CHAT_MAX_HISTORY_MESSAGES`） | 同左 | 同左 |
| 字节上限 | 序列化 24576 字节（`CHAT_MAX_HISTORY_BYTES`） | 同左 | 同左 |
| 单条长度 | 2000 字符（`CHAT_MAX_MESSAGE_CHARS`），超出截断并加 `…（已截断）` | 同左 | 同左 |
| 整体请求体 | ≤ 64 KiB，超出 → 413 `payload_too_large` | 同左 | 同左 |

- 裁剪规则完全沿用 `chat-page-spec.md` §3.4（现有 `service.ts::pruneHistory`），游客与登录用户同一实现；裁剪后仍超限 → 413 `history_too_large`。
- 登录用户的这一轮在流结束时按 §2.6 落库；游客不落库（只在浏览器本地由前端保存）。
- 成功响应的事件流与 `chat-page-spec.md` §4.1 相同，只在 `done` 事件上新增一个可选字段：

```json
{ "type": "done", "reason": "stop", "nextHistory": [ … ], "usage": { "promptTokens": 1515, "completionTokens": 197 }, "elapsedMs": 4321, "guestQuota": { "limit": 20, "used": 3, "remaining": 17 } }
```

  `guestQuota` 只对游客出现（登录用户没有这个字段）；客户端忽略未知字段（§4.7 兼容规则）。

### 5.4 错误码增补（沿用 `chat-page-spec.md` §4.4 的写法）

所有响应体：`{ "code": "…", "message": "中文可读文案", "requestId": "…" }`；`guest_limit_reached` 额外带 `limit` 与 `used`。

| HTTP | `code` | 触发 | 附带 | 客户端动作 |
|---|---|---|---|---|
| 429 | `guest_limit_reached` | 游客 `(browserId, ipHash)` 累计已满 20 次 | `limit`、`used`；**不带** `Retry-After`（不会随时间恢复） | 输入区换成「登录后继续提问」；已有会话仍可读；剩余次数显示归零 |
| 429 | `guest_ip_rate_limited` | 同一 IP 游客提问超过分钟或日上限 | `Retry-After`（秒） | 分钟窗口：倒计时后可再发；日窗口：提示「今天提问次数较多，登录后可继续」 |
| 503 | `guest_quota_unavailable` | 游客配额依赖不可用（配额写库失败；Redis 已启用但故障） | — | 提示「游客提问暂时不可用，登录后可继续」+ 登录按钮；可重试 |
| 404 | `conversation_not_found` | 登录用户访问、重命名、删除或向不属于自己的会话发问 | — | `/chat/stream`：提示会话不存在并回到新对话；CRUD：刷新列表 |
| 409 | `conversation_limit_reached` | 会话数达到 `CHAT_MAX_CONVERSATIONS_PER_USER` | — | 提示删除旧会话 |
| 413 | `payload_too_large` | 请求体 > 64 KiB | — | 提示内容过长（正常输入到不了，属于防护） |
| 401 | `unauthenticated` | 带会话 cookie 但会话已失效；或 `CHAT_GUEST_ENABLED=false` 时的游客 | — | 保持现有行为：客户端保留输入并跳 `/auth/login?return_to=/chat` |

未列出的错误（`bad_request`、`history_too_large`、`user_rate_limited`、`busy`、`chat_disabled`、`rate_limited`、`upstream_*`、`internal_error` 等）含义与文案不变。

### 5.5 web 层变更

**中继 `apps/web/src/api/chat.ts`**

1. 新增 `GET /api/chat/quota`：读 cookie、按 §3.2 补游客 cookie、转发到 API `GET /chat/quota`，回传 `content-type` 与 `cache-control: no-store`。不流式，直接返回 JSON。
2. `POST /api/chat/stream` 增加：
   - 按 §3.2 生成/透传 `galzy_guest_id`；
   - 设置 `x-client-ip: getClientIp()`（`@web/lib/request-context` 的 `getClientIp()`，空值时也照样写空串，由 API 回落 socket 地址）；
   - 覆盖客户端可能自带的 `x-client-ip`；
   - 请求体读入后先判断长度 > 64 KiB → 直接 413 `{ code: "payload_too_large", message: "请求内容过长", requestId }`（requestId 由 web 生成并放进转发头 `x-request-id`，API 优先采用它，保证两端日志同号）；
   - 其余（心跳、`guardAbortStream`、响应头透传、401/4xx 原样透传）不变。
3. 所有 `/api/chat/*` 响应都带 `cache-control: no-store`。

**会话 CRUD 走 BFF（规划决策 P7）**

- `apps/web/src/server/impl/chat/conversations.ts`：`defineBff` 包住 Eden 调用，四个 handler（list / create / get / rename / remove，共五个）。
- `apps/web/src/server/chat/conversations.ts`：`bffFn` 同源出口，浏览器调用走 `POST /api/_bff/:id`（同源 cookie）。
- 新增 handler 后运行 `bun scripts/furin/gen-registry.mjs` 重建注册表（仓库规则）。

### 5.6 环境变量（全部在 API 或 web 服务端；前端不新增任何 `PUBLIC_` / `VITE_` 变量）

| 变量 | 默认 | 使用方 | 说明 |
|---|---|---|---|
| `CHAT_GUEST_ENABLED` | `true` | api | 游客提问总开关。`false` 时游客判定为 401 `unauthenticated`（§3.4 第 4 行） |
| `CHAT_GUEST_QUOTA_LIMIT` | `20` | api | `(browserId, ipHash)` 累计上限；≤ 0 按 1 处理 |
| `CHAT_GUEST_IP_DAILY_LIMIT` | `60` | api | 同一 `ipHash` 每 UTC 日的游客提问上限 |
| `CHAT_GUEST_IP_PER_MIN` | `50` | api | 同一 `ipHash` 每分钟的游客提问上限。原默认 10 被本规格上调（§13 Q3） |
| `CHAT_GUEST_HASH_SALT` | 回落 `BETTER_AUTH_SECRET` | api | IP 哈希用的盐；不写进日志 |
| `CHAT_MAX_CONVERSATIONS_PER_USER` | `200` | api | 单用户会话数上限 |
| `CHAT_RATE_LIMIT_PER_MIN` | `50` | api | 登录用户每分钟提问上限（现有变量）。原默认 10 被本规格上调（§13 Q2） |
| `CHAT_RATE_LIMIT_PER_DAY` | `0`（已确认不限，见 §13 Q2） | api | 登录用户日限；`0` = 不限。现有默认 100 被本规格修订 |

- 复用现有 `CHAT_MAX_HISTORY_MESSAGES`、`CHAT_MAX_HISTORY_BYTES`、`CHAT_MAX_MESSAGE_CHARS`（这三个的默认值不变）。`CHAT_RATE_LIMIT_PER_MIN` 是现有变量，只改默认值 10 → 50，已列在上表。
- 新增变量写进 `apps/api/.env.example` 占位并注明默认值；不涉及任何真实域名与密钥。
- web 层不新增环境变量（`getClientIp()` 与 `crypto.randomUUID()` 都是运行时能力）。

### 5.7 匿名请求的其他保护（汇总）

| 保护 | 取值 | 落点 |
|---|---|---|
| 单条输入长度 | 2000 字符（`CHAT_MAX_MESSAGE_CHARS`） | 前端禁用发送 + 服务端截断/校验（现有） |
| 历史条数 | ≤ 12 条 | 服务端 `pruneHistory`（现有） |
| 历史字节 | ≤ 24576 字节 | 服务端 `pruneHistory`（现有） |
| 请求体大小 | ≤ 64 KiB | web 中继 + API（新增） |
| `conversationId` 字符集 | `^[A-Za-z0-9_-]{8,64}$` | API（收紧） |
| IP 分钟窗口 | 50 次/分钟 | API Redis（新增） |
| IP 日窗口 | 60 次/UTC 日 | API Redis（新增） |
| 硬配额 | 20 次/累计 | API PostgreSQL（新增） |
| 在途并发 | 1 条/浏览器 ID | API Redis（新增，钥匙 `chat:inflight:guest:{browserId}`） |
| 游客无法读写他人数据 | 游客没有服务端会话记录可读；对会话 CRUD 一律 401 | API（§5.2） |

---

## 6. 前端（需求 5）

### 6.1 组件结构

在 `apps/web/src/components/chat/` 新增或修改：

```
chat-page.tsx                 容器：身份（useAuthSession）、会话列表、当前会话、消息与流
├─ chat-sidebar.tsx           桌面左侧栏外壳（标题 + 新建按钮 + 列表）
├─ chat-mobile-bar.tsx        移动端顶部：菜单按钮 + 当前会话标题 + 新建按钮
├─ chat-conversation-list.tsx 列表主体，侧栏与抽屉共用
│  └─ chat-conversation-item.tsx  单条：标题、高亮、相对时间、「更多」菜单（重命名/删除）
├─ chat-rename-dialog.tsx     重命名（输入框 + 60 字上限）
├─ chat-delete-dialog.tsx     删除确认（现有 ui/alert-dialog.tsx）
├─ chat-composer.tsx          改：游客剩余次数、到限后的登录提示替换输入区
└─ chat-history-store.ts      会话存储抽象（见 6.4）
```

- 抽屉用现有 `@web/components/ui/sheet.tsx`；菜单用 `@web/components/ui/dropdown-menu.tsx`；确认用 `alert-dialog.tsx`；不要新引入组件库。
- `chat-history-store.ts` 导出同一组接口的两个实现：`guestStore`（localStorage）与 `userStore`（BFF 调用）。上层组件只依赖接口：`list()`、`get(id)`、`create(title?)`、`rename(id, title)`、`remove(id)`、`saveTurn(...)`（游客才有）、`setActive(id)`。
- 游客用本地实现，登录用户用远程实现，判据是 `useAuthSession()` 返回的会话；两者切换时不共享状态（§6.3）。

### 6.2 会话侧栏与抽屉交互

| 交互 | 桌面（≥ md） | 移动（< md） |
|---|---|---|
| 布局 | 页面容器内两列：左侧 260px 固定侧栏（`border-r`），右侧沿用现有聊天列（`max-w-3xl`） | 单列；聊天列顶部一条 `chat-mobile-bar`；侧栏收进左侧 `Sheet` |
| 打开/关闭 | 常驻 | 点菜单按钮打开；选会话、点新建、按 Esc 或点遮罩关闭 |
| 新建 | 侧栏顶部「新对话」按钮 | 顶栏与抽屉顶部各一个「新对话」 |
| 列表排序 | `updatedAt` 倒序；每项一行标题（超长省略号）+ 相对时间（`1 分钟前` 之类） | 同左，行高加大到 44px |
| 当前会话 | `aria-current="true"`，背景 `bg-muted`，左侧 2px 主色条 | 同左 |
| 行内操作 | hover/focus 出现「更多」菜单（重命名 / 删除）；触屏设备按钮常驻 | 同左 |
| 重命名 | 对话框里输入，回车或「保存」提交；60 字上限，空值禁用保存 | 同左 |
| 删除 | 确认对话框「删除后消息不可恢复」；确认后删除并刷新列表 | 同左 |
| 空列表 | 居中一行「还没有会话」+ 提示点「新对话」 | 同左 |
| 加载中（登录用户首屏） | 3 行骨架 | 同左 |
| 列表加载失败 | 侧栏内一行「会话列表加载失败」+「重试」按钮；聊天区仍可用 | 同左 |

- 列表容器语义：`<nav aria-label="会话列表">`，每项是 `<button>`；键盘 Tab 可达，「更多」菜单按钮有 `aria-label="更多操作：<标题>"`。
- 空会话不重复创建：当前会话没有任何消息时点「新对话」，只清空当前视图并把 `activeId` 置空，不新增列表项。

### 6.3 游客与登录用户的 UI 差异

| 位置 | 游客 | 登录用户 |
|---|---|---|
| 侧栏列表 | 本地会话（localStorage）；侧栏底部一行说明「游客会话只保存在这台设备上」+「登录」链接 | 服务端会话（BFF） |
| 输入区提示 | 右下角小字「游客剩余 N/20 次」 | 无 |
| 剩余次数来源 | 首屏 `GET /api/chat/quota`；每次 `done.guestQuota` 更新；剩余 0 时本地直接拦 | — |
| 到限（remaining = 0，或服务端返回 `guest_limit_reached`） | 输入区整块替换为：「游客提问次数已用完」「登录或注册后可以继续提问」+ 主按钮「登录 / 注册」（`/auth/login?return_to=/chat`）；下方小字「已聊过的内容仍保存在这台设备上」；消息区仍可滚动、可切换本地会话 | — |
| `guest_ip_rate_limited` | 输入区上方提示条（分钟窗口按 `Retry-After` 倒计时；日窗口提示「今天提问次数较多，登录后可继续」+ 登录链接） | — |
| `guest_quota_unavailable` | 输入区上方提示条「游客提问暂时不可用，登录后可继续」+ 登录链接 + 重试 | — |
| `CHAT_GUEST_ENABLED=false`（接口返回 401） | 等同旧行为：输入区是「登录后提问」按钮 | — |
| 空状态示例问题 | 可点即发（不再跳登录）；到限后点击也走登录按钮 | 可点即发 |

- 首屏 `GET /api/chat/quota` 失败时**不阻塞提问**：不显示剩余次数，靠发送后的 `done.guestQuota` 或 429 纠正（只影响显示，服务端扣减不受影响）。
- 登录状态变化（登录、退出、会话过期）：页面不整页刷新，重新执行一次列表加载；若此时有在途流，先按停止处理（§6.7），再切到对应身份的列表与空会话。

### 6.4 本地存储的格式与上限（游客）

- 键：`galzy.chat.guest.v1`（版本化，结构变化时开新键，旧键忽略不读）。
- 结构：

```json
{
  "version": 1,
  "activeId": "UUID | null",
  "conversations": [
    {
      "id": "UUID",
      "title": "…",
      "createdAt": "ISO 字符串",
      "updatedAt": "ISO 字符串",
      "messages": [
        { "id": "UUID", "seq": 1, "role": "user", "content": "…", "createdAt": "ISO" },
        {
          "id": "UUID", "seq": 2, "role": "assistant", "content": "…",
          "sources": [ /* 7 字段 SourceItem */ ],
          "finishReason": "stop", "createdAt": "ISO"
        }
      ]
    }
  ]
}
```

- `messages` 与服务端 `galrc_chat_messages` 同形（只多一个不必要字段也不影响）：`role` 可以是 `tool`，带 `toolCalls` / `toolCallId`；界面只渲染 `user` / `assistant` 且有文本的消息。这样 `history` 可以直接从 `messages` 映射出白名单四字段，不需要另存一份。
- 写入时机：一轮结束（`done`、`error`、停止）后写一次；重命名、删除、切换 `activeId` 时写一次。**不在每个 `delta` 上写入**（避免同步写阻塞流式渲染）。
- 上限与容量论证：游客累计最多 20 条提问，单条用户消息 ≤ 2000 字符、单条回答约 4 KB，全部会话加起来的序列化体积估算 < 500 KB（假设 A5），远低于 localStorage 常见的 5 MB。会话数量上限 100（只在空会话不重复创建的前提下才会触达）；超过时删除最旧且没有消息的会话，并在侧栏提示一次。
- 读取校验：`JSON.parse` 失败、`version !== 1`、字段类型不符时丢弃损坏项（丢弃单个会话而不是整个键）；`sources[].url` 必须匹配 `^/[A-Za-z0-9_-]+$`，否则丢弃该条来源（§7.3）。
- 首次读写只在 `useEffect` 里做（与 `apps/web/src/hooks/use-local-storage-state.ts` 的补水写法一致），SSR 首帧渲染空列表，避免 hydration mismatch。
- 多标签页：监听 `storage` 事件（`key === 'galzy.chat.guest.v1'`）。当前没有在途流时用新值刷新内存状态；在途流期间延后到本轮结束后刷新。两个标签页同时写时以最后写入为准（已知限制，见 §8）。

### 6.5 本地存储读写的失败降级

| 情形 | 行为 |
|---|---|
| `window.localStorage` 不可访问（隐私模式、被禁用、`SecurityError`） | 用内存对象顶替同接口的存储实现；一次 toast「当前浏览器无法保存本地会话，刷新后会话会丢失」；提问、看回答、切换会话照常（只在当前页签内） |
| `setItem` 抛 `QuotaExceededError` | 先删最旧的空会话重试一次；仍失败 → 降级为内存实现并 toast 同样文案，不丢当前会话 |
| `getItem` 抛错或内容损坏 | 当作空列表处理，不阻塞页面；不主动清空原值（下次成功写入时覆盖） |
| 探测可用性 | 首次挂载时做一次 `setItem/removeItem` 探测（用临时键），避免每种操作各自 try/catch |

服务端配额与本地存储无关：本地存储坏掉不会改变「20 次」的服务端计数，也不会让游客多提问。

### 6.6 刷新与切换会话的状态恢复

| 时机 | 游客 | 登录用户 |
|---|---|---|
| 首次挂载 | 读 `galzy.chat.guest.v1`；有 `activeId` 且存在 → 打开它；否则取 `updatedAt` 最新的；没有会话 → 空状态 | 先 `list()` 拉列表；`localStorage` 里存偏好 `galzy.chat.active.v1 = { userId, conversationId }`，若该 `conversationId` 在当前列表里 → `get(id)` 加载；否则选列表第一项；列表为空 → 空状态（不预先建空会话） |
| 切换会话 | 从内存/本地读目标会话；`activeId` 写入；消息区滚到底 | 调 `get(id)`，期间消息区显示骨架、输入区禁用；成功后替换消息与 `history`，`activeId` 写入偏好 |
| 加载目标会话失败（404 或网络错） | 不适用（本地读） | 404 → 清偏好并回到列表第一项；网络错 → 消息区错误卡片 + 重试，列表仍可用 |
| 发送第一条消息时没有当前会话 | 直接用一个新的 UUID 作为 `conversationId` 建立本地会话，标题取问题前 30 字形 | 先 `create()` 拿到 `id`，再发流；`create` 失败则不发送并提示 |
| `history` 的构造 | 当前会话 `messages` 里最近 12 条映射为白名单四字段 + 新问题 | 同左（数据来自 `get(id)` 的响应） |

### 6.7 SSE 流式进行中的切换、新建、删除

- 同一时刻只允许一条流（现有 `isGenerating`）。
- 生成中点另一个会话、点「新对话」、删除当前会话：弹出确认对话框「当前回答还在生成，切换会停止生成。」。
  - 「取消」：什么都不变，流继续。
  - 「继续」：按与停止按钮完全相同的路径结束流（`abort`，保留已收到的部分文本，游客写入本地、登录用户由服务端落库 `finishReason='aborted'`），然后执行切换/新建/删除。
- 生成中删除**非当前**会话：允许，不弹确认。
- 生成中重命名**非当前**会话：允许。
- 生成中重命名当前会话：允许（标题立即更新；登录用户 `PATCH` 成功后列表刷新）。
- 切换后流已停止，不存在「后台继续生成」；该能力列入非目标（§8）。
- 收尾：登录用户在 `done` 后再拉一次 `list()`，取回服务端写入的自动标题与新的排序（一次轻请求）；游客在本地更新 `updatedAt` 与标题后重排。

### 6.8 与现有状态机的合并（对 `chat-page-spec.md` §6.1 的修订）

| 状态 | 变化 |
|---|---|
| `unauthenticated` | 只在「会话 cookie 已失效」或「`CHAT_GUEST_ENABLED=false`」时出现；普通未登录进入 `idle` 并可以发问 |
| `idle` | 空状态 + 示例问题；输入区可用（游客显示剩余次数） |
| `conversation_loading`（新增） | 登录用户切换会话、`get(id)` 未返回期间：消息区骨架、输入区禁用 |
| `guest_limit_reached`（新增） | 输入区替换为登录提示；消息区与侧栏仍可操作；直到用户登录才退出 |
| 其它（`submitting` / `searching` / `streaming` / `done` / `stopped` / `error` / `no_results`） | 不变 |

### 6.9 无障碍与移动端要点

- 侧栏项、菜单项、对话框按钮均为原生 `button`（可聚焦），对话框用 `alert-dialog` 自带的焦点管理。
- 剩余次数用 `aria-live="polite"` 的文本节点，读屏能听到「游客剩余 17/20 次」。
- 移动端 375×812：侧栏抽屉打开时页面不横向溢出；输入区仍贴底，列表行高 ≥ 44px。
- 到限后的登录按钮是 `Link`（可右键新标签打开），不是 `onClick` 跳转。

---

## 7. 安全与隐私（需求 6）

### 7.1 游客输入不进数据库

- 游客路径只写 `galrc_chat_guest_quota` 与（v4 起）`galrc_chat_usage` 两张表；两张表都没有消息文本、问题文本、回答文本、会话 ID 或历史（`galrc_chat_usage` 只有模型名、token 数、结束原因与 `sha256(browserId)` 哈希，见 §2.8）；`galrc_chat_conversations` 与 `galrc_chat_messages` 的写入只在「第 1 步身份判定为登录用户」时发生（§5.3）。
- 游客消息原文只存在于浏览器 localStorage。
- 验证方式见 §12 的 G8（游客提问一轮后按 `ILIKE` 搜索问题文本，三张表都无命中）与 T3（`galrc_chat_usage` 有 1 行、按问题文本搜索无命中）。

### 7.2 日志

沿用 `chat-page-spec.md` §3.6 的每轮一条结构化日志，新增/明确的字段规则：

| 允许记录 | 禁止记录 |
|---|---|
| `requestId`、`elapsedMs`、`firstEventMs`、`firstTokenMs`、`sourceCount`、`finishReason`、`promptTokens`、`completionTokens`、`errorCode` | 游客消息原文、模型回答原文、问题文本（含 `q` 检索词） |
| 登录用户：`userId`、`conversationId` | 原始 IP、`x-forwarded-for` / `x-client-ip` 的值、socket 地址 |
| 游客：`guestKey`（`sha256(browserId)` 前 16 位 hex）、`ipKey`（`ipHash` 前 16 位 hex）、`used`、`limit` | 原始浏览器 ID、cookie 值、`Authorization` 头、会话 cookie |
| 游客 `conversationId`（客户端随机 UUID，无个人信息） | `NEWAPI_*`、`MEILISEARCH_*` 的任何值、newapi 域名 |

- 现有代码已经会在 `tool_call_unresolved` 警告里输出 `arguments` 前 200 字符（`service.ts::warnUnresolvedTools`）。这些参数来自上游工具调用、可能包含检索词：本规格要求游客路径不输出 `arguments` 原文，只输出长度与 `callId` 的哈希；登录用户路径保留现状（仅排查用），并在实现时确认不含用户消息原文以外的隐私。
- 日志落盘由部署侧负责；本规格只约束应用侧输出。

### 7.3 XSS 与不可信内容的渲染

- 游客本地保存的内容与数据库读回的内容都按不可信输入处理，走同一个渲染路径：助手文本用 `chat-markdown.tsx`（`react-markdown` + `remark-gfm` + `remark-breaks`，**不挂 `rehype-raw`**，现有 `chat-page-spec.md` §5.5），用户文本用 React 默认转义。
- localStorage 读回时按 §6.4 做结构校验：字符串字段只当字符串用；`sources[].url` 必须匹配 `^/[A-Za-z0-9_-]+$`，否则丢弃该条；`sources[].coverUrl` 只能以 `http://`、`https://` 开头，否则置 null。
- 链接渲染规则沿用现有 `chat-markdown.tsx`：`a` 只允许 `http(s)`，站内 `/{id}` 走 `Link`，`img` 不渲染。
- 不接受把会话标题当 HTML 渲染；标题一律文本节点（含自动标题与重命名）。

### 7.4 越权

- 会话与消息的每一次读取、重命名、删除、以及 `POST /chat/stream` 的会话校验，SQL 条件里都带 `"userId" = $sessionUserId`；命中 0 行统一 404 `conversation_not_found`，不返回 403，不区分「不存在」与「不属于你」。
- 落库事务第一步的 `SELECT ... WHERE id = $1 AND "userId" = $2 FOR UPDATE` 同时起到二次鉴权作用：会话在中途被删除或（未来）转移时，落库不会写到别人的会话上。
- 游客没有服务端会话可读：会话 CRUD 对游客一律 401；游客的 `conversationId` 不参与任何查询。
- 回归判据见 §12 U6 与 S4。

### 7.5 CSRF 与同源

- 浏览器只调用同源路径（`/api/chat/*`、`/api/_bff/*`）；API 的 CORS 允许来源是 `WEB_HOST` 与 `localhost:3001`（`apps/api/src/modules/auth/index.ts` 现状），浏览器凭据只随同源请求发送。
- 所有写接口要求 `content-type: application/json`（现有 `/chat/stream` 与 BFF 都是）。实现时对非 `application/json` 的 POST/PATCH 直接 400，避免表单跨站提交。
- web 中继覆盖而不是追加 `x-client-ip`；客户端无法通过该头自选 IP 桶（§3.3）。

### 7.6 内容与运营约束

- 游客与登录用户的对话内容都不送现有 `moderation` 模块审核（本期不做，见 §8）；模型输出仍受系统提示词约束。
- 存储的内容不做加密（与站内评论、帖子同级别）；数据库备份包含会话内容，运维须知悉。v4 起 `galrc_ai_chat_settings.api_key` 同样明文存库：读取接口永不明文回显（只回 `hasApiKey`），日志与错误信息不出现密钥（`chat-page-spec.md` §13.2）。
- 删除会话是硬删除；用户要求「删除后不可恢复」在 UI 上明示。

---

## 8. 本期不做

| 不做的事 | 说明 / 后续归属 |
|---|---|
| 游客会话在登录或注册后迁移到数据库 | 本期登录后游客本地会话不导入、不删除，退出登录后又可见（§13 Q1 已确认）；需要时另立任务 |
| 跨设备同步游客会话 | 游客数据只在产生它的浏览器里 |
| 导出会话（Markdown / JSON）与整段复制 | 沿用 `chat-page-spec.md` §8.1；只提供单条回答复制 |
| 分享会话链接、公开只读会话 | 需要新的可见性模型 |
| 会话内搜索、跨会话搜索 | 会话列表只按 `updatedAt` 排序 |
| 切换会话后继续在后台流式生成 | 本期是「确认并停止」（§6.7） |
| 重新生成（对同一问题再要一个回答）、编辑已发消息后重发 | 只保留现有的「重试」（重发同一问题，计 1 次配额） |
| 管理后台查看/删除用户会话、会话审核 | 只靠用户删除与 `galrc_user` 级联 |
| 用户自助清空全部会话、回收站/软删除 | 硬删除，一次一条 |
| 游客配额的管理后台调整、按用户配额、配额清零 | 只有环境变量 |
| 多标签页并发写同一份本地会话的合并 | 最后写入为准（§6.4） |
| 记录检索参数（`q`、`index_uid`）与重新展示检索过程 | 落库只有来源、模型、用量、结束原因（§2.5） |
| 给游客提示「IP 维度剩余次数」 | 只显示「(browserId, ipHash) 硬配额」的剩余 |
| 全局日预算 / 总花费熔断 | 沿用 `chat-page-spec.md` §8.3，靠 newapi 侧额度 |
| 用量统计的文本维度（问题/回答原文、来源）与导出、清理 | `galrc_chat_usage` 只存模型、token、结束原因与哈希标识（§2.8）；不做导出与清理任务 |
| 在悬浮客服面板里展示会话列表 | 面板无会话列表与侧栏（`chat-page-spec.md` §13.3.6） |

---

## 9. 假设清单

| 编号 | 假设 | 依据 | 验证方法 | 不成立时 |
|---|---|---|---|---|
| A1 | 生产环境里 API 端口不对公网暴露，只有 web 中继能访问它（因此 API 可以信任 `x-client-ip` 与 `galzy_guest_id`） | 现有 `views` 模块已经依赖 `x-client-ip`（`apps/api/src/modules/views/index.ts`）；仓库里没有部署拓扑文件可核对（`AGENTS.md` 提到的 `deploy/` 不在本分支） | 部署后从公网直接请求 `API_PORT` 应超时/被拒 | 若 API 直接可达，则改为由 web 中继用服务端签名头（HMAC 时间戳）传递 IP 与游客 ID，并仍保留 IP 维度上限 |
| A2 | 生产流量经 Cloudflare，`CF-Connecting-IP` 存在；否则至少 `X-Forwarded-For` 第一段可信 | `apps/web/src/lib/request-context.ts::getClientIp` 的现有写法与注释 | 在线上用假 IP 的 `X-Forwarded-For` 请求，观察计数键是否变化 | 修正代理头配置；否则 IP 维度退化为全站一个桶（日志有 `client_ip_missing` 警告） |
| A3 | 同一个浏览器换 IP 会得到新的 `(browserId, ipHash)` 配额 | 用户已确认维持 `(browserId, ipHash)` 组合键、不引入真实浏览器指纹（§1.1.5、§3、§13 Q3 选 A） | 切换网络后看 `galrc_chat_guest_quota` 是否新增行 | 用户已确认不启用「仅按 browserId」的二级上限（原 Q3 选项 D）；若日后要阻止，另立决策 |
| A4 | 每轮落库是一个短事务（2–4 行 INSERT + 1 行 UPDATE），对 p95 延迟的影响可忽略 | 表结构与索引设计（§2） | 压测一轮 20 并发，比较落库前后的 `elapsedMs` | 把落库改为异步队列（会牺牲「落库失败即报错」的强一致） |
| A5 | 游客本地数据总量 < 500 KB，localStorage 够用 | 20 条提问上限 ×（2000 字符 + 约 4 KB 回答）≈ 120 KB；加上来源卡片仍 < 500 KB | 用 20 条满长问答灌入后看 `localStorage` 用量 | 改存 IndexedDB（`galzy.chat.guest.v1` 键名保留，存储实现替换） |
| A6 | 禁用 cookie 的浏览器每个请求拿到新 `browserId`，硬配额实际失效，只剩 IP 维度 | §3.2 的下发规则 | 浏览器禁用 cookie 后连续提问，观察是否在 60 次（而非 20 次）被拒 | 若需更严格，对「无 cookie 回来」的游客直接 401 并提示登录 |
| A7 | 不比对登录用户提交的 `history` 与已存消息是安全的 | 只影响用户自己的上下文与自己的会话内容（规划决策 P8） | 评审确认；无技术验证项 | 若要校验，改为服务端用已存消息重建 `history` 并忽略请求体里的 `history` |
| A8 | 自动标题用 `Intl.Segmenter` 取字形在 Bun 运行时可用 | Bun 1.3+ 提供完整 `Intl` | 单测一条 emoji 标题 | 退化为 `slice(0, 30)` |
| A9 | `_meiliAppendConversationMessage` 的内部消息可以原样存库并在下一轮原样回传 | 它们本来就出现在现有 `done.nextHistory` 里并被客户端回传（`chat-page-spec.md` §4.3） | 取一条真实两轮对话，第二轮用指代确认上下文正确 | 只落库 user/assistant 文本，接受多轮里工具上下文缺失（需重新评估 Meilisearch 行为） |
| A10 | `galrc_chat_messages` 的 CHECK 约束能被 Drizzle 0.45 的 `check()` 生成并被 `bun-sql` 迁移器应用 | drizzle-orm ^0.45.4 的 `pg-core` 导出 `check` | `db:generate` 后检查 SQL 含 `ADD CONSTRAINT ... CHECK`；`db:up` 成功 | 去掉 CHECK，改由服务层白名单保证（§2.2 备注） |
| A11 | 游客身份维持 `(browserId, ipHash)` 组合键、不引入真实浏览器指纹，共享出口按 IP 池共享 60 次/UTC 日与 50 次/分钟的额度 | 用户决策（§1.1.5、§13 Q3 选 A，任务 #28）：VPN 共享 IP 下多个用户共用一个 IP，不能只按 IP 认人；指纹要引入跨站可识别的设备特征，只挡「清 cookie + 换 IP」这一条路径 | 同一出口的两位游客合计第 61 次请求被拒；同一浏览器换 IP 后 `galrc_chat_guest_quota` 新增一行 | 若共享出口误伤明显，调高 `CHAT_GUEST_IP_DAILY_LIMIT` 或引导登录；仍不引入浏览器指纹 |

---

## 10. 与现有 `docs/chat-page-spec.md` 的冲突点与改法

| 冲突点（旧条目） | 旧内容 | 冲突原因 | 改法（本分支已改） |
|---|---|---|---|
| §1 决策摘要表 1.3 / D2 | 「仅登录用户可发问」 | 用户已定：游客可直接提问 | 标记为已修订，指向本文 §3、§4；决策表补一行「游客 20 次限额」 |
| §1 决策摘要表 1.4 | 「本期不做历史持久化」 | 登录用户入库、游客本地保存 | 改写为「游客会话存浏览器本地，登录用户会话入库；见 chat-history-spec」 |
| §3.1 第 3 步 | API 路由 `auth: true` 校验会话 | 游客没有会话 | 改为「身份判定（chat-history-spec §3.4）：登录用户或游客」 |
| §3.4 第 1 条 | 「历史由客户端持有，服务端不存储」 | 登录用户的服务端落库是新增能力 | 补一句：登录用户的这一轮在流结束时落库（chat-history-spec §2.6），请求体仍是客户端提交的 `history` |
| §3.5 第 2 条 | 在途锁键 `chat:inflight:{userId}` | 游客也需要在途锁 | 补游客键 `chat:inflight:guest:{browserId}` |
| §3.6 日志 | 只列了登录字段 | 需要游客字段与禁记项 | 指向本文 §7.2 |
| §4.1 请求体校验 | `conversationId` 1–64 字符任意字符串 | 需要字符集限制与登录用户的归属校验 | 改为 `^[A-Za-z0-9_-]{8,64}$`，登录用户须拥有该会话（本文 §5.3） |
| §4.1 事件表 `done` | 无 `guestQuota` | 游客需要剩余次数 | 增可选字段 `guestQuota`（只对游客） |
| §4.1 流开始前错误表 / §4.4 错误映射 | 无游客相关错误码 | 新增限额与配额故障 | 增 429 `guest_limit_reached`、429 `guest_ip_rate_limited`、503 `guest_quota_unavailable`、404 `conversation_not_found`、409 `conversation_limit_reached`、413 `payload_too_large` |
| §4.5 限流与配额 | 只按登录用户维度；「Redis 未启用时跳过限流」 | 游客需要 IP 维度、硬配额与失败策略 | 增游客段落并指向本文 §4；说明游客不适用「Redis 未启用就放行」；日限默认改 0、每分钟上限默认改 50（§13 Q2） |
| §5.3 登录态与权限 | 未登录只有登录按钮、示例问题跳登录 | 游客可以发问 | 整节改写：游客可发问、剩余次数、到限后登录提示；401 只在会话失效/游客关闭时出现 |
| §5.4 页面结构 | 单列聊天页 | 需要会话侧栏/抽屉 | 增 `chat-sidebar` / `chat-mobile-bar` / 会话列表组件（本文 §6.1） |
| §6.1 状态机 | `unauthenticated` 覆盖所有未登录 | 游客进入 `idle` | 收窄 `unauthenticated` 的触发条件，新增 `conversation_loading`、`guest_limit_reached` |
| §6.6 错误、超时与降级 | 无游客行 | 新错误码需要文案与操作 | 增 3 行（`guest_limit_reached`、`guest_ip_rate_limited`、`guest_quota_unavailable`）与 `conversation_not_found` |
| §7.1 环境变量 | 无游客相关变量 | 新增 6 个 | 补 `CHAT_GUEST_*`、`CHAT_MAX_CONVERSATIONS_PER_USER`；`CHAT_RATE_LIMIT_PER_DAY` 默认值改 0，`CHAT_RATE_LIMIT_PER_MIN` 与 `CHAT_GUEST_IP_PER_MIN` 默认值改 50 |
| §8.1 非目标第 1 条 | 「多会话持久化、会话列表、跨设备同步、分享链接（刷新即清空…）」 | 本期做会话列表（游客本地 + 登录入库） | 改为「游客跨设备同步、导出与分享」；会话列表移出非目标 |
| §11 V3.3 | 「直接 POST `/api/chat/stream` 返回 401」 | 游客现在可以发问 | 改为：`CHAT_GUEST_ENABLED=false` 时返回 401；默认游客返回 200 并计入配额（本文 G2/G9） |
| §11 V6.1 | 「刷新 `/chat` 后对话清空；DB 无新增表」 | 与新行为直接矛盾 | 改为：游客刷新后会话仍在本地；登录用户刷新后会话从 API 恢复；DB 新增 §2 的三张表 |
| §14 变更记录（原 §13） | v1 | 本分支修订 | 追加 v2 行，列出本次修订点 |

未冲突、保持原样的部分：§2 接口形态、§3.2–§3.3 检索与来源归一化、§4.3 上游请求、§4.6 超时重试、§4.7 兼容规则、§5.1–§5.2 路由与导航、§5.5 安全 Markdown、§6.2–§6.5 输入/流式/停止/引用、§7.2 Meilisearch 一次性配置、§12 参考资料。

---

## 11. 迭代计划

角色：规划师、后端工程师、前端工程师、运维、评估员（验收）。沿用 `chat-page-spec.md` §10 的约定：批次串行执行；评估员只在最后一轮做正式验收，每轮完成条件由该轮负责人自测并留记录。

| 批次 | 目标 | 负责人角色 | 前置依赖 | 交付物 | 完成条件 |
|---|---|---|---|---|---|
| 迭代 0：定稿 | 规格评审与三个待定问题的答案（三条已由任务 #28 答复，剩评审签字） | 规划师 + 用户 | — | 本文 v2 定稿；§13 的 Q1–Q3 已确认为 A 并回写全文（任务 #28） | §13 三条结论已写入；每分钟上限与 IP 维度数字已同步；表定义与错误码在评审中签字 |
| 迭代 1：数据层与迁移 | 三张表可建、可回滚说明清楚 | 后端工程师 | 迭代 0 | `apps/api/src/db/schema/chat.ts`、`schema/index.ts` 导出、`drizzle/0039_*.sql`、迁移验证记录 | M1–M4 |
| 迭代 2：游客路径（后端） | 游客可发问，20 次硬配额与 IP 维度生效 | 后端工程师 | 迭代 1 | `chat` 模块身份判定、硬配额 upsert 与退回、`incrKvStrict` 与进程内 Map、IP 限流、`GET /chat/quota`、`done.guestQuota` | G2、G3、G4、G5、G6、G7、G9 |
| 迭代 3：游客路径（web 与前端） | 游客在页面上完成一问一答，本地会话可用 | 前端工程师（后端配合） | 迭代 2 的 `/chat/stream` 与 `/chat/quota` 契约（可先 mock） | 中继下发游客 cookie 与 `x-client-ip`、`chat-history-store` 的游客实现、侧栏/抽屉、剩余次数与到限提示、本地存储降级 | G1、G10、F1（桌面部分）、F2、F3、F5 |
| 迭代 4：登录用户路径（后端） | 会话 CRUD 与每轮落库可用 | 后端工程师 | 迭代 1 | 五个接口、`seq` 事务与自动标题、级联删除、BFF handler 与注册表 | U1–U6、U8、U9、S4、S5 |
| 迭代 5：登录用户路径（前端） | 登录用户可管理会话、刷新可恢复 | 前端工程师 | 迭代 4（可与迭代 3 并行收尾） | `userStore`、会话列表加载/切换/重命名/删除、流式中切换确认、加载态与错误态 | U2、U3、U7、F1（移动部分）、F4 |
| 迭代 6：收尾与验收 | 可上线 | 后端 + 前端 + 运维；评估员验收 | 迭代 1–5 | 日志字段与禁记项、失败降级实测记录、运维说明（`galrc_chat_guest_quota` 清理语句、代理头检查、`db:up` 顺序）、逐项验收结论 | S1–S6；G8；评估员对 §12 全部条目给出 PASS / ISSUES / BLOCKED |

批次间约定：

- 迭代 2 结束即冻结 `/chat/stream` 的事件与错误码增量（只增不改，沿用 `chat-page-spec.md` §4.7）。
- 迭代 3 与迭代 5 可以并行开发，共用 `chat-history-store` 接口与侧栏组件。
- 迭代 4 的 BFF handler 新增后必须重建注册表，否则浏览器调用 404。
- v4 增量（任务 #30 的 R1–R4）的迭代 7–12 见 `chat-page-spec.md` §13.7：迭代 7 迁移与两表（`galrc_chat_usage`、`galrc_ai_chat_settings`、`0040_*.sql`）、迭代 8 用量写入与两个统计接口、迭代 9 配置接口与 Meilisearch 推送、迭代 10 后台页面、迭代 11 悬浮入口、迭代 12 移除 ChatHeader 与验收；负责人角色与前置依赖见该表。

---

## 12. 验收清单

每条都写可观测的判定方式。评估员按组给结论（PASS / ISSUES / BLOCKED）；未验证的条目记 GAP，不记 PASS。

### M：迁移与数据模型

| 编号 | 判定 |
|---|---|
| M1 | `bun --cwd apps/api db:generate` 生成 `apps/api/drizzle/0039_*.sql`，SQL 含三张表 `galrc_chat_conversations`、`galrc_chat_messages`、`galrc_chat_guest_quota`、两处 `ON DELETE CASCADE`、唯一索引 `(conversationId, seq)`、列表索引 `(userId, updatedAt DESC, id DESC)`、主键 `("browserId", "ipHash")`。检查 `git diff --stat` 只有 schema 与迁移文件 |
| M2 | 空库上 `bun --cwd apps/api db:up` 退出码 0；紧接着再跑一次仍退出码 0（幂等）；`drizzle.__drizzle_migrations` 只多一条记录 |
| M3 | `bun --cwd apps/api db:check` 无差异输出 |
| M4 | 用 SQL 验证级联：插入一个用户 + 一个会话 + 2 条消息，`DELETE FROM galrc_user WHERE id = …` 后该会话与 2 条消息行数为 0；只删会话时消息行数为 0、用户仍在 |

### G：游客路径与限额边界

| 编号 | 判定 |
|---|---|
| G1 | 干净浏览器打开 `/chat` 后调用 `GET /api/chat/quota`：响应私有缓存头 `cache-control: no-store`，并带 `Set-Cookie: galzy_guest_id=<uuid>; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax`（https 下带 `Secure`）；`document.cookie` 里看不到该值；紧接着的第二次请求不再下发 `Set-Cookie` |
| G2 | 新游客连续发 20 条消息（每条都是新的 user 消息），20 次都返回 200 且收到 `done`；第 21 次返回 `429`，响应体 `code="guest_limit_reached"`、`limit=20`、`used=20`、有 `requestId`、**没有** `Retry-After`。页面输入区变成「登录 / 注册」按钮，已有消息仍可读 |
| G3 | 用脚本把某键的 `used` 置为 18，然后并发发出 5 条不同问题的 `POST /chat/stream`：恰好 2 条 200、3 条 `429 guest_limit_reached`；`SELECT used` 结果为 20（不是 19，也不是 21+） |
| G4 | 打开 `/chat`、刷新 10 次，切换会话 10 次，点「新对话」10 次，`GET /api/chat/quota` 10 次：`galrc_chat_guest_quota.used` 不变（仍是之前的值） |
| G5 | 把上游 mock 成 502 / 首字节超时各一次：请求返回既有错误码（`upstream_unavailable` / `upstream_timeout`），且 `used` 回到请求前的值（每次退回 1）。再 mock 一条「发出一个 `delta` 后断流」：`used` 不退回 |
| G6 | 清掉 cookie 后再次提问：`galrc_chat_guest_quota` 出现 `browserId` 不同的新行；同一 IP 累计第 61 次游客请求返回 `429 guest_ip_rate_limited` 且带 `Retry-After`（到下一个 UTC 0 点的秒数）；同一 IP 一分钟内第 51 次返回 `429 guest_ip_rate_limited`（分钟窗口秒数） |
| G7 | `NODE_ENV=production` 且 `REDIS_URL` 指向不可达端口：游客请求返回 `503 guest_quota_unavailable`（不是 200），服务端日志有 error 记录（含 `requestId` 与 `guestKey`，不含问题原文）；同条件下登录用户请求返回 `409 busy`，这是既有 `acquireChatLock` 在途锁获取失败的行为（`acquireLockKv` 经 `safeRedisOp` 降级为 `false`，见 §4.6），本特性不改该行为（原「仍可正常发问」与实测冲突，见 §16 v3） |
| G8 | 游客完成一轮问答后：`SELECT count(*) FROM galrc_chat_conversations` 与 `galrc_chat_messages` 为 0；用该问题文本对三张新表做 `ILIKE` 搜索无命中；服务端日志全文 `grep` 该问题文本无命中 |
| G9 | `CHAT_GUEST_ENABLED=false` 时，无会话 cookie 的 `POST /chat/stream` 返回 `401 unauthenticated`，页面输入区是「登录后提问」按钮（等同修订前的 V3.3） |
| G10 | 游客第一轮问答后刷新页面：会话与消息仍在（来自 localStorage），`history` 可直接接着追问；对同一游客再发一条追问，服务端以同一 `(browserId, ipHash)` 计到 `used=2` |

### U：登录用户路径

| 编号 | 判定 |
|---|---|
| U1 | 登录后点「新对话」：`POST /chat/conversations` 返回 201 与 `id`；侧栏出现标题「新对话」的项并高亮（`aria-current="true"`） |
| U2 | 发送第一条消息后查库：`galrc_chat_conversations` 一行（`userId` 为当前用户、`title` 为问题前 30 字形、`updatedAt` 已更新）；`galrc_chat_messages` 至少两行（`seq` 从 1 递增，assistant 行 `model` = `CHAT_MODEL`、`finishReason='stop'`、`sources` 为 ≤10 条的 7 字段数组、上游给了 usage 时 `usage` 非空） |
| U3 | 刷新 `/chat`：自动恢复到上次打开的会话与消息；侧栏按 `updatedAt` 倒序；`GET /chat/conversations/:id` 返回的消息与界面一致（含 `role='tool'` 的行，但界面不显示它们） |
| U4 | 重命名：`PATCH /chat/conversations/:id` `{ title: "新标题" }` → 200，侧栏标题立即更新，刷新后仍是新标题；空标题、61 字形标题、非 JSON 请求体都返回 400 `bad_request` |
| U5 | 删除：`DELETE` 返回 204，侧栏移除该项；DB 中该会话与其消息行数为 0；若删的是当前会话，视图回到列表第一项或空状态 |
| U6 | 越权：用账号 A 的会话 cookie，对账号 B 的 `conversationId` 分别调 `GET` / `PATCH` / `DELETE /chat/conversations/:id` 与 `POST /chat/stream`：四处都是 `404 conversation_not_found`，响应体只含 `{code,message,requestId}`，B 的数据与消息行数不变 |
| U7 | 重试不重复：把上游 mock 成一次 502（流未开始）后点「重试」成功，该轮 `galrc_chat_messages` 里 user 行只有 1 条、assistant 行 1 条 |
| U8 | 点停止：库里落 user 行与部分回答行，`finishReason='aborted'`；重开该会话能看到部分文本并标注「已停止生成」 |
| U9 | 会话数达到 `CHAT_MAX_CONVERSATIONS_PER_USER` 后 `POST /chat/conversations` 返回 `409 conversation_limit_reached`；删一条后可以再建 |
| U10 | 「登录用户不限次数」：连续发送 21 条不同问题，无任何 `429 guest_*`；在 `CHAT_RATE_LIMIT_PER_MIN=50`（默认）下每分钟第 51 条返回现有 `429 user_rate_limited`；`CHAT_RATE_LIMIT_PER_DAY=0` 时不出现日限 429 |

### S：安全与隐私

| 编号 | 判定 |
|---|---|
| S1 | 游客会话里发一条含 `<img src=x onerror=alert(1)>` 与 `<script>alert(1)</script>` 的消息，刷新页面从 localStorage 恢复后：DOM 里没有 `img`、`script` 节点，页面无弹窗 |
| S2 | 库里 assistant 内容含 `<script>alert(1)</script>` 与 `[x](javascript:alert(1))`，重开该会话后：DOM 无 `script`，危险链接不生成可点的 `href`（复用 V4.6 的检查方法） |
| S3 | 各完成一轮游客与一轮登录提问后，对服务端日志文件 `grep`：问题文本、回答文本、原始 IP、cookie 值、`Authorization`、`NEWAPI`、`MEILISEARCH_` 均无命中；能查到 `requestId`，游客行有 `guestKey`/`ipKey`，登录行有 `userId` |
| S4 | 用两个账号各建 2 个会话：`GET /chat/conversations` 在各自 cookie 下只返回自己的 2 个 |
| S5 | 手工构造请求向 API 的 `POST /chat/stream` 传他人的 `conversationId`：返回 404，日志里不出现该会话的任何内容 |
| S6 | 分支内 `grep -rn` 真实 newapi 域名与密钥（含 `docs/`、`apps/`）无命中；`NEWAPI_API_KEY` 仍只在 `.env.example` 留空占位 |

### F：前端行为

| 编号 | 判定 |
|---|---|
| F1 | 桌面 ≥ 768px：左侧 260px 会话栏常驻，当前项高亮，hover 出现「更多」菜单（重命名/删除）；移动 375×812：顶栏按钮打开抽屉，选中会话后抽屉关闭，页面无横向溢出，输入区仍贴底且不遮挡最后一条消息 |
| F2 | 游客输入区显示「游客剩余 N/20 次」；每完成一次问答减 1（与 `done.guestQuota` 一致）；剩 0 时输入区变成登录/注册按钮，消息区仍可读可切换会话 |
| F3 | 把 `localStorage.setItem` 打桩成抛 `QuotaExceededError`（或浏览器隐私模式）：仍能提问与看到回答，出现一次「刷新后会话会丢失」提示；`GET /api/chat/quota` 仍返回真实剩余次数，服务端扣减正常 |
| F4 | 流式中点击另一条会话：弹出「切换会停止生成」确认；点取消流继续到 `done`；点继续则流立即停止、部分文本留在原会话、视图切到目标会话 |
| F5 | 两个标签页同时打开游客会话：A 标签完成一轮问答后，B 标签在未流式时列表出现该会话（`storage` 事件）；B 标签正在流式时延后到本轮结束再刷新 |
| F6 | 登录用户首屏列表加载中显示骨架；断网时侧栏显示「会话列表加载失败」+「重试」，聊天区仍可点「新对话」发问（发问失败会走现有网络错误卡片） |

### T：v4 增量（用量统计与模型配置的数据层，任务 #30）

| 编号 | 判定 |
|---|---|
| T1 | `bun --cwd apps/api db:generate` 生成 `apps/api/drizzle/0040_*.sql`：含 `galrc_chat_usage`（两处 `ON DELETE SET NULL`、CHECK 含 `stop`/`length`/`aborted`/`error`、`createdAt` 为 timestamptz、两条索引）与 `galrc_ai_chat_settings`（7 列、`id` 主键）；`db:up` 连续两次退出码 0；`db:check` 无差异 |
| T2 | 登录用户完成一轮（`done` 且上游给 usage）→ `galrc_chat_usage` 新增 1 行：`userId`、`conversationId` 为对应用户与会话，`guestKeyHash` 为 NULL，`model` 为该轮生效模型，`promptTokens`/`completionTokens`/`totalTokens` 与 `done.usage` 及求和一致，`finishReason` 为 `stop` 或 `length`，`createdAt` 落在请求开始与结束之间 |
| T3 | 游客完成一轮 → 1 行：`userId` 为 NULL、`conversationId` 为 NULL、`guestKeyHash` = `sha256(cookie galzy_guest_id)` 的 64 位 hex；对 `galrc_chat_usage` 按问题文本 `ILIKE` 搜索无命中 |
| T4 | 删除该会话 → 该 usage 行仍在且 `conversationId` 为 NULL；删除该用户 → 行仍在且 `userId` 为 NULL；后台用户排行把它并入一行「游客/已删除」 |
| T5 | 点停止 → `finishReason='aborted'`；mock 上游 502 与首字节超时 → 各写 1 行 `finishReason='error'`，三个 token 列全为 NULL；写入失败时响应仍正常结束并出现 `chat_usage_write_failed` 日志 |
| T6 | 配置三态：不传 `apiKey` 后 DB `api_key` 不变；传 `""` 后为 NULL（env 也空时 GET `hasApiKey=false`）；传 `your-newapi-api-key` 后写入且 GET、响应与日志均无该明文；每次保存 `updated_at` 更新；重复保存后表里只有 `id=1` 一行 |
| T7 | `getChatConfig()` 异步合并单测（env 基线用 `readEnvChatConfig(env)`）：DB 行有值优先、DB 字段为空回落 env（`CHAT_ENABLED`、`NEWAPI_BASE_URL`、`NEWAPI_API_KEY`、`CHAT_MODEL`、`CHAT_EMBED_MODEL`）；`enabled` 在行存在时取行值；超时、限流、配额、salt、检索参数不读 DB |
| T8 | 保存后查 Meilisearch：workspace `baseUrl` = 生效 `apiBase`、`apiKey` 不回显；default embedder `url` = 生效 `apiBase` + `/embeddings`、`request.model` = 生效 `embeddingModel`；模拟推送失败时 DB 值保留且 PUT 响应 `sync.ok=false` 带原因 |
| T9 | 同一游客 cookie 先在悬浮面板发 1 次、再在 `/chat` 发 1 次 → `galrc_chat_guest_quota.used` 恰好 +2；两处共用 localStorage 的 `activeId`（`galzy.chat.guest.v1`） |
| T10 | R4 无数据层变化：对应提交的 `git diff` 不含 schema、`drizzle/` 或 API 路由文件（仅前端组件与测试） |

---

## 13. 已确认的决策记录（原 Q1–Q3 与游客身份）

任务 #28（2026-12-19）：用户对下列四条给出结论，全部为推荐 A，本规格按此定稿，不再留待拍板的问题。原问题与备选方案保留在表里，便于回看被放弃选项的代价。

| 编号 | 原问题 | 结论（已确认） | 理由与影响 | 回写到 |
|---|---|---|---|---|
| Q1 | 游客登录后，之前那些本地会话怎么呈现？ | 选 A：登录后侧栏只显示服务端会话，本地游客会话保留在浏览器里，退出登录后又能看到。**不迁移、不删除**。 | 登录不导入、不改写本地数据，也不多一个登录流程里的确认步骤；退出登录即回到原来的本地会话。放弃 B（额外分区）要多一套「登录状态下继续写本地」的规则，放弃 C（登录时删除）会丢数据 | §1.1.6、§6.3、§6.6、§8、`chat-page-spec.md` §5.3 |
| Q2 | `chat-page-spec.md` §4.5 的登录用户日限 100 次与「登录用户不限次数」冲突，怎么处理？ | 选 A：`CHAT_RATE_LIMIT_PER_DAY` 默认 `0`（不限），只保留每分钟上限；每分钟上限默认 `50` 次（`CHAT_RATE_LIMIT_PER_MIN`，原默认 10 上调）。 | 日限 100 在真实使用里会撞到；每分钟 50 次足够挡住脚本，也不挡连续追问。放弃 B（保留 100 次/日） | §1.1.7、§5.6、§12 U10、`chat-page-spec.md` §4.5/§7.1 |
| Q3 | IP 维度上限默认值取多少？ | 选 A：每 IP 每 UTC 日 60 次（`CHAT_GUEST_IP_DAILY_LIMIT`）+ 每分钟 50 次（`CHAT_GUEST_IP_PER_MIN`，原默认 10 上调）。不启用原选项 D 的「仅按 browserId 的 20 次上限」。 | 日值 60 保持推荐 A 不变；分钟值按 Q2 的同一口径由 10 上调到 50。选项 D 会与已定的「同一 (浏览器 ID, IP) 合计 20 次」口径冲突 | §1.1.8、§4.1、§4.8、§5.7、§12 G6 |
| 游客身份 | 用什么认游客？A：`(browserId cookie, ipHash)` 组合键；B：引入真实浏览器指纹 | 选 A：维持组合键，不引入真实浏览器指纹。`browserId` 仍由 cookie `galzy_guest_id` 下发。 | VPN 与共享出口下多个用户共用一个 IP，只按 IP 认人会互相吃掉额度；指纹要引入跨站可识别的设备特征，只覆盖「清 cookie + 换 IP」一条路径。代价见 §4.8、假设 A3 与 A11 | §1.1.5、§3、§9 A3/A11 |

---

## 14. 参考资料（仓库内依据）

- `docs/chat-page-spec.md`：v1 规格（本文的增补对象）
- `apps/api/src/modules/chat/{index,model,service}.ts`：现有 `POST /chat/stream`、`parseChatRequest`、`pruneHistory`、`ChatStreamMapper`、`checkRateLimit`、`acquireChatLock`、`chatErrorResponse`、`mapUpstreamHttpError`、`mapUpstreamEventError`、`handleChatStream`
- `apps/api/src/libs/redis/kv.ts`：`incrKv`、`acquireLockKv`、`releaseLockKv`、`safeRedisOp`、`isRedisEnabled`
- `apps/api/src/modules/views/index.ts`：现有的 `getClientIp`（`x-client-ip` → `server.requestIP`）
- `apps/api/src/db/schema/auth.ts`：`galrc_user`（FK 目标）、`galrc_session`、`galrc_account`（`onDelete: 'cascade'` 写法）
- `apps/api/src/db/schema/content.ts`：`galrc_comments` 的列命名与索引写法
- `apps/api/src/db/schema/index.ts`、`apps/api/src/db/up.ts`、`apps/api/src/db/migrate.ts`、`apps/api/drizzle.config.ts`、`apps/api/drizzle/meta/_journal.json`：迁移流程与产物
- `apps/api/src/modules/auth/{service,index}.ts`：`auth.api.getSession`、CORS 允许来源、Better Auth 配置
- `apps/web/src/api/chat.ts`：现有 SSE 中继、心跳、`guardAbortStream`
- `apps/web/src/lib/request-context.ts`、`apps/web/src/lib/ip-pass.ts`、`apps/web/src/lib/cookie-pass.ts`：客户端 IP 与 cookie 透传
- `apps/web/src/server/auth/server-session.ts`：better-auth cookie 的匹配写法
- `apps/web/src/components/chat/*`：现有页面组件（`chat-page.tsx` 状态机、`chat-composer.tsx`、`chat-types.ts`）
- `apps/web/src/hooks/use-local-storage-state.ts`：本地存储的补水与降级写法
- `apps/web/src/components/ui/{sheet,alert-dialog,dropdown-menu}.tsx`：抽屉、确认、菜单组件
- `apps/web/src/api/index.ts`、`apps/web/src/lib/bff/`：web 路由与 BFF 出口
- `docker-compose.local.yml`：本地 Postgres/Redis/Meilisearch 版本与 Redis AOF 配置
- `AGENTS.md`：Drizzle 迁移规则、Redis 使用约定、BFF 注册表生成命令
- v4 增量依据：`apps/api/scripts/chat-setup.ts`（现有 workspace / default embedder 推送写法）；`apps/api/src/modules/moderation/{service,model}.ts`（`galrc_ai_moderation_settings` 单行表、`hasApiKey` 与 apiKey 三态写法）；`apps/api/src/modules/search/embedders.ts`（嵌入器扁平形状）；`apps/web/src/components/admin/meilisearch/embedders-tab.tsx` 与 `apps/web/src/pages/admin/meilisearch.tsx`（模型配置 tab 与主从说明落点）；`apps/web/src/components/chat/chat-header.tsx`（v4 删除对象）；`apps/web/src/pages/__root.tsx` 的 AppChrome（悬浮入口挂载点）

---

## 15. 增量规格 v4（2026-12-20，任务 #30）：R1–R4 的数据层、迁移与隐私

任务 #30 拍板 D1–D5 后，本文承担四项需求中与表结构、迁移、身份键、配额与隐私相关的部分；接口、页面、推送与交互见 `docs/chat-page-spec.md` §13。编号对应：

| 原始需求 | 本文落点 |
|---|---|
| R1.1 `galrc_chat_usage` 表结构、写入、删除保留 | §2.8、§15.1 |
| R1.2 统计查询的聚合、分组与权限口径 | §15.1.2、`chat-page-spec.md` §13.1.3–§13.1.4 |
| R1.3 Asia/Shanghai 自然日与 `to_char` | §15.1.3、`chat-page-spec.md` §13.1.5 |
| R2.1 `galrc_ai_chat_settings` 单行表、apiKey 不回显与三态 | §2.9、§15.2.1 |
| R2.2 运行期 DB 优先回落 env | §15.2.2 |
| R2.3 写库后推送 Meilisearch、失败保留 DB 值 | §15.2.3 |
| R3.1–R3.3 悬浮入口与游客会话、配额共用 | §15.3 |
| R4.1–R4.2 移除 ChatHeader（无数据模型变更） | §15.4 |

### 15.1 R1 用量统计

#### 15.1.1 表与写入（R1.1）

- 表定义见 §2.8；迁移见 §2.7.1。每次通过门禁的提问一行，登录与游客都写；`userId` 与 `conversationId` 两处外键 `ON DELETE SET NULL`，删除用户或会话不丢统计行。
- 游客行：`userId = NULL`、`conversationId = NULL`、`guestKeyHash = sha256(browserId)` 的 64 位 hex；不存原始 browserId、IP、问题或回答文本。
- `model` 必填（生效模型名）；`promptTokens`/`completionTokens`/`totalTokens` 可空且不把「上游没给」写成 0；`finishReason` 四值 CHECK；`createdAt` 为 timestamptz，取请求受理时刻。
- 与 `galrc_chat_guest_quota` 独立：不参与配额扣减或退回；配额被退回的一轮仍记 1 行 `finishReason='error'`。

#### 15.1.2 聚合口径（R1.2）

- 请求数 = 行数（含 `finishReason='error'` 的失败尝试）；token 合计对 NULL 按 0 累加（`SUM(COALESCE(col,0))`）。
- 按日分桶、区间合计、可选按 `model` 拆分由 SQL 聚合完成，无读缓存（仓库规则）。
- 用户排行分组：`userId` 非空按用户聚合（昵称与邮箱取自 `galrc_user`）；`userId IS NULL` 的全部行（游客 + 已删除用户，后者由 `ON DELETE SET NULL` 保留）合并为一行「游客/已删除」。昵称/邮箱搜索只匹配 `galrc_user.name` / `email`，带搜索词时不含该汇总行。
- 权限：统计接口与配置接口均为 admin（`isAdmin: true`）；未登录 401、非管理员 403。

#### 15.1.3 时区（R1.3）

- 日界按 Asia/Shanghai；范围过滤转成 UTC 时间戳：`createdAt >= (from::date)::timestamp AT TIME ZONE 'Asia/Shanghai'` 且 `createdAt < ((to::date + 1)::timestamp AT TIME ZONE 'Asia/Shanghai')`（左闭右开），走 `idx_galrc_chat_usage_created`。
- 日期标签一律由 `to_char("createdAt" AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD')` 生成固定字符串；禁止 `::text` 转换（不依赖服务器或会话 DateStyle）。
- 「今天」由 `to_char(now() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD')` 取得；无请求的日期桶由 API 层补 0，日期串仍由同一 `to_char` 或日期算术产生。

### 15.2 R2 配置表（R2.1–R2.3）

#### 15.2.1 表与保存三态（R2.1）

- 单行 `galrc_ai_chat_settings`（§2.9），`id` 恒为 1（`INSERT ... ON CONFLICT (id) DO UPDATE`）；列 snake_case，接口 camelCase。
- `api_key` 为 NULL 或空串时回落 env `NEWAPI_API_KEY`；任何 GET 与 PUT 响应、日志、错误信息都不含明文，只回 `hasApiKey`（DB 非空或回落 env 非空）。
- 保存三态：不传 = 保留；空串 = 清空（DB 写 NULL）；非空 = 覆盖（trim，去粘贴的 `Bearer ` 前缀）。`apiBase` / `chatModel` / `embeddingModel` 传空串 = 清空并回落 env。

#### 15.2.2 与 env 的关系（R2.2）

- 运行期 `getChatConfig()` 改为异步并做 DB 优先合并（env 基线纯函数 `readEnvChatConfig(env)`）：行存在取行值（`api_base` / `api_key` / `chat_model` / `embedding_model` 为空则回落 env），行不存在全部取 env；`enabled` 在行存在时取行值、不回落。
- 仅 `enabled`、`apiBase`、`apiKey`、`chatModel`、`embeddingModel` 入 DB；超时、重试、限流、配额、salt、历史与检索参数留 env，DB 无对应列（全表见 `chat-page-spec.md` §13.2.2）。
- `chat-setup.ts` 读取同一生效值，后台保存过的值不会被脚本用 env 覆盖。

#### 15.2.3 推送与失败（R2.3）

- 保存顺序：DB upsert（事务）→ PATCH Meilisearch workspace（`source: "openAi"`、`baseUrl`、`apiKey`）→ PATCH default embedder（`url` = 生效 `apiBase` + `/embeddings`、`apiKey`、`request.model` = 生效 `embeddingModel`，其余字段保留）→ 等任务终态（单任务超时 30s）。
- 推送失败不回滚 DB；PUT 仍返回 200 且 `sync.ok=false` 带原因（`issues`），刷新后 GET 比对 Meilisearch 当前值复现同一结论。
- `embeddingModel` 变更需二次确认：未带 `confirmEmbeddingModelChange: true` 时 409 `embedding_model_change_unconfirmed`，不写 DB、不推送；保存后不自动重建索引，提示需全量重建（已知嵌入限流 429）。
- 测试与文档一律用占位 `https://<your-newapi-host>/v1` 与 `your-newapi-api-key`；真实域名与密钥不入仓库。

### 15.3 R3 悬浮入口与本规格的关系（R3.1–R3.3）

- 无新增表、无接口变更：面板复用 `POST /api/chat/stream`、`GET /api/chat/quota` 与 `chat/conversations.*` BFF；游客会话仍是 localStorage 键 `galzy.chat.guest.v1`（§6.4），面板与 `/chat` 共享同一份会话结构与 `activeId`；登录用户仍走服务端会话。
- 游客配额仍按 `(browserId cookie, ipHash)` 单一口径（§3.1、§4.1）：面板与 `/chat` 发问扣同一条 `galrc_chat_guest_quota`，20 次上限、IP 限流与配额不可用的错误码沿用 §4、§5.4，不新增错误码。
- 游客用量写入仍是一行 `galrc_chat_usage`（§2.8），与入口无关。

### 15.4 R4 移除 ChatHeader（R4.1–R4.2）

- 纯前端展示变更：数据模型、迁移、接口、配额都不变。
- R18 与 AI 免责文案不迁移到任何位置；不新增替代字段或接口。

### 15.5 v4 在本规格内修订的既有条目

| 条目 | 改动 |
|---|---|
| 状态行 | v3 → v4，指向 §2.8–§2.9 与 §15 |
| §0 对应关系 | 增任务 #30 第 9 行 |
| §2 引言 | 三张表 → 三张 v1 表 + 两张 v4 表 |
| §2.4 关系图与说明 | 增 `galrc_chat_usage` 两处 SET NULL 保留行、`galrc_ai_chat_settings` 单行表 |
| §2.5 映射表 | token 用量另写 usage 表、游客用量行、apiKey 只存配置表 |
| §2.7 | 增 §2.7.1：0040 迁移与两张表的 Drizzle 草稿 |
| §5.1 路由总览 | 增两个统计接口与两个配置接口（admin） |
| §7.1 游客输入不进数据库 | 游客写 quota 与 usage 两表，两表都无文本 |
| §7.6 内容与运营约束 | 增 `api_key` 明文存库与不回显说明 |
| §8 本期不做 | 增用量文本维度/导出/清理、悬浮面板会话列表 |
| §11 迭代计划 | 指向 `chat-page-spec.md` §13.7 的迭代 7–12 |
| §12 验收清单 | 增 T 组（T1–T10） |
| §14 参考资料 | 增 v4 依据 |
| §16 变更记录 | 原 §15 改为 §16，追加 v4 行 |

### 15.6 假设（v4）

| 编号 | 假设 | 依据 | 验证方法 | 不成立时 |
|---|---|---|---|---|
| A12 | `to_char("createdAt" AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD')` 的分桶查询在现有数据量下可接受，范围过滤走 `idx_galrc_chat_usage_created` | 每轮 1 行，月级到十万级行数 | 用 30 天范围对 10 万行样本 EXPLAIN 两条统计 SQL | 增加按日预聚合表或物化视图 |
| A13 | GET 返回生效值 + `hasApiKey` 足以让管理员判断 DB 值与环境变量值的来源 | 表单初值取生效值，`hasApiKey` 合并 DB 与 env | 评审确认 + T7 单测 | GET 为每个字段增加 `source: "db" \| "env"` 标记 |

---

## 16. 变更记录

| 日期 | 版本 | 变更 |
|---|---|---|
| 2026-12-19 | v1 | 初稿：三张新表与迁移流程、游客 cookie 身份、硬配额（PostgreSQL）与 IP 维度限流（Redis）、会话 CRUD 与 `/chat/stream` 增量、侧栏/抽屉与本地存储、失败降级、安全与日志、假设清单、与现有 chat 规格的冲突与改法、迭代计划、验收清单（M/G/U/S/F）、三个待拍板问题 |
| 2026-12-19 | v2 | 按任务 #28 的用户确认定稿：每分钟上限 10 → 50（`CHAT_RATE_LIMIT_PER_MIN` 与 `CHAT_GUEST_IP_PER_MIN`；§4.1、§4.8、§5.6、§5.7、§12 G6/U10）；游客身份确认为 `(browserId, ipHash)` 组合键、不引入浏览器指纹（§1.1.5、§3、§9 A11）；Q1–Q3 确认为 A，§13 改为已确认的决策记录（§1.1.6–1.1.8） |
| 2026-12-20 | v3 | 按任务 #29 的用户拍板与 #26 验收 N5 的实测纠正 Redis 不可达（`NODE_ENV=production` 且 `REDIS_URL` 指向不可达端口）时的登录用户结果：§12 G7 由「仍可正常发问（沿用 §4.5 现状）」改为返回 409 `busy`；§4.6 表登录用户列由「`safeRedisOp` 返回 0，放行」改为实际链路（`incrKv` 降级为 0 不触发 429，`acquireLockKv` 降级为 false → 409 `busy`）。该行为是既有 `acquireChatLock` 行为，本特性不改。游客仍为 503 `guest_quota_unavailable` |
| 2026-12-20 | v4 | 按任务 #30 用户拍板的 D1–D5 写入 R1–R4 数据层增量（§15）：§2 增 `galrc_chat_usage`（§2.8）与 `galrc_ai_chat_settings`（§2.9）及 §2.7.1 的 0040 迁移草稿；§2.4 补删除置空不删统计行；§2.5/§7.1/§7.6 更新游客写入与 apiKey 存库边界；§5.1 增 admin 接口；§8/§11/§12 增排除项、迭代指向与 T 组验收（T1–T10）；§14 增依据；状态行改 v4 |
