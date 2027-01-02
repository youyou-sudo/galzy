import {
  bigint,
  boolean,
  index,
  integer,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
} from 'drizzle-orm/pg-core'

// vn — 视觉小说
export const vn = pgTable(
  'vn',
  {
    id: text('id').primaryKey(),
    image: text('image'),
    cImage: text('c_image'),
    imageUrl: text('image_url'),
    olang: text('olang'),
    cVotecount: integer('c_votecount'),
    cRating: real('c_rating'),
    cAverage: real('c_average'),
    length: smallint('length'),
    devstatus: smallint('devstatus'),
    alias: text('alias'),
    description: text('description'),
    syncedAt: timestamp('synced_at', { withTimezone: true }),
  },
  (table) => ({
    olangIdx: index('idx_vn_olang').on(table.olang),
    devstatusIdx: index('idx_vn_devstatus').on(table.devstatus),
  }),
)

// vn_titles
export const vnTitles = pgTable(
  'vn_titles',
  {
    id: text('id'),
    lang: text('lang'),
    official: boolean('official'),
    title: text('title'),
    latin: text('latin'),
    main: boolean('main'),
    syncedAt: timestamp('synced_at', { withTimezone: true }),
  },
  (table) => ({
    idIdx: index('idx_vn_titles_id').on(table.id),
    langIdx: index('idx_vn_titles_lang').on(table.lang),
    mainIdx: index('idx_vn_titles_main').on(table.main),
  }),
)

// vn_relations — 视觉小说关系（前作/续作/衍生/同设定等，VNDB relations 字段）
// id = 本 VN；vid = 关联 VN；relation = seq|preq|side|orig|char|alt|set|fan|par|ser…
// 导出名 vnRelationsTable：`vnRelations` 已被 drizzle relations 定义占用
export const vnRelationsTable = pgTable(
  'vn_relations',
  {
    id: text('id'),
    vid: text('vid'),
    relation: text('relation'),
    relationOfficial: boolean('relation_official'),
    title: text('title'), // 关联 VN 标题缓存（未同步该 VN 时仍可展示）
    syncedAt: timestamp('synced_at', { withTimezone: true }),
  },
  (table) => ({
    idIdx: index('idx_vn_relations_id').on(table.id),
    vidIdx: index('idx_vn_relations_vid').on(table.vid),
    idVidIdx: index('idx_vn_relations_id_vid').on(table.id, table.vid),
  }),
)

// images
export const images = pgTable('images', {
  id: text('id').primaryKey(),
  url: text('url'),
  width: integer('width'),
  height: integer('height'),
  cVotecount: integer('c_votecount'),
  cSexualAvg: real('c_sexual_avg'),
  cSexualStddev: real('c_sexual_stddev'),
  cViolenceAvg: real('c_violence_avg'),
  cViolenceStddev: real('c_violence_stddev'),
  cWeight: real('c_weight'),
  syncedAt: timestamp('synced_at', { withTimezone: true }),
})

// vn_screenshots — 视觉小说游戏截图（VNDB screenshots 字段）
export const vnScreenshots = pgTable(
  'vn_screenshots',
  {
    vid: text('vid').notNull(),
    id: text('id').notNull(),
    url: text('url').notNull(),
    width: integer('width'),
    height: integer('height'),
    thumbnail: text('thumbnail'),
    thumbnailWidth: integer('thumbnail_width'),
    thumbnailHeight: integer('thumbnail_height'),
    sexual: real('sexual'),
    violence: real('violence'),
    votecount: integer('votecount'),
    sortOrder: integer('sort_order'),
    syncedAt: timestamp('synced_at', { withTimezone: true }),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.vid, table.id] }),
    vidIdx: index('idx_vn_screenshots_vid').on(table.vid, table.sortOrder),
  }),
)

// tags
export const tags = pgTable(
  'tags',
  {
    id: text('id').primaryKey(),
    cat: text('cat'),
    defaultspoil: smallint('defaultspoil'),
    searchable: boolean('searchable'),
    applicable: boolean('applicable'),
    // meta=true 的 5 个根标签（Theme/Character/Setting/Plot/Style）及其子类节点，
    // 仅用于组织层级，本身不可直接标注到作品（applicable=false）。
    meta: boolean('meta'),
    // VNDB 官方全站作品数，与站内 alistb 收录数口径不同，用于展示"全站热度"。
    vnCount: integer('vn_count'),
    name: text('name'),
    alias: text('alias'),
    description: text('description'),
    syncedAt: timestamp('synced_at', { withTimezone: true }),
  },
  (table) => ({
    catIdx: index('idx_tags_cat').on(table.cat),
    metaIdx: index('idx_tags_meta').on(table.meta),
  }),
)

// tags_relations — 标签层级边（parent = 祖先, child = 后代）
//
// VNDB 的标签层级是 DAG 而非树：490 个标签有 2 个父标签、37 个有 3 个、3 个有 4 个
// （例如 g10 "Terrorized by Monsters" 同时挂在 g2 "Fantasy" 与 g996 之下）。
// 因此不能用单列 parent_id 表达，必须用边表；复合主键天然去重。
// 数据来自官方 tag dump 的 `parents` 字段（整数 id），同步时转成 gN 形式。
export const tagsRelations = pgTable(
  'tags_relations',
  {
    parent: text('parent').notNull(),
    child: text('child').notNull(),
    syncedAt: timestamp('synced_at', { withTimezone: true }),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.parent, table.child] }),
    parentIdx: index('idx_tags_relations_parent').on(table.parent),
    childIdx: index('idx_tags_relations_child').on(table.child),
  }),
)

// tags_vn
export const tagsVn = pgTable(
  'tags_vn',
  {
    tag: text('tag'),
    vid: text('vid'),
    uid: text('uid'),
    vote: integer('vote'),
    spoiler: integer('spoiler'),
    ignore: boolean('ignore'),
    lie: boolean('lie'),
    notes: text('notes'),
    syncedAt: timestamp('synced_at', { withTimezone: true }),
  },
  (table) => ({
    tagIdx: index('idx_tags_vn_tag').on(table.tag),
    vidIdx: index('idx_tags_vn_vid').on(table.vid),
    uidIdx: index('idx_tags_vn_uid').on(table.uid),
    tagVidIdx: index('idx_tags_vn_tag_vid').on(table.tag, table.vid),
  }),
)

// releases
export const releases = pgTable(
  'releases',
  {
    id: text('id').primaryKey(),
    gtin: bigint('gtin', { mode: 'number' }),
    olang: text('olang'),
    released: text('released'),
    voiced: integer('voiced'),
    resoX: integer('reso_x'),
    resoY: integer('reso_y'),
    minage: smallint('minage'),
    aniStory: smallint('ani_story'),
    aniEro: smallint('ani_ero'),
    aniStorySp: smallint('ani_story_sp'),
    aniStoryCg: smallint('ani_story_cg'),
    aniCutscene: smallint('ani_cutscene'),
    aniEroSp: smallint('ani_ero_sp'),
    aniEroCg: smallint('ani_ero_cg'),
    aniBg: boolean('ani_bg'),
    aniFace: boolean('ani_face'),
    hasEro: boolean('has_ero'),
    patch: boolean('patch'),
    freeware: boolean('freeware'),
    uncensored: boolean('uncensored'),
    official: boolean('official'),
    catalog: text('catalog'),
    engine: text('engine'),
    notes: text('notes'),
    title: text('title'),
    syncedAt: timestamp('synced_at', { withTimezone: true }),
  },
  (table) => ({
    olangIdx: index('idx_releases_olang').on(table.olang),
  }),
)

// releases_vn
export const releasesVn = pgTable(
  'releases_vn',
  {
    id: text('id'),
    vid: text('vid'),
    rtype: text('rtype'),
    syncedAt: timestamp('synced_at', { withTimezone: true }),
  },
  (table) => ({
    idIdx: index('idx_releases_vn_id').on(table.id),
    vidIdx: index('idx_releases_vn_vid').on(table.vid),
  }),
)

// releases_titles
export const releasesTitles = pgTable(
  'releases_titles',
  {
    id: text('id'),
    lang: text('lang'),
    mtl: boolean('mtl'),
    title: text('title'),
    latin: text('latin'),
    main: boolean('main'),
  },
  (table) => ({
    idIdx: index('idx_releases_titles_id').on(table.id),
    langIdx: index('idx_releases_titles_lang').on(table.lang),
  }),
)

// releases_producers
export const releasesProducers = pgTable(
  'releases_producers',
  {
    id: text('id'),
    pid: text('pid'),
    developer: boolean('developer'),
    publisher: boolean('publisher'),
    syncedAt: timestamp('synced_at', { withTimezone: true }),
  },
  (table) => ({
    idIdx: index('idx_releases_producers_id').on(table.id),
    pidIdx: index('idx_releases_producers_pid').on(table.pid),
  }),
)

// producers
export const producers = pgTable(
  'producers',
  {
    id: text('id').primaryKey(),
    type: text('type'),
    lang: text('lang'),
    name: text('name'),
    latin: text('latin'),
    original: text('original'),
    alias: text('alias'),
    description: text('description'),
    syncedAt: timestamp('synced_at', { withTimezone: true }),
  },
  (table) => ({
    typeIdx: index('idx_producers_type').on(table.type),
    langIdx: index('idx_producers_lang').on(table.lang),
  }),
)

// producers_relations
export const producersRelations = pgTable(
  'producers_relations',
  {
    id: text('id'),
    pid: text('pid'),
    relation: text('relation'),
    syncedAt: timestamp('synced_at', { withTimezone: true }),
  },
  (table) => ({
    idIdx: index('idx_producers_relations_id').on(table.id),
    pidIdx: index('idx_producers_relations_pid').on(table.pid),
  }),
)

import { relations } from 'drizzle-orm'

export const vnRelations = relations(vn, ({ many, one }) => ({
  titles: many(vnTitles, { relationName: 'vnTitles' }),
  image: one(images, {
    fields: [vn.cImage],
    references: [images.id],
    relationName: 'vnImage',
  }),
  releasesVn: many(releasesVn),
}))

// tags — 层级是 DAG，需双向声明（祖先边 / 后代边）才能用 with 查询
export const tagsRelationsGraph = relations(tags, ({ many }) => ({
  // 我作为 child 的边 → 我的祖先
  ancestors: many(tagsRelations, { relationName: 'tagsRelationChild' }),
  // 我作为 parent 的边 → 我的直接子标签
  descendants: many(tagsRelations, { relationName: 'tagsRelationParent' }),
}))

export const tagsRelationsEdges = relations(tagsRelations, ({ one }) => ({
  parentTag: one(tags, {
    fields: [tagsRelations.parent],
    references: [tags.id],
    relationName: 'tagsRelationParent',
  }),
  childTag: one(tags, {
    fields: [tagsRelations.child],
    references: [tags.id],
    relationName: 'tagsRelationChild',
  }),
}))

export const vnTitlesRelations = relations(vnTitles, ({ one }) => ({
  vn: one(vn, {
    fields: [vnTitles.id],
    references: [vn.id],
    relationName: 'vnTitles',
  }),
}))

// releases_vn — 关联到 releases（通过 id）、vn（通过 vid）、以及 releases_producers
export const releasesVnRelations = relations(releasesVn, ({ one, many }) => ({
  vn: one(vn, {
    fields: [releasesVn.vid],
    references: [vn.id],
  }),
  release: one(releases, {
    fields: [releasesVn.id],
    references: [releases.id],
  }),
  producers: many(releasesProducers),
}))

// releases — 反向关联到 releases_vn
export const releasesRelations = relations(releases, ({ many }) => ({
  vnEntries: many(releasesVn),
}))

// releases_producers — 关联到 releases_vn（通过 id）和 producers（通过 pid）
export const releasesProducersRelations = relations(
  releasesProducers,
  ({ one }) => ({
    releaseVn: one(releasesVn, {
      fields: [releasesProducers.id],
      references: [releasesVn.id],
    }),
    producer: one(producers, {
      fields: [releasesProducers.pid],
      references: [producers.id],
    }),
  }),
)

// producers — 反向关联到 releases_producers
export const producersTableRelations = relations(producers, ({ many }) => ({
  releases: many(releasesProducers),
}))
