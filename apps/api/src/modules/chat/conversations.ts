import { and, desc, eq, lt, or, sql } from 'drizzle-orm'
import { db } from '../../db/client'
import { chatConversations, chatMessages } from '../../db/schema/chat'
import {
  type ChatDownloadWidget,
  type ChatSourceItem,
  type ChatTagRankingWidget,
  logChat,
} from './service'
import type { ChatToolStep } from './tools'

export const DEFAULT_CONVERSATION_TITLE = '新对话'
const AUTO_TITLE_GRAPHEMES = 30
const CONTROL_CHARS_RE = /\p{Cc}/gu
const CONVERSATION_ID_RE = /^[A-Za-z0-9_-]{8,64}$/

export function graphemes(text: string): string[] {
  try {
    if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
      const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' })
      return Array.from(segmenter.segment(text), (item) => item.segment)
    }
  } catch {
    /* 降级到 code unit 切分 */
  }
  return Array.from(text)
}

export function countGraphemes(text: string): number {
  return graphemes(text).length
}

export function autoTitle(question: string): string {
  const parts = graphemes(question.trim())
  if (parts.length <= AUTO_TITLE_GRAPHEMES) return parts.join('')
  return parts.slice(0, AUTO_TITLE_GRAPHEMES - 1).join('') + '…'
}

export function cleanTitleInput(raw: string): string {
  return raw.replace(CONTROL_CHARS_RE, '').trim()
}

type ConversationRow = typeof chatConversations.$inferSelect

export type ConversationDto = {
  id: string
  title: string
  createdAt: string
  updatedAt: string
}

function toIso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString()
}

function toConversationDto(row: ConversationRow): ConversationDto {
  return {
    id: row.id,
    title: row.title,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  }
}

export function encodeCursor(updatedAt: Date, id: string): string {
  return Buffer.from(`${updatedAt.getTime()}|${id}`, 'utf8').toString(
    'base64url',
  )
}

export function decodeCursor(
  cursor: string,
): { updatedAt: Date; id: string } | null {
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8')
    const index = raw.indexOf('|')
    if (index <= 0) return null
    const ms = Number(raw.slice(0, index))
    const id = raw.slice(index + 1)
    if (!Number.isFinite(ms) || !id) return null
    return { updatedAt: new Date(ms), id }
  } catch {
    return null
  }
}

export async function listConversations(
  userId: string,
  limit: number,
  cursor: string | null,
): Promise<{ items: ConversationDto[]; nextCursor: string | null }> {
  const conditions = [eq(chatConversations.userId, userId)]
  if (cursor) {
    const decoded = decodeCursor(cursor)
    if (decoded) {
      conditions.push(
        or(
          lt(chatConversations.updatedAt, decoded.updatedAt),
          and(
            eq(chatConversations.updatedAt, decoded.updatedAt),
            lt(chatConversations.id, decoded.id),
          ),
        )!,
      )
    }
  }
  const rows = await db
    .select()
    .from(chatConversations)
    .where(and(...conditions))
    .orderBy(desc(chatConversations.updatedAt), desc(chatConversations.id))
    .limit(limit + 1)
  const hasMore = rows.length > limit
  const page = rows.slice(0, limit)
  const last = page[page.length - 1]
  return {
    items: page.map(toConversationDto),
    nextCursor: hasMore && last ? encodeCursor(last.updatedAt, last.id) : null,
  }
}

export async function countConversations(userId: string): Promise<number> {
  const rows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(chatConversations)
    .where(eq(chatConversations.userId, userId))
  return Number(rows[0]?.count ?? 0)
}

export async function createConversation(
  userId: string,
  title: string,
  clientProvidedId?: string,
): Promise<ConversationDto> {
  const id =
    clientProvidedId && CONVERSATION_ID_RE.test(clientProvidedId)
      ? clientProvidedId
      : crypto.randomUUID()
  const existing = await findConversation(userId, id)
  if (existing) return existing

  const rows = await db
    .insert(chatConversations)
    .values({ id, userId, title })
    .onConflictDoNothing()
    .returning()
  if (rows[0]) return toConversationDto(rows[0])

  // 若与其他用户的 ID 罕见冲突，退回服务端重新生成 UUID
  const fallbackId = crypto.randomUUID()
  const fallbackRows = await db
    .insert(chatConversations)
    .values({ id: fallbackId, userId, title })
    .returning()
  return toConversationDto(fallbackRows[0])
}

export async function findConversation(
  userId: string,
  id: string,
): Promise<ConversationDto | null> {
  const rows = await db
    .select()
    .from(chatConversations)
    .where(
      and(eq(chatConversations.id, id), eq(chatConversations.userId, userId)),
    )
    .limit(1)
  return rows[0] ? toConversationDto(rows[0]) : null
}

export async function conversationExists(
  userId: string,
  id: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: chatConversations.id })
    .from(chatConversations)
    .where(
      and(eq(chatConversations.id, id), eq(chatConversations.userId, userId)),
    )
    .limit(1)
  return rows.length > 0
}

export type MessageDto = {
  id: string
  seq: number
  role: 'user' | 'assistant' | 'tool'
  content: string
  model: string | null
  finishReason: string | null
  usage: { promptTokens: number; completionTokens: number } | null
  sources: ChatSourceItem[] | null
  steps?: ChatToolStep[] | null
  tagRanking?: ChatTagRankingWidget | null
  downloads?: ChatDownloadWidget | null
  toolCalls: unknown
  toolCallId: string | null
  tool_call_id: string | null
  createdAt: string
}

const SOURCE_URL_RE = /^\/[A-Za-z0-9_-]+$/

export function sanitizeSources(raw: unknown): ChatSourceItem[] | null {
  if (!Array.isArray(raw)) return null
  const out: ChatSourceItem[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const src = item as Record<string, unknown>
    if (typeof src.id !== 'string' || !src.id) continue
    const url = typeof src.url === 'string' ? src.url : `/${src.id}`
    if (!SOURCE_URL_RE.test(url)) continue
    const coverUrl =
      typeof src.coverUrl === 'string' && /^https?:\/\//i.test(src.coverUrl)
        ? src.coverUrl
        : null
    const titles = Array.isArray(src.titles_obj)
      ? src.titles_obj
          .filter(
            (t): t is Record<string, unknown> => !!t && typeof t === 'object',
          )
          .map((t) => ({
            lang: typeof t.lang === 'string' ? t.lang : null,
            title: typeof t.title === 'string' ? t.title : null,
          }))
      : []
    out.push({
      id: src.id,
      titles_obj: titles,
      olang: typeof src.olang === 'string' ? src.olang : null,
      coverUrl,
      rating: typeof src.rating === 'number' ? src.rating : null,
      releasedFirst:
        typeof src.releasedFirst === 'string' ? src.releasedFirst : null,
      ...(typeof src.updatedAt === 'string'
        ? { updatedAt: src.updatedAt }
        : {}),
      url,
    })
  }
  return out.length > 0 ? out : null
}

type StoredAssistantMeta = {
  _assistantMeta: true
  steps?: ChatToolStep[] | null
  tagRanking?: ChatTagRankingWidget | null
  downloads?: ChatDownloadWidget | null
}

function isStoredAssistantMeta(raw: unknown): raw is StoredAssistantMeta {
  return (
    !!raw &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    (raw as Record<string, unknown>)._assistantMeta === true
  )
}

function toMessageDto(row: typeof chatMessages.$inferSelect): MessageDto {
  const role =
    row.role === 'assistant' || row.role === 'tool' ? row.role : 'user'
  const meta = isStoredAssistantMeta(row.toolCalls) ? row.toolCalls : null
  return {
    id: row.id,
    seq: row.seq,
    role,
    content: row.content,
    model: row.model,
    finishReason: row.finishReason,
    usage: (row.usage as MessageDto['usage']) ?? null,
    sources: sanitizeSources(row.sources),
    ...(meta?.steps ? { steps: meta.steps } : {}),
    ...(meta?.tagRanking ? { tagRanking: meta.tagRanking } : {}),
    ...(meta?.downloads ? { downloads: meta.downloads } : {}),
    toolCalls: meta ? null : (row.toolCalls ?? null),
    toolCallId: row.toolCallId ?? null,
    tool_call_id: row.toolCallId ?? null,
    createdAt: toIso(row.createdAt),
  }
}

export async function getConversationWithMessages(
  userId: string,
  id: string,
  limit: number,
): Promise<{
  conversation: ConversationDto
  messages: MessageDto[]
  hasMore: boolean
} | null> {
  const conversation = await findConversation(userId, id)
  if (!conversation) return null
  const rows = await db
    .select()
    .from(chatMessages)
    .where(eq(chatMessages.conversationId, id))
    .orderBy(desc(chatMessages.seq))
    .limit(limit + 1)
  const hasMore = rows.length > limit
  const page = rows.slice(0, limit).reverse()
  return {
    conversation,
    messages: page.map(toMessageDto),
    hasMore,
  }
}

export async function renameConversation(
  userId: string,
  id: string,
  title: string,
): Promise<ConversationDto | null> {
  const rows = await db
    .update(chatConversations)
    .set({ title, updatedAt: new Date() })
    .where(
      and(eq(chatConversations.id, id), eq(chatConversations.userId, userId)),
    )
    .returning()
  return rows[0] ? toConversationDto(rows[0]) : null
}

export async function deleteConversation(
  userId: string,
  id: string,
): Promise<boolean> {
  const rows = await db
    .delete(chatConversations)
    .where(
      and(eq(chatConversations.id, id), eq(chatConversations.userId, userId)),
    )
    .returning({ id: chatConversations.id })
  return rows.length > 0
}

export type AppendedMessage = {
  role: string
  content: string
  tool_calls?: unknown
  tool_call_id?: string | null
}

export type PersistTurnInput = {
  userId: string
  conversationId: string
  requestId: string
  userMessage: string
  appended: AppendedMessage[]
  assistant: {
    content: string
    model: string
    finishReason: 'stop' | 'length' | 'aborted'
    usage: { promptTokens: number; completionTokens: number } | null
    sources: ChatSourceItem[] | null
    steps?: ChatToolStep[] | null
    tagRanking?: ChatTagRankingWidget | null
    downloads?: ChatDownloadWidget | null
  } | null
}

export async function persistChatTurn(input: PersistTurnInput): Promise<void> {
  await db.transaction(async (tx) => {
    const lockRows = (await tx.execute(
      sql`SELECT id, title FROM galrc_chat_conversations WHERE id = ${input.conversationId} AND "userId" = ${input.userId} FOR UPDATE`,
    )) as unknown as Array<{ id: string; title: string }>
    const conversation = lockRows[0]
    if (!conversation) {
      logChat({
        requestId: input.requestId,
        conversationId: input.conversationId,
        userId: input.userId,
        persist: 'skipped',
      })
      return
    }

    const maxRows = (await tx.execute(
      sql`SELECT COALESCE(MAX(seq), 0)::int AS max FROM galrc_chat_messages WHERE "conversationId" = ${input.conversationId}`,
    )) as unknown as Array<{ max: number }>
    let seq = Number(maxRows[0]?.max ?? 0)
    const initialSeq = seq

    const lastRows = await tx
      .select({ role: chatMessages.role, content: chatMessages.content })
      .from(chatMessages)
      .where(eq(chatMessages.conversationId, input.conversationId))
      .orderBy(desc(chatMessages.seq))
      .limit(1)
    const lastMessage = lastRows[0]

    const toInsert: Array<{
      role: 'user' | 'assistant' | 'tool'
      content: string
      model?: string | null
      finishReason?: string | null
      usage?: unknown
      sources?: unknown
      toolCalls?: unknown
      toolCallId?: string | null
    }> = []

    const skipUser =
      !!lastMessage &&
      lastMessage.role === 'user' &&
      lastMessage.content === input.userMessage
    if (!skipUser && input.userMessage.trim() !== '') {
      toInsert.push({ role: 'user', content: input.userMessage })
    }

    for (const item of input.appended) {
      if (item.role !== 'tool' && item.role !== 'assistant') continue
      const row: (typeof toInsert)[number] = {
        role: item.role,
        content: typeof item.content === 'string' ? item.content : '',
      }
      if (item.tool_calls !== undefined) row.toolCalls = item.tool_calls
      if (item.tool_call_id !== undefined) {
        row.toolCallId =
          typeof item.tool_call_id === 'string'
            ? item.tool_call_id.slice(0, 128)
            : null
      }
      toInsert.push(row)
    }

    if (input.assistant) {
      const { content, sources, steps, tagRanking, downloads } = input.assistant
      if (
        content.trim() !== '' ||
        (sources && sources.length > 0) ||
        tagRanking ||
        downloads
      ) {
        const hasMeta =
          (steps && steps.length > 0) || !!tagRanking || !!downloads
        const metaPayload: StoredAssistantMeta | null = hasMeta
          ? {
              _assistantMeta: true,
              ...(steps && steps.length > 0 ? { steps } : {}),
              ...(tagRanking ? { tagRanking } : {}),
              ...(downloads ? { downloads } : {}),
            }
          : null
        toInsert.push({
          role: 'assistant',
          content,
          model: input.assistant.model.slice(0, 64),
          finishReason: input.assistant.finishReason,
          usage: input.assistant.usage ?? null,
          sources: sources && sources.length > 0 ? sources : null,
          toolCalls: metaPayload,
        })
      }
    }

    for (const row of toInsert) {
      seq += 1
      await tx.insert(chatMessages).values({
        id: crypto.randomUUID(),
        conversationId: input.conversationId,
        seq,
        role: row.role,
        content: row.content,
        model: row.model ?? null,
        finishReason: row.finishReason ?? null,
        usage: row.usage ?? null,
        sources: row.sources ?? null,
        toolCalls: row.toolCalls ?? null,
        toolCallId: row.toolCallId ?? null,
      })
    }

    const isFirstUserMessage =
      initialSeq === 0 && !skipUser && input.userMessage.trim() !== ''
    const nextTitle =
      conversation.title === DEFAULT_CONVERSATION_TITLE && isFirstUserMessage
        ? autoTitle(input.userMessage)
        : conversation.title

    await tx
      .update(chatConversations)
      .set({ updatedAt: new Date(), title: nextTitle })
      .where(
        and(
          eq(chatConversations.id, input.conversationId),
          eq(chatConversations.userId, input.userId),
        ),
      )
  })
}
