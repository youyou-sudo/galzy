import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core'
import { users } from './auth'

/**
 * galrc_ai_chat_settings — Chat / Meilisearch 用的大模型 API 配置（单行表，id 恒为 1）。
 *
 * 形状沿用 galrc_ai_moderation_settings：单行强类型表，apiKey 只在服务端使用，
 * 读取接口永不返回明文（只回 hasApiKey）。空值语义 = 「未配置」→ 运行期回落环境变量
 * （NEWAPI_BASE_URL / NEWAPI_API_KEY / CHAT_MODEL / CHAT_EMBED_MODEL），这样 DB 为空时
 * 旧行为完全不变，管理员上线后在后台表单填一次即可切换为 DB 为准。
 *
 * enabled 是「启用 AI 问答」总开关：行存在时覆盖环境变量 CHAT_ENABLED；行不存在时
 * 回落 CHAT_ENABLED。
 */
export const aiChatSettings = pgTable('galrc_ai_chat_settings', {
  id: integer('id').primaryKey(),
  enabled: boolean('enabled').notNull().default(false),
  /** OpenAI 兼容接口的 base URL（如 https://<newapi-host>/v1）。 */
  apiBase: text('api_base').notNull().default(''),
  /** API Key；三态保存：不传=保留、空串=清空、非空=覆盖。 */
  apiKey: text('api_key'),
  chatModel: varchar('chat_model', { length: 128 }).notNull().default(''),
  embeddingModel: varchar('embedding_model', { length: 128 })
    .notNull()
    .default(''),
  /** 自定义系统提示词；空串表示使用代码内置默认提示词。 */
  systemPrompt: text('system_prompt').notNull().default(''),
  /** 站点资料与补充知识（如解压码、下载说明、FAQ 等），非空时追加到系统提示词末尾。 */
  siteKnowledge: text('site_knowledge').notNull().default(''),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
})

// galrc_chat_conversations — 登录用户的 chat 会话（见 docs/chat-history-spec.md §2.1）
export const chatConversations = pgTable(
  'galrc_chat_conversations',
  {
    id: varchar('id', { length: 64 }).primaryKey(),
    userId: varchar('userId', { length: 255 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 120 }).notNull().default('新对话'),
    createdAt: timestamp('createdAt', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updatedAt', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    userUpdatedIdx: index('idx_galrc_chat_conversations_user_updated').on(
      table.userId,
      table.updatedAt.desc(),
      table.id.desc(),
    ),
  }),
)

// galrc_chat_messages — 登录用户会话内的消息（见 docs/chat-history-spec.md §2.2）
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
    createdAt: timestamp('createdAt', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    conversationSeqUniq: uniqueIndex(
      'idx_galrc_chat_messages_conversation_seq',
    ).on(table.conversationId, table.seq),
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

// galrc_chat_usage — 每次提问一行的 token 用量明细（docs/chat-history-spec.md §2.8）。
// 登录与游客都写；删除用户/会话时外键置 NULL，行保留（统计不丢）。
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

// galrc_chat_guest_quota — 游客配额计数（不存任何消息内容，见 §2.3）
export const chatGuestQuota = pgTable(
  'galrc_chat_guest_quota',
  {
    browserId: varchar('browserId', { length: 64 }).notNull(),
    ipHash: varchar('ipHash', { length: 64 }).notNull(),
    used: integer('used').notNull().default(0),
    firstUsedAt: timestamp('firstUsedAt', { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastUsedAt: timestamp('lastUsedAt', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    pk: primaryKey({
      name: 'pk_galrc_chat_guest_quota',
      columns: [table.browserId, table.ipHash],
    }),
    ipIdx: index('idx_galrc_chat_guest_quota_ip').on(
      table.ipHash,
      table.lastUsedAt,
    ),
  }),
)
