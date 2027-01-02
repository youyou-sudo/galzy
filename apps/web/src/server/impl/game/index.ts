import "@teyik0/furin/server-only";
import { api } from "@libs";
import { elysiaErrorF } from "@web/lib";
import { defineBff, defineBffNoInput } from "@web/lib/bff/define";
import { cookiePass } from "@web/lib/cookie-pass";
import type { StripUnknown } from "@web/lib/serializable";
import { getServerSession } from "@web/server/auth/server-session";
import * as z from "zod/mini";

/**
 * 游戏列表可用的排序依据 / 方向，与 API 的 sortBy / order 字面量对齐。
 * 列表页的筛选条与首页搜索框都从这里取型，避免各写一份字符串联合。
 * "hot" 为综合排序（本周热度分），API 侧特殊处理、不走 Meili 静态字段。
 * 此字面量须与 apps/web/src/server/game/index.ts 的 GAME_SORT_KEYS 保持一致。
 */
export const GAME_SORT_KEYS = [
	"released",
	"downloads",
	"views",
	"hot",
] as const;

export type GameSortKey = (typeof GAME_SORT_KEYS)[number];

export const GAME_ORDER_KEYS = ["desc", "asc"] as const;

export type GameOrderKey = (typeof GAME_ORDER_KEYS)[number];

export const getGameDetail = defineBff(
	z.object({ id: z.string() }),
	async ({ data }) => {
		const { data: getgame, error } = await api.games.get({
			query: {
				id: data.id,
			},
		});
		elysiaErrorF(error);
		if (!getgame) return null;
		const { vn, otherData, ...rest } = getgame;
		// payload 瘦身：vn.releasesVn（完整 release join 数组）与 otherData.media
		// （媒体 join 数组）体积达 MB 级且 UI 完全未消费（下载 tab 走独立 filelist 查询），
		// 剔除以免 SSR dehydrate HTML 与客户端 RPC 全量传输。rest 解构剔除，保持类型安全。
		const { releasesVn: _releasesVn, ...vnSlim } =
			vn ?? ({} as NonNullable<typeof vn>);
		const { media: _media, ...otherDataSlim } =
			otherData ?? ({} as NonNullable<typeof otherData>);
		return {
			...rest,
			vn: vn ? vnSlim : null,
			otherData: otherData ? otherDataSlim : null,
		} as StripUnknown<NonNullable<typeof getgame>> | null;
	},
);

export const getGameTags = defineBff(
	z.object({ id: z.string() }),
	async ({ data }) => {
		const { data: tags, error } = await api.tags.gametags.post({ id: data.id });
		elysiaErrorF(error);
		return tags;
	},
);

export const getGameRelations = defineBff(
	z.object({ id: z.string() }),
	async ({ data }) => {
		const { data: relations, error } = await api.games.relations.get({
			query: { id: data.id },
		});
		elysiaErrorF(error);
		return relations;
	},
);

/** 游戏截图（Kungal 优先，VNDB 回退） */
export const getGameScreenshots = defineBff(
	z.object({ id: z.string().check(z.minLength(1)) }),
	async ({ data }) => {
		const { data: screenshots, error } = await api.games.screenshots.get({
			query: { id: data.id },
		});
		elysiaErrorF(error);
		return screenshots;
	},
);

/**
 * 条目页「详情」页签：该作品的角色名册。
 *
 * 名册行只带姓名/拉丁名/图片/身份/剧透等级（上游 works/{id}/characters 的字段集），
 * 性别/生日/三围/简介/属性要等 /characters/info 的 view=full，所以列表页不再额外水合。
 */
export const getGameCharacters = defineBff(
	z.object({ id: z.string().check(z.minLength(1)) }),
	async ({ data }) => {
		const { data: characters, error } = await api.characters.game.get({
			query: { gameId: data.id },
		});
		elysiaErrorF(error);
		return characters;
	},
);

/** 角色详情（view=full + 出演作品）：打开角色弹窗时按需拉取，不进首屏关键路径 */
export const getCharacterInfo = defineBff(
	z.object({ characterId: z.string().check(z.minLength(1)) }),
	async ({ data }) => {
		const { data: info, error } = await api.characters.info.get({
			query: { id: data.characterId },
		});
		elysiaErrorF(error);
		return info;
	},
);

/**
 * 条目页「攻略」页签：该作品收录的 kungal 攻略列表（通常只有 1 条）。
 *
 * 列表只带摘要（结局/存档/角色计数、来源署名）：chart 只在详情接口返回，
 * 免得列表页把整张流程图也拉下来。
 */
export const getGameWalkthroughs = defineBff(
	z.object({ id: z.string().check(z.minLength(1)) }),
	async ({ data }) => {
		const { data: walkthroughs, error } = await api.walkthroughs.game.get({
			query: { gameId: data.id },
		});
		elysiaErrorF(error);
		return walkthroughs;
	},
);

/** 攻略详情（含整张选项流程图）：攻略详情页 loader 直取，不走客户端二次请求 */
export const getWalkthroughInfo = defineBff(
	z.object({ walkthroughId: z.string().check(z.minLength(1)) }),
	async ({ data }) => {
		const { data: info, error } = await api.walkthroughs.info.get({
			query: { id: data.walkthroughId },
		});
		elysiaErrorF(error);
		return info;
	},
);

export const getFileList = defineBff(
	z.object({ id: z.string() }),
	async ({ data }) => {
		// 不再吞错返回空列表：上游故障会被 UI 区分成「加载失败可重试」，
		// 而不是伪装成「此游戏没有文件」
		const { data: filelist, error } = await api.games.openlistfiles.get({
			query: { id: data.id },
		});
		elysiaErrorF(error);

		// 管理员的「刷新文件列表」入口由服务端判定：
		// 前端不必为「按钮是否显示」再拉一次 session，也不用把 better-auth
		// 带进下载 tab 的客户端 chunk；刷新接口本身还有 isAdmin 二次校验。
		// 会话走请求级合并的服务端读取：同一请求内首屏/预取会多次走到这里，只发一次。
		const session = await getServerSession();
		const canManage =
			(session?.user as { role?: string } | undefined)?.role === "admin";

		return { game: filelist, canManage };
	},
);

/**
 * 管理员刷新文件列表（仅管理员可用，API 侧还有 isAdmin 二次校验）。
 *
 * 会清掉该作品在 Redis 的 OpenListFiles 缓存并重建文件树，返回新树；
 * 前端拿到后直接写入 filelist 查询缓存，避免再发一次 GET。
 */
export const refreshFileList = defineBff(
	z.object({ id: z.string().check(z.minLength(1)) }),
	async ({ data }) => {
		const { data: filelist, error } =
			await api.games.openlistfiles.refresh.post({ id: data.id }, cookiePass());
		elysiaErrorF(error);
		// canManage 恒为 true：接口本身 isAdmin 校验通过才会走到这里。
		// 保留该字段是为了让返回值与 getFileList 同形，前端可以直接 setQueryData
		// 而不会把「刷新按钮」本身写没。
		return { game: filelist, canManage: true };
	},
);

export const translateData = defineBff(
	z.object({
		id: z.string(),
	}),
	async ({ data }) => {
		const { data: translate, error } = await api.games.gameTimeNumberGet.get({
			query: { id: data.id, time: "week" },
		});
		elysiaErrorF(error);
		return translate;
	},
);

export const dwAcConst = defineBff(
	z.object({ path: z.string(), game_id: z.string() }),
	async ({ data }) => {
		const { data: res, error } = await api.download.path.get({
			query: { path: data.path, game_id: data.game_id },
		});
		elysiaErrorF(error);
		return res;
	},
);

export const getGameList = defineBff(
	z._default(
		z.partial(
			z.object({
				pageSize: z.optional(z.number()),
				pageIndex: z.optional(z.number()),
				sortBy: z.optional(z.string()),
				order: z.optional(z.string()),
				q: z.optional(z.string()),
				olang: z.optional(z.string()),
				tags: z.optional(z.union([z.string(), z.array(z.string())])),
				startDate: z.optional(z.string()),
				endDate: z.optional(z.string()),
				showR18: z.optional(z.boolean()),
			}),
		),
		{},
	),
	async ({ data }) => {
		// Map legacy sortBy values to Meilisearch sortable attributes
		// hot（综合排序）原样透传给 API：API 侧按本周热度分内存排序，不走 Meili 静态字段
		const sortByMap: Record<string, string> = {
			released: "released_first",
			downloads: "dl_count",
			views: "vw_count",
			rating: "rating",
			votecount: "votecount",
			id: "id",
			hot: "hot",
		};
		const meiliSortBy = data.sortBy
			? (sortByMap[data.sortBy] ?? data.sortBy)
			: undefined;

		const { data: result, error } = await api.search.games.get({
			query: {
				q: data.q || "",
				page: (data.pageIndex || 0) + 1,
				hitsPerPage: data.pageSize || 24,
				sortBy: meiliSortBy as
					| "released_first"
					| "rating"
					| "votecount"
					| "dl_count"
					| "vw_count"
					| "id"
					| "hot"
					| undefined,
				order: data.order as "asc" | "desc" | undefined,
				olang: data.olang,
				tags: data.tags,
				startDate: data.startDate,
				endDate: data.endDate,
				r18: data.showR18,
			},
		});
		elysiaErrorF(error);
		return {
			gamelist: {
				items: result?.hits ?? [],
				currentPage: (result?.page || 1) - 1,
				totalPages: result?.totalPages || 0,
				totalCount: result?.totalHits || 0,
			},
		};
	},
);

export const getTotalCount = defineBffNoInput(async () => {
	const { data: totalRes, error } = await api.games.count.get();
	elysiaErrorF(error);
	return totalRes;
});
export const getCritical = defineBff(
	z.object({ showR18: z.optional(z.boolean()) }),
	async ({ data }) => {
		const [gameResult, tagResult] = await Promise.allSettled([
			api.views.hot.game.get({ query: { r18: data.showR18 } }),
			api.views.hot.tag.get(),
		]);

		const game =
			gameResult.status === "fulfilled" && !gameResult.value.error
				? (gameResult.value.data ?? null)
				: null;

		const tag =
			tagResult.status === "fulfilled" && !tagResult.value.error
				? (tagResult.value.data ?? null)
				: null;

		return { game, tag };
	},
);

export const getGameFavoriteStatus = defineBff(
	z.object({ id: z.string().check(z.minLength(1)) }),
	async ({ data }) => {
		const { data: res, error } = await api.games["favorite-status"].get({
			query: { id: data.id },
			...cookiePass(),
		});
		elysiaErrorF(error);
		return res;
	},
);

export const toggleGameFavorite = defineBff(
	z.object({
		id: z.string().check(z.minLength(1)),
		folderIds: z.optional(z.array(z.number())),
	}),
	async ({ data }) => {
		const { data: res, error } = await api.games.favorite.post(
			{ id: data.id, folderIds: data.folderIds },
			cookiePass(),
		);
		elysiaErrorF(error);
		return res;
	},
);

export const getGameFavoriteFolders = defineBffNoInput(async () => {
	const { data: res, error } = await api.games["favorite-folders"].get({
		...cookiePass(),
	});
	elysiaErrorF(error);
	return res;
});

export const createGameFavoriteFolder = defineBff(
	z.object({ name: z.string().check(z.minLength(1), z.maxLength(60)) }),
	async ({ data }) => {
		const { data: res, error } = await api.games["favorite-folders"].post(
			{ name: data.name },
			cookiePass(),
		);
		elysiaErrorF(error);
		return res;
	},
);

export const renameGameFavoriteFolder = defineBff(
	z.object({
		folderId: z.number(),
		name: z.string().check(z.minLength(1), z.maxLength(60)),
	}),
	async ({ data }) => {
		const { data: res, error } = await api.games["favorite-folders"]({
			folderId: data.folderId,
		}).patch({ name: data.name }, cookiePass());
		elysiaErrorF(error);
		return res;
	},
);

export const deleteGameFavoriteFolder = defineBff(
	z.object({
		folderId: z.number(),
	}),
	async ({ data }) => {
		const { data: res, error } = await api.games["favorite-folders"]({
			folderId: data.folderId,
		}).delete(undefined, cookiePass());
		elysiaErrorF(error);
		return res;
	},
);

export const removeGameFromFavoriteFolder = defineBff(
	z.object({
		gameId: z.string().check(z.minLength(1)),
		folderId: z.number(),
	}),
	async ({ data }) => {
		const { data: res, error } = await api.games.favorite.remove.post(
			{ gameId: data.gameId, folderId: data.folderId },
			cookiePass(),
		);
		elysiaErrorF(error);
		return res;
	},
);

export const getUserGameFavorites = defineBff(
	z.object({
		page: z.optional(z.number()),
		limit: z.optional(z.number()),
		folderId: z.optional(z.number()),
	}),
	async ({ data }) => {
		const { data: res, error } = await api.games.favorites.get({
			query: {
				page: data.page,
				limit: data.limit,
				folderId: data.folderId,
			},
			...cookiePass(),
		});
		elysiaErrorF(error);
		return res;
	},
);
