import "@teyik0/furin/server-only";
import { defineBff } from "@web/lib/bff/define";
import { api } from "@libs";
import { elysiaErrorF } from "@web/lib";
import { cookiePass } from "@web/lib/cookie-pass";
import type { StripUnknown } from "@web/lib/serializable";
import * as z from "zod/mini";

export const getCmments = defineBff(z.object({
			targetType: z.string(),
			targetId: z.string(),
			page: z.optional(z.number()),
			limit: z.optional(z.number()),
			type: z.optional(z.string()),
			status: z.optional(z.string()),
		}), async ({ data }) => {
		const { data: res, error } = await api.comments.get({
			query: {
				targetType: data.targetType,
				targetId: data.targetId,
				page: data.page,
				limit: data.limit,
				type: data.type,
				status: data.status,
			},
			...cookiePass(),
		});
		elysiaErrorF(error);
		return res as StripUnknown<NonNullable<typeof res>> | null;
	});

export const createCmments = defineBff(z.object({
			targetType: z.string(),
			targetId: z.string(),
			content: z.string(),
			parentId: z.optional(z.string()),
			replyToUserId: z.optional(z.string()),
			type: z.optional(z.string()),
		}), async ({ data }) => {
		const { data: res, error } = await api.comments.post(
			{
				targetType: data.targetType,
				targetId: data.targetId,
				content: data.content,
				parentId: data.parentId,
				replyToUserId: data.replyToUserId,
				type: data.type,
			},
			cookiePass(),
		);
		elysiaErrorF(error);
		return res as StripUnknown<NonNullable<typeof res>> | null;
	});

/**
 * 编辑本人评论（12 小时内）。归属与时限由 API 强校验：非作者本人或超过
 * 12 小时 API 返回 403，评论不存在/已删除返回 404。
 */
export const updateComment = defineBff(z.object({
			id: z.string(),
			content: z.string().check(z.minLength(1)),
		}), async ({ data }) => {
		const { data: res, error } = await api
			.comments({ id: data.id })
			.put({ content: data.content }, cookiePass());
		elysiaErrorF(error);
		return res as StripUnknown<NonNullable<typeof res>> | null;
	});

/** 删除本人评论（12 小时内），归属与时限校验同样在 API 侧。 */
export const deleteComment = defineBff(z.object({ id: z.string() }), async ({ data }) => {
		const { data: res, error } = await api
			.comments({ id: data.id })
			.delete(undefined, cookiePass());
		elysiaErrorF(error);
		return res as StripUnknown<NonNullable<typeof res>> | null;
	});
