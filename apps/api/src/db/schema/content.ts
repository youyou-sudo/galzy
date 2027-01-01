import { relations, sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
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
import { vn } from './vndb'

// galrc_other — 非VNDB条目
export const others = pgTable(
  'galrc_other',
  {
    id: serial('id').primaryKey(),
    title: jsonb('title'),
    alias: text('alias'),
    introduction: text('introduction'),
    description: text('description'),
    status: text('status'),
  },
  (table) => ({
    statusIdx: index('idx_galrc_other_status').on(table.status),
  }),
)

// galrc_media — 媒体文件
export const media = pgTable(
  'galrc_media',
  {
    hash: text('hash').primaryKey(),
    name: text('name').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    type: varchar('type', { length: 255 }).notNull(),
    cover: boolean('cover').notNull().default(false),
    thumbHash: text('thumb_hash'),
  },
  (table) => ({
    typeIdx: index('idx_galrc_media_type').on(table.type),
    coverIdx: index('idx_galrc_media_cover').on(table.cover),
  }),
)

// galrc_other_media — 条目-媒体关联
export const otherMedia = pgTable(
  'galrc_other_media',
  {
    id: serial('id').primaryKey(),
    otherId: integer('other_id')
      .notNull()
      .references(() => others.id, { onDelete: 'cascade' }),
    mediaHash: text('media_hash')
      .notNull()
      .references(() => media.hash, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull(),
    createdAt: timestamp('createdAt', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updatedAt', { withTimezone: true }).defaultNow(),
    cover: boolean('cover').notNull().default(false),
  },
  (table) => ({
    otherIdIdx: index('idx_galrc_other_media_other_id').on(table.otherId),
    mediaHashIdx: index('idx_galrc_other_media_media_hash').on(table.mediaHash),
    sortOrderIdx: index('idx_galrc_other_media_sort_order').on(table.sortOrder),
    createdAtIdx: index('idx_galrc_other_media_created_at').on(table.createdAt),
  }),
)

// galrc_alistb — 游戏文件条目关联（由 Cloudreve 目录同步，历史名保留 alistb）
//
// 锚点模型（见 apps/api/src/libs/identity/CONTRACT.md）：
// - id  = 锚点键：'vNNN'（VNDB 锚点）或 'kgX'（kungal work 锚点）；
// - vid = VNDB 锚点（可空）；kungal_id = kungal work id（可空，原样大小写）；
// - display_id = 展示身份（'vNNN' 优先，否则 'kgX'）——路由 / Meili 文档 id /
//   event_views.target_id / gameDownloadStats.game_id / 热榜一律只用它。
//   只要有 vndb 锚点，展示身份就是 vNNN；kungal 侧后补 vndb 锚点时该行原地升级。
export const alistb = pgTable(
  'galrc_alistb',
  {
    id: varchar('id', { length: 512 }).notNull().primaryKey(),
    vid: varchar('vid', { length: 255 }),
    // 与 galrc_other.id（serial / int4）同型：bigint 会让 `o.id = a.other` 变成
    // int4 = int8 比较，无法命中 galrc_other.id 上的索引。
    other: integer('other'),
    path: jsonb('path'),
    /** 'vndb' | 'kungal' | 'other'，存量行 backfill 为 'vndb' */
    anchorKind: text('anchor_kind').notNull().default('vndb'),
    /** kungal work id（原样大小写；唯一索引建在 lower(kungal_id) 上） */
    kungalId: text('kungal_id'),
    /** 展示身份：'vNNN' 或 'kgX'。存量行 backfill 为 id；非空才让唯一索引真正生效 */
    displayId: text('display_id').notNull(),
  },
  (table) => ({
    vidIdx: index('idx_galrc_alistb_vid').on(table.vid),
    otherIdx: index('idx_galrc_alistb_other').on(table.other),
    vidOtherIdx: index('idx_galrc_alistb_vid_other').on(table.vid, table.other),
    // 不变量：每个展示身份只允许一行（kungal → vndb 原地升级时同事务改 id/display_id）
    displayIdIdx: uniqueIndex('uq_galrc_alistb_display_id').on(table.displayId),
    // 同一 kungal work id 大小写不敏感唯一
    kungalIdIdx: uniqueIndex('uq_galrc_alistb_kungal_id').on(
      sql`lower(${table.kungalId})`,
    ),
  }),
)

// galrc_external_ids — 外部锚点别名 → 展示身份归一（见 CONTRACT.md §3）
//
// 用途：① kungal/bangumi/dlsite/… 的 external_id 统一归一到 vndb 锚点，
// 保证同一作品无论网盘用哪种命名都落到同一条目；② 旧 'kgX' 链接永久可解析
// （kind='kungal'）→ 302 到当前 vndb 路由。
// 语义：kind 小写；external_id 在 vndb 侧小写、kungal 侧原样（与 alistb.kungal_id 一致）。
export const externalIds = pgTable(
  'galrc_external_ids',
  {
    kind: varchar('kind', { length: 32 }).notNull(),
    externalId: varchar('external_id', { length: 255 }).notNull(),
    canonicalKind: varchar('canonical_kind', { length: 32 })
      .notNull()
      .default('vndb'),
    canonicalId: varchar('canonical_id', { length: 255 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    // 复合主键：一个外部锚点只允许一条归一目标
    pk: primaryKey({ columns: [table.kind, table.externalId] }),
    canonicalIdIdx: index('idx_galrc_external_ids_canonical_id').on(
      table.canonicalId,
    ),
  }),
)

// galrc_article — 文章
export const articles = pgTable(
  'galrc_article',
  {
    id: serial('id').primaryKey(),
    vid: varchar('vid', { length: 255 }),
    // 同型 galrc_other.id（int4），理由同 galrc_alistb.other。
    otherid: integer('otherid'),
    author: text('author'),
    title: varchar('title', { length: 255 }),
    content: text('content'),
    contentType: text('contentType').notNull().default('markdown'),
    copyright: text('copyright'),
    type: varchar('type', { length: 255 }),
    status: varchar('status', { length: 255 }).notNull().default('published'),
    createdAt: timestamp('createdAt', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updatedAt', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    vidIdx: index('idx_galrc_article_vid').on(table.vid),
    otheridIdx: index('idx_galrc_article_otherid').on(table.otherid),
    authorIdx: index('idx_galrc_article_author').on(table.author),
    typeIdx: index('idx_galrc_article_type').on(table.type),
    statusIdx: index('idx_galrc_article_status').on(table.status),
    createdAtIdx: index('idx_galrc_article_created_at').on(table.createdAt),
    typeStatusCreatedIdx: index('idx_galrc_article_type_status_created').on(
      table.type,
      table.status,
      table.createdAt,
    ),
  }),
)

// galrc_zhtag — 中文标签
export const zhtags = pgTable(
  'galrc_zhtag',
  {
    id: varchar('id', { length: 255 }).notNull().primaryKey(),
    name: text('name'),
    alias: text('alias'),
    description: text('description'),
    exhibition: boolean('exhibition').notNull().default(true),
  },
  (table) => ({
    exhibitionIdx: index('idx_galrc_zhtag_exhibition').on(table.exhibition),
  }),
)

// galrc_comments — 评论
export const comments = pgTable(
  'galrc_comments',
  {
    id: varchar('id', { length: 255 }).notNull().primaryKey(),
    targetType: varchar('targetType', { length: 255 }).notNull(),
    targetId: varchar('targetId', { length: 255 }).notNull(),
    userId: varchar('userId', { length: 255 }).notNull(),
    content: text('content').notNull(),
    type: varchar('type', { length: 255 }).notNull(),
    parentId: varchar('parentId', { length: 255 }).notNull(),
    rootId: varchar('rootId', { length: 255 }),
    depth: integer('depth').notNull(),
    replyToUserId: varchar('replyToUserId', { length: 255 }),
    status: varchar('status', { length: 255 }).notNull(),
    feedbackStatus: varchar('feedbackStatus', { length: 255 }),
    isPinned: boolean('isPinned').notNull(),
    isWhispers: boolean('isWhispers').notNull(),
    lastReplyAt: timestamp('lastReplyAt'),
    meta: jsonb('meta'),
    createdAt: timestamp('createdAt').notNull(),
    updatedAt: timestamp('updatedAt').notNull(),
    deletedAt: timestamp('deletedAt'),
  },
  (table) => ({
    targetIdx: index('idx_galrc_comments_target').on(
      table.targetType,
      table.targetId,
    ),
    userIdIdx: index('idx_galrc_comments_user_id').on(table.userId),
    parentIdIdx: index('idx_galrc_comments_parent_id').on(table.parentId),
    rootIdIdx: index('idx_galrc_comments_root_id').on(table.rootId),
    statusIdx: index('idx_galrc_comments_status').on(table.status),
    createdAtIdx: index('idx_galrc_comments_created_at').on(table.createdAt),
    statusPinnedCreatedIdx: index(
      'idx_galrc_comments_status_pinned_created',
    ).on(table.status, table.isPinned, table.createdAt),
    // 顶层评论列表的过滤组合是 (targetType, targetId, status) + 排除回复，
    // 再按 isPinned DESC, createdAt DESC 排序。idx_galrc_comments_status_pinned_created
    // 缺 target 前缀用不上，故补一条带 target 前缀的组合索引。
    targetStatusPinnedCreatedIdx: index(
      'idx_galrc_comments_target_status_pinned_created',
    ).on(
      table.targetType,
      table.targetId,
      table.status,
      table.isPinned.desc(),
      table.createdAt.desc(),
    ),
    // 回复列表按 rootId 批量取、depth > 0 过滤、createdAt 排序。
    // 原来只到 (rootId, depth)，结尾的 createdAt 排序仍需额外 Sort 步骤，
    // 故升级为三列（同时顶替原两列索引，不新增索引数量）。
    rootIdDepthCreatedIdx: index('idx_galrc_comments_rootid_depth_created').on(
      table.rootId,
      table.depth,
      table.createdAt,
    ),
  }),
)

export const alistbRelations = relations(alistb, ({ one }) => ({
  vn: one(vn, {
    fields: [alistb.vid],
    references: [vn.id],
  }),
  otherData: one(others, {
    fields: [alistb.other],
    references: [others.id],
  }),
}))

export const othersRelations = relations(others, ({ many }) => ({
  alistbEntries: many(alistb),
  media: many(otherMedia, { relationName: 'otherMedia' }),
}))

export const otherMediaRelations = relations(otherMedia, ({ one }) => ({
  other: one(others, {
    fields: [otherMedia.otherId],
    references: [others.id],
    relationName: 'otherMedia',
  }),
  media: one(media, {
    fields: [otherMedia.mediaHash],
    references: [media.hash],
    relationName: 'otherMediaMedia',
  }),
}))

// galrc_topic_likes / galrc_topic_favorites — 帖子(文章 type='topic')点赞/收藏
export const topicLikes = pgTable(
  'galrc_topic_likes',
  {
    id: serial('id').primaryKey(),
    topicId: integer('topicId').notNull(),
    userId: varchar('userId', { length: 255 }).notNull(),
    createdAt: timestamp('createdAt', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    topicIdIdx: index('idx_galrc_topic_likes_topic_id').on(table.topicId),
    // "我点赞过的帖子"按 userId 过滤 + createdAt DESC 排序；
    // 单列 (userId) 无法支撑排序，升级为组合索引（顶替原单列索引）。
    userIdCreatedIdx: index('idx_galrc_topic_likes_user_created').on(
      table.userId,
      table.createdAt,
    ),
    uniqueLike: uniqueIndex('idx_galrc_topic_likes_unique').on(
      table.topicId,
      table.userId,
    ),
  }),
)

export const topicFavorites = pgTable(
  'galrc_topic_favorites',
  {
    id: serial('id').primaryKey(),
    topicId: integer('topicId').notNull(),
    userId: varchar('userId', { length: 255 }).notNull(),
    createdAt: timestamp('createdAt', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    topicIdIdx: index('idx_galrc_topic_favorites_topic_id').on(table.topicId),
    userIdCreatedIdx: index('idx_galrc_topic_favorites_user_created').on(
      table.userId,
      table.createdAt,
    ),
    uniqueFav: uniqueIndex('idx_galrc_topic_favorites_unique').on(
      table.topicId,
      table.userId,
    ),
  }),
)

// galrc_game_favorite_folders — 用户游戏收藏夹
export const gameFavoriteFolders = pgTable(
  'galrc_game_favorite_folders',
  {
    id: serial('id').primaryKey(),
    userId: varchar('userId', { length: 255 }).notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    isDefault: boolean('isDefault').notNull().default(false),
    createdAt: timestamp('createdAt', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    userIdIdx: index('idx_galrc_game_favorite_folders_user_id').on(
      table.userId,
    ),
    uniqueUserName: uniqueIndex('idx_galrc_game_favorite_folders_user_name').on(
      table.userId,
      table.name,
    ),
  }),
)

// galrc_game_favorites — 游戏条目收藏（gameId 为规范展示身份，如 v17 / kg28；支持同一游戏加入多个收藏夹）
export const gameFavorites = pgTable(
  'galrc_game_favorites',
  {
    id: serial('id').primaryKey(),
    gameId: varchar('gameId', { length: 128 }).notNull(),
    userId: varchar('userId', { length: 255 }).notNull(),
    folderId: integer('folderId')
      .notNull()
      .references(() => gameFavoriteFolders.id, { onDelete: 'cascade' }),
    createdAt: timestamp('createdAt', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    gameIdIdx: index('idx_galrc_game_favorites_game_id').on(table.gameId),
    userIdCreatedIdx: index('idx_galrc_game_favorites_user_created').on(
      table.userId,
      table.createdAt,
    ),
    folderCreatedIdx: index('idx_galrc_game_favorites_folder_created').on(
      table.folderId,
      table.createdAt,
    ),
    uniqueFav: uniqueIndex('idx_galrc_game_favorites_unique').on(
      table.gameId,
      table.userId,
      table.folderId,
    ),
  }),
)

export const mediaRelations = relations(media, ({ many }) => ({
  otherMediaEntries: many(otherMedia),
}))
