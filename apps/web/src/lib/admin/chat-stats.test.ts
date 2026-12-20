import { describe, expect, it } from "vitest";
import {
	addDays,
	CHAT_STATS_DEFAULTS,
	CHAT_STATS_PAGE_SIZE,
	chatStatsSeriesFilters,
	chatStatsUsersFilters,
	diffDaysInclusive,
	formatTokenCount,
	isValidDateString,
	nextChatStatsSortPatch,
	normalizeChatStatsSearch,
	parseChatStatsSearch,
	resolveChatStatsRange,
	todayInShanghai,
} from "./chat-stats";

describe("chat-stats 日期与范围", () => {
	it("isValidDateString 拒绝非法格式与不存在的日期", () => {
		expect(isValidDateString("2026-12-20")).toBe(true);
		expect(isValidDateString("2026-2-1")).toBe(false);
		expect(isValidDateString("2026-02-30")).toBe(false);
		expect(isValidDateString("2026-13-01")).toBe(false);
		expect(isValidDateString("")).toBe(false);
	});

	it("addDays 只做 UTC 日期运算（不跨时区漂移）", () => {
		expect(addDays("2026-12-20", -6)).toBe("2026-12-14");
		expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
		expect(addDays("2024-02-28", 1)).toBe("2024-02-29");
		expect(addDays("2025-02-28", 1)).toBe("2025-03-01");
	});

	it("默认最近 7 天 / 最近 30 天按 Asia/Shanghai 今天回推", () => {
		const today = todayInShanghai();
		expect(today).toMatch(/^\d{4}-\d{2}-\d{2}$/);

		const week = resolveChatStatsRange({ range: "7d", from: "", to: "" });
		expect(week.to).toBe(today);
		expect(diffDaysInclusive(week.from, week.to)).toBe(7);

		const month = resolveChatStatsRange({ range: "30d", from: "", to: "" });
		expect(month.to).toBe(today);
		expect(diffDaysInclusive(month.from, month.to)).toBe(30);
	});

	it("自定义范围起止合法时原样使用，缺失时回落预设", () => {
		expect(
			resolveChatStatsRange({
				range: "custom",
				from: "2026-12-01",
				to: "2026-12-05",
			}),
		).toEqual({ from: "2026-12-01", to: "2026-12-05" });
		expect(diffDaysInclusive("2026-12-01", "2026-12-05")).toBe(5);

		const fallback = resolveChatStatsRange({
			range: "custom",
			from: "",
			to: "",
		});
		expect(fallback.to).toBe(todayInShanghai());
		expect(diffDaysInclusive(fallback.from, fallback.to)).toBe(7);
	});
});

describe("chat-stats 查询状态", () => {
	it("默认值：totalTokens 降序、第 1 页、不按模型拆分", () => {
		expect(CHAT_STATS_DEFAULTS).toMatchObject({
			range: "7d",
			split: "none",
			sort: "totalTokens",
			order: "desc",
			page: 1,
		});
	});

	it("表头排序变化：写入 sort/order 且页码重置为 1", () => {
		expect(nextChatStatsSortPatch({ id: "promptTokens", desc: true })).toEqual({
			sort: "promptTokens",
			order: "desc",
			page: 1,
		});
		expect(nextChatStatsSortPatch({ id: "requests", desc: false })).toEqual({
			sort: "requests",
			order: "asc",
			page: 1,
		});
		// 取消排序回到默认 totalTokens 降序
		expect(nextChatStatsSortPatch(null)).toEqual({
			sort: "totalTokens",
			order: "desc",
			page: 1,
		});
		// 非法列 id 回落默认列
		expect(nextChatStatsSortPatch({ id: "name", desc: false })).toEqual({
			sort: "totalTokens",
			order: "asc",
			page: 1,
		});
	});

	it("users 过滤器：页码 → offset，搜索词 trim，每页 20", () => {
		const filters = chatStatsUsersFilters({
			...CHAT_STATS_DEFAULTS,
			range: "custom",
			from: "2026-12-20",
			to: "2026-12-22",
			sort: "lastUsedAt",
			order: "asc",
			search: "  某用户  ",
			page: 3,
		});
		expect(filters).toMatchObject({
			from: "2026-12-20",
			to: "2026-12-22",
			sort: "lastUsedAt",
			order: "asc",
			search: "某用户",
			limit: CHAT_STATS_PAGE_SIZE,
			offset: 40,
		});
	});

	it("series 过滤器带 from/to/splitBy", () => {
		const filters = chatStatsSeriesFilters({
			...CHAT_STATS_DEFAULTS,
			range: "custom",
			from: "2026-12-20",
			to: "2026-12-21",
			split: "model",
		});
		expect(filters).toEqual({
			from: "2026-12-20",
			to: "2026-12-21",
			splitBy: "model",
		});
	});

	it("从地址栏解析深链并归一化非法值", () => {
		const parsed = parseChatStatsSearch(
			new URLSearchParams(
				"range=custom&from=2026-12-01&to=2026-12-10&split=model&sort=requests&order=asc&search=abc&page=2",
			),
		);
		expect(parsed).toEqual({
			range: "custom",
			from: "2026-12-01",
			to: "2026-12-10",
			split: "model",
			sort: "requests",
			order: "asc",
			search: "abc",
			page: 2,
		});

		const dirty = normalizeChatStatsSearch({
			range: "year",
			split: "day",
			sort: "name",
			order: "sideways",
			page: "-3",
		});
		expect(dirty).toMatchObject({
			range: "7d",
			split: "none",
			sort: "totalTokens",
			order: "desc",
			page: 1,
		});
	});

	it("formatTokenCount 用中文千分位", () => {
		expect(formatTokenCount(225200)).toBe("225,200");
		expect(formatTokenCount(0)).toBe("0");
	});
});
