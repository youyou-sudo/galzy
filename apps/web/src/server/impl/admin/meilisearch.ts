import "@teyik0/furin/server-only";
import { api } from "@libs";
import { elysiaErrorF } from "@web/lib";
import { defineBff, defineBffNoInput } from "@web/lib/bff/define";
import { cookiePass } from "@web/lib/cookie-pass";
import * as z from "zod/mini";

const INDEX_NAME_MAP = {
	game: process.env.MEILISEARCH_INDEXNAME || "galzy_games",
	tag: process.env.MEILISEARCH_TAG_INDEXNAME || "galrc_Tag",
	producer: process.env.MEILISEARCH_PRODUCER_INDEXNAME || "galrc_Producer",
} as const;

export const getMeiliSearchProgress = defineBff(
	z.object({
		type: z.enum(["game", "tag", "producer"]),
	}),
	async ({ data: { type } }) => {
		const { data, error } = await api.task.meiliSearchProgress.get({
			query: { type },
			...cookiePass(),
		});
		elysiaErrorF(error);
		return data;
	},
);

/**
 * 获取 Meilisearch 实例统计信息
 */

export const getMeiliStats = defineBffNoInput(async () => {
	const { data, error } = await api.search.getStats.get(cookiePass());
	elysiaErrorF(error);
	return data;
});

/**
 * 获取 Embedders 配置
 */
export const getEmbedders = defineBffNoInput(async () => {
	const { data, error } = await api.search.meilisearchEmbeddersGet.get(
		cookiePass(),
	);
	elysiaErrorF(error);
	return data;
});

/**
 * 更新 Embedders 配置
 */
export const updateEmbedders = defineBff(
	z.object({
		url: z.string().check(z.minLength(1, "URL 不能为空")),
		// 可选：不传表示保留 Meilisearch 里已保存的旧密钥
		embeddingApiKey: z.optional(z.string()),
		model: z.string().check(z.minLength(1, "Model 不能为空")),
		documentTemplateMaxBytes: z.number().check(z.minimum(1)),
		// 空模板放行：API 侧省略 documentTemplate 回落 Meilisearch 默认模板
		documentTemplate: z.string(),
	}),
	async ({ data: body }) => {
		const { data, error } = await api.search.meilisearchEmbeddersUpdate.post(
			body,
			cookiePass(),
		);
		elysiaErrorF(error);
		return data;
	},
);

/**
 * 获取属性列表
 */
export const getPropertyList = defineBff(
	z.object({
		indexType: z._default(
			z.optional(z.enum(["game", "tag", "producer"])),
			"game",
		),
	}),
	async ({ data }) => {
		const indexName = INDEX_NAME_MAP[data?.indexType ?? "game"];
		const { data: result, error } =
			await api.search.meilisearchPropertylist.get({
				query: { indexName },
				fetch: cookiePass().fetch,
			});
		elysiaErrorF(error);
		return result;
	},
);

/**
 * 获取搜索属性
 */
export const getSearchableAttributes = defineBff(
	z.object({
		indexType: z._default(
			z.optional(z.enum(["game", "tag", "producer"])),
			"game",
		),
	}),
	async ({ data }) => {
		const indexName = INDEX_NAME_MAP[data?.indexType ?? "game"];
		const { data: result, error } =
			await api.search.meilisearchSearchableAttributesGet.get({
				query: { indexName },
				fetch: cookiePass().fetch,
			});
		elysiaErrorF(error);
		return result;
	},
);

/**
 * 更新搜索属性
 */
export const updateSearchableAttributes = defineBff(
	z.object({
		fields: z.array(z.string()),
		indexType: z._default(
			z.optional(z.enum(["game", "tag", "producer"])),
			"game",
		),
	}),
	async ({ data: { fields, indexType } }) => {
		const indexName = INDEX_NAME_MAP[indexType];
		const { data, error } =
			await api.search.meilisearchSearchableAttributesUpdate.post(
				{ fields, indexName },
				cookiePass(),
			);
		elysiaErrorF(error);
		return data;
	},
);

/**
 * Chat / Meilisearch 大模型配置：GET 永不回显明文 apiKey（只回 hasApiKey），
 * PUT 里不传 apiKey 表示保留，空串表示清空，非空表示覆盖。
 */
const CHAT_AI_SETTINGS_INPUT = z.object({
	enabled: z.optional(z.boolean()),
	apiBase: z.optional(z.string().check(z.maxLength(500))),
	apiKey: z.optional(z.string().check(z.maxLength(500))),
	chatModel: z.optional(z.string().check(z.maxLength(128))),
	systemPrompt: z.optional(z.string().check(z.maxLength(16_000))),
	siteKnowledge: z.optional(z.string().check(z.maxLength(32_000))),
});

export const getChatAiSettings = defineBffNoInput(async () => {
	const { data, error } = await api.chat.admin.settings.get(cookiePass());
	elysiaErrorF(error);
	return data;
});

export const updateChatAiSettings = defineBff(
	CHAT_AI_SETTINGS_INPUT,
	async ({ data }) => {
		const { data: res, error } = await api.chat.admin.settings.put(
			data,
			cookiePass(),
		);
		elysiaErrorF(error);
		return res;
	},
);

/**
 * 触发游戏索引重建
 */
export const triggerGameIndexRebuild = defineBffNoInput(async () => {
	const { data, error } = await api.task.meiliSearchAddIndex.get(cookiePass());
	elysiaErrorF(error);
	return data;
});

/**
 * 触发标签索引重建
 */
export const triggerTagIndexRebuild = defineBffNoInput(async () => {
	const { data, error } = await api.task.meiliSearchAddTag.get(cookiePass());
	elysiaErrorF(error);
	return data;
});

/**
 * 触发厂商索引重建
 */
export const triggerProducerIndexRebuild = defineBffNoInput(async () => {
	const { data, error } = await api.task.meiliSearchAddProducer.get(
		cookiePass(),
	);
	elysiaErrorF(error);
	return data;
});
