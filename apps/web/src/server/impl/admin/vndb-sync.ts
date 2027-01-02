import "@teyik0/furin/server-only";
import { api } from "@libs";
import { elysiaErrorF } from "@web/lib";
import { defineBff, defineBffNoInput } from "@web/lib/bff/define";
import { cookiePass } from "@web/lib/cookie-pass";
import * as z from "zod/mini";

export const getSyncProgress = defineBffNoInput(async () => {
	const { data, error } = await api["vndb-sync"].progress.get(cookiePass());
	elysiaErrorF(error);
	return data;
});

export const triggerFullSync = defineBffNoInput(async () => {
	const { data, error } = await api["vndb-sync"].full.post({}, cookiePass());
	elysiaErrorF(error);
	return data;
});

export const triggerDeltaSync = defineBffNoInput(async () => {
	const { data, error } = await api["vndb-sync"].delta.post({}, cookiePass());
	elysiaErrorF(error);
	return data;
});

export const triggerProducersSync = defineBffNoInput(async () => {
	const { data, error } = await api["vndb-sync"].producers.post(
		{},
		cookiePass(),
	);
	elysiaErrorF(error);
	return data;
});

/** 同步 VNDB 官方 tag dump 的层级关系（parent/child 边 + meta + vn_count）。 */
export const triggerTagHierarchySync = defineBffNoInput(async () => {
	const { data, error } = await api["vndb-sync"]["tag-hierarchy"].post(
		{},
		cookiePass(),
	);
	elysiaErrorF(error);
	return data;
});

export const getCloudreveSyncStatus = defineBffNoInput(async () => {
	const { data, error } = await api["vndb-sync"].cloudreve.get(cookiePass());
	elysiaErrorF(error);
	return data;
});

export const triggerCloudreveSync = defineBffNoInput(async () => {
	const { data, error } = await api["vndb-sync"].cloudreve.sync.post(
		{},
		cookiePass(),
	);
	elysiaErrorF(error);
	return data;
});

/** 手动抓取：按 ID（逗号分隔）+ 分类（vndb / kungal）精确抓 Cloudreve 目录，只写不删。 */
export const manualCloudreveSync = defineBff(
	z.object({
		category: z.enum(["vndb", "kungal"]),
		ids: z.string().check(z.minLength(1)),
	}),
	async ({ data }) => {
		const { data: result, error } = await api[
			"vndb-sync"
		].cloudreve.manual.post(data, cookiePass());
		elysiaErrorF(error);
		return result;
	},
);

export const checkCloudreveFiles = defineBffNoInput(async () => {
	const { data, error } = await api["vndb-sync"].cloudreve.check.post(
		{},
		cookiePass(),
	);
	elysiaErrorF(error);
	return data;
});
