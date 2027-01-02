import "@teyik0/furin/server-only";
import { api } from "@libs";
import { elysiaErrorF } from "@web/lib";
import { defineBff, defineBffNoInput } from "@web/lib/bff/define";
import { cookiePass } from "@web/lib/cookie-pass";
import * as z from "zod/mini";

export const getUserPreferences = defineBffNoInput(async () => {
	const { data: res, error } = await api.users.me.preferences.get({
		...cookiePass(),
	});
	elysiaErrorF(error);
	return res;
});

export const updateUserPreferences = defineBff(
	z.object({
		showR18: z.boolean(),
	}),
	async ({ data }) => {
		const { data: res, error } = await api.users.me.preferences.patch(
			{ showR18: data.showR18 },
			cookiePass(),
		);
		elysiaErrorF(error);
		return res;
	},
);

export const getPublicUserProfile = defineBff(
	z.object({
		userId: z.string().check(z.minLength(1)),
	}),
	async ({ data }) => {
		const { data: res, error } = await api
			.users({ userId: data.userId })
			.profile.get();
		elysiaErrorF(error);
		return res;
	},
);

export const getPublicUserLikes = defineBff(
	z.object({
		userId: z.string().check(z.minLength(1)),
		page: z.optional(z.number()),
		limit: z.optional(z.number()),
	}),
	async ({ data }) => {
		const { data: res, error } = await api
			.users({ userId: data.userId })
			.likes.get({
				query: {
					page: data.page,
					limit: data.limit,
				},
			});
		elysiaErrorF(error);
		return res;
	},
);

export const getPublicUserTopicFavorites = defineBff(
	z.object({
		userId: z.string().check(z.minLength(1)),
		page: z.optional(z.number()),
		limit: z.optional(z.number()),
	}),
	async ({ data }) => {
		const { data: res, error } = await api
			.users({ userId: data.userId })
			.favorites.topics.get({
				query: {
					page: data.page,
					limit: data.limit,
				},
			});
		elysiaErrorF(error);
		return res;
	},
);

export const getPublicUserGameFolders = defineBff(
	z.object({
		userId: z.string().check(z.minLength(1)),
	}),
	async ({ data }) => {
		const { data: res, error } = await api
			.users({ userId: data.userId })
			.favorites["game-folders"].get();
		elysiaErrorF(error);
		return res;
	},
);

export const getPublicUserGameFavorites = defineBff(
	z.object({
		userId: z.string().check(z.minLength(1)),
		page: z.optional(z.number()),
		limit: z.optional(z.number()),
		folderId: z.optional(z.number()),
	}),
	async ({ data }) => {
		const { data: res, error } = await api
			.users({ userId: data.userId })
			.favorites.games.get({
				query: {
					page: data.page,
					limit: data.limit,
					folderId: data.folderId,
				},
			});
		elysiaErrorF(error);
		return res;
	},
);
