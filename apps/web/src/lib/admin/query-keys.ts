import type { QueryKey } from "@tanstack/react-query";
import { AD_SLOT_QUERY_ROOT, adSlotQueryKey } from "@web/lib/adverts";

/**
 * 后台查询键单一来源。
 *
 * 结构统一为 ['admin', <资源>, <"list" | "detail" | ...>, ...]:
 * - 前缀（['admin', 'comments']）用于整域失效；
 * - 精确键用于列表筛选 / 详情。
 *
 * 路由预取（ensureQueryData）与组件内的 useQuery 必须共用同一份构造函数，
 * 否则预取写进缓存的键与读取键不一致，首屏会出现一次空列表回退。
 */

/** 单个筛选值：数组用于多选筛选（status/queue/type），整体参与 queryKey。 */
export type ListFilterValue =
	string | number | boolean | null | undefined | readonly (string | number)[];

export type ListFilters = Record<string, ListFilterValue>;

const root = ["admin"] as const;

export const adminKeys = {
	root,

	/* ── 内容管理 ─────────────────────────────────────────────── */
	dashboard: () => [...root, "dashboard"] as const,

	commentsRoot: () => [...root, "comments"] as const,
	comments: (filters: ListFilters) =>
		[...root, "comments", "list", filters] as const,

	topicsRoot: () => [...root, "topics"] as const,
	topics: (filters: ListFilters) =>
		[...root, "topics", "list", filters] as const,

	collectionsRoot: () => [...root, "collections"] as const,
	collections: (filters: ListFilters) =>
		[...root, "collections", "list", filters] as const,

	friendLinksRoot: () => [...root, "friend-links"] as const,
	friendLinks: () => [...root, "friend-links", "list"] as const,

	/** 广告位（配置）：后台列表，前台按 key 读公开接口。 */
	adSlotsRoot: () => [...root, "ad-slots"] as const,
	adSlots: () => [...root, "ad-slots", "list"] as const,
	/** 广告素材（含停用/排期），可按广告位筛选；slotId 为 null 表示全部。 */
	advertsRoot: () => [...root, "adverts"] as const,
	adverts: (slotId: number | null = null) =>
		[...root, "adverts", "list", slotId ?? "all"] as const,

	/* ── 内容审核（大模型） ───────────────────────────────────── */
	moderationRoot: () => [...root, "moderation"] as const,
	/** 配置（单例） */
	moderationSettings: () => [...root, "moderation", "settings"] as const,
	/** 审核队列：status / targetType / 搜索 / 分页整体参与键 */
	moderationQueue: (filters: ListFilters) =>
		[...root, "moderation", "queue", filters] as const,

	/* ── 用户 ─────────────────────────────────────────────────── */
	usersRoot: () => [...root, "users"] as const,
	users: (filters: ListFilters) => [...root, "users", "list", filters] as const,

	/* ── Chat 用量统计 ────────────────────────────────────────── */
	chatStatsRoot: () => [...root, "chat-stats"] as const,
	chatStatsSeries: (filters: ListFilters) =>
		[...root, "chat-stats", "series", filters] as const,
	chatStatsUsers: (filters: ListFilters) =>
		[...root, "chat-stats", "users", filters] as const,

	/* ── 任务队列 ─────────────────────────────────────────────── */
	tasksRoot: () => [...root, "tasks"] as const,
	/** 任务列表键前缀：乐观更新/失效都按它批量命中所有分页与筛选组合。 */
	taskList: () => [...root, "tasks", "list"] as const,
	tasks: (filters: ListFilters) => [...root, "tasks", "list", filters] as const,
	taskStats: () => [...root, "tasks", "stats"] as const,
	taskQueues: () => [...root, "tasks", "queues"] as const,
	/** 队列/任务类型/状态的中文元数据（后端 /tasks/meta 为单一来源）。 */
	taskMeta: () => [...root, "tasks", "meta"] as const,
	taskLogs: (jobId: string) => [...root, "tasks", "logs", jobId] as const,
	taskDetail: (jobId: string) => [...root, "tasks", "detail", jobId] as const,
	/** 某队列的死信列表（与旧页面内联 key 保持同一形状）。 */
	taskDeadLetters: (queue: string) =>
		[...root, "tasks", "dead-letter", queue] as const,

	/* ── 外部同步 ─────────────────────────────────────────────── */
	/** kungal（主数据源：作品 / 角色 / 攻略）。 */
	kungalSyncRoot: () => [...root, "kungal-sync"] as const,
	kungalSyncProgress: () => [...root, "kungal-sync", "progress"] as const,
	vndbSyncRoot: () => [...root, "vndb-sync"] as const,
	vndbSyncProgress: () => [...root, "vndb-sync", "progress"] as const,
	vndbSyncCloudreve: () => [...root, "vndb-sync", "cloudreve"] as const,

	/* ── Meilisearch ─────────────────────────────────────────── */
	meiliRoot: () => [...root, "meili"] as const,
	meiliStats: () => [...root, "meili", "stats"] as const,
	meiliIndexes: (type: string) => [...root, "meili", "indexes", type] as const,
	meiliProperties: (type: string) =>
		[...root, "meili", "properties", type] as const,
	meiliSearchable: (type: string) =>
		[...root, "meili", "searchable", type] as const,
	meiliEmbedders: () => [...root, "meili", "embedders"] as const,
	/** Chat / Meilisearch 大模型配置（单例） */
	meiliChatSettings: () => [...root, "meili", "chat-settings"] as const,
} as const;

/** 站点公开侧、需要被后台变更连带刷新的缓存键（不放在 admin 命名空间下）。 */
export const publicKeys = {
	friendLinks: ["friend-links"] as const,
	/** 公开广告位数据：与根布局预取 / 前台组件共用 lib/adverts 的 key 构造，避免两处漂移。 */
	adSlotRoot: AD_SLOT_QUERY_ROOT,
	adSlot: (key: string) => adSlotQueryKey(key),
	collections: () => ["collections"] as const,
} as const;

/** 列表接口统一字段：多数返回 { items, total }，评论返回 { comments, total }。 */
export const listFields = {
	items: "items",
	comments: "comments",
} as const;

/** 常用失效集合，避免每个页面重复拼。 */
export const invalidations = {
	comments: [adminKeys.commentsRoot()] as QueryKey[],
	topics: [adminKeys.topicsRoot(), adminKeys.dashboard()] as QueryKey[],
	collections: [
		adminKeys.collectionsRoot(),
		publicKeys.collections(),
		adminKeys.dashboard(),
	] as QueryKey[],
	users: [adminKeys.usersRoot(), adminKeys.dashboard()] as QueryKey[],
	/** 审核处置会删/恢复评论与帖子，也可能封禁用户 */
	moderation: [
		adminKeys.moderationRoot(),
		adminKeys.commentsRoot(),
		adminKeys.topicsRoot(),
		adminKeys.usersRoot(),
	] as QueryKey[],
	friendLinks: [
		adminKeys.friendLinksRoot(),
		publicKeys.friendLinks,
	] as QueryKey[],
	adverts: [
		adminKeys.adSlotsRoot(),
		adminKeys.advertsRoot(),
		publicKeys.adSlotRoot,
	] as QueryKey[],
	tasks: [
		adminKeys.tasksRoot(),
		adminKeys.taskStats(),
		adminKeys.taskQueues(),
		adminKeys.dashboard(),
	] as QueryKey[],
	meili: [adminKeys.meiliRoot()] as QueryKey[],
	kungalSync: [adminKeys.kungalSyncRoot()] as QueryKey[],
	vndbSync: [adminKeys.vndbSyncRoot()] as QueryKey[],
};
