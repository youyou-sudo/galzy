import "@teyik0/furin/server-only";
import { api } from "@libs";
import { defineBff } from "@web/lib/bff/define";
import { cookiePass } from "@web/lib/cookie-pass";
import { elysiaErrorF } from "@web/lib/elysia-error";
import * as z from "zod/mini";

/**
 * chat 会话 CRUD 的 BFF（登录用户会话存数据库，见 docs/chat-history-spec.md §5.2/§5.5）。
 * 全部走 cookiePass()，由 API 侧按 session.user.id 隔离，越权统一 404。
 */

export const chatListConversations = defineBff(
	z.object({
		limit: z.optional(z.number()),
		cursor: z.optional(z.string()),
	}),
	async ({ data }) => {
		const { data: res, error } = await api.chat.conversations.get({
			query: {
				...(data.limit !== undefined ? { limit: String(data.limit) } : {}),
				...(data.cursor ? { cursor: data.cursor } : {}),
			},
			...cookiePass(),
		});
		elysiaErrorF(error);
		return res;
	},
);

export const chatCreateConversation = defineBff(
	z.object({
		id: z.optional(z.string()),
		title: z.optional(z.string()),
	}),
	async ({ data }) => {
		const payload: { id?: string; title?: string } = {};
		if (data.id !== undefined) payload.id = data.id;
		if (data.title !== undefined) payload.title = data.title;
		const { data: res, error } = await api.chat.conversations.post(
			payload,
			cookiePass(),
		);
		elysiaErrorF(error);
		return res;
	},
);

export const chatGetConversation = defineBff(
	z.object({ id: z.string(), limit: z.optional(z.number()) }),
	async ({ data }) => {
		const { data: res, error } = await api.chat
			.conversations({ id: data.id })
			.get({
				query: data.limit !== undefined ? { limit: String(data.limit) } : {},
				...cookiePass(),
			});
		elysiaErrorF(error);
		return res;
	},
);

export const chatRenameConversation = defineBff(
	z.object({ id: z.string(), title: z.string() }),
	async ({ data }) => {
		const { data: res, error } = await api.chat
			.conversations({ id: data.id })
			.patch({ title: data.title }, cookiePass());
		elysiaErrorF(error);
		return res;
	},
);

export const chatDeleteConversation = defineBff(
	z.object({ id: z.string() }),
	async ({ data }) => {
		const { error } = await api.chat
			.conversations({ id: data.id })
			.delete(undefined, cookiePass());
		elysiaErrorF(error);
	},
);
