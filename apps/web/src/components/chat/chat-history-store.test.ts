import { describe, expect, it } from "vitest";
import {
	emptyGuestState,
	nextSeq,
	parseGuestState,
	readGuestState,
	relativeTime,
	sortConversations,
	sortMessages,
	titleFromQuestion,
	toWhiteListHistory,
	writeGuestState,
	type StorageLike,
} from "./chat-history-store";

describe("parseGuestState 读取校验", () => {
	it("非法 JSON 或版本不符当作空列表", () => {
		expect(parseGuestState(null).conversations).toEqual([]);
		expect(parseGuestState("{bad").conversations).toEqual([]);
		expect(parseGuestState(JSON.stringify({ version: 2 })).conversations).toEqual([]);
	});

	it("丢弃单个损坏会话/消息，保留其余；过滤非法 source", () => {
		const raw = JSON.stringify({
			version: 1,
			activeId: "c1",
			conversations: [
				{
					id: "c1",
					title: "时间循环",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-02T00:00:00.000Z",
					messages: [
						{ id: "m1", seq: 1, role: "user", content: "问", createdAt: "2026-01-01T00:00:00.000Z" },
						{ id: "m2", seq: 2, role: "system", content: "drop", createdAt: "2026-01-01T00:00:00.000Z" },
						{
							id: "m3",
							seq: 3,
							role: "assistant",
							content: "答",
							createdAt: "2026-01-01T00:00:00.000Z",
							finishReason: "stop",
							sources: [
								{ id: "v1", url: "/v1", titles_obj: [], coverUrl: "https://img.test/a.png" },
								{ id: "v2", url: "javascript:alert(1)" },
								{ id: "v3", url: "/v3", coverUrl: "javascript:alert(1)" },
							],
						},
					],
				},
				{ id: "", title: "无 id", messages: [] },
				{ id: "c2", title: "坏消息", messages: "not-array" },
			],
		});
		const state = parseGuestState(raw);
		expect(state.conversations.map((c) => c.id)).toEqual(["c1", "c2"]);
		expect(state.conversations[0].messages.map((m) => m.id)).toEqual(["m1", "m3"]);
		const sources = state.conversations[0].messages[1].sources!;
		expect(sources.map((s) => s.id)).toEqual(["v1", "v3"]);
		expect(sources[0].coverUrl).toBe("https://img.test/a.png");
		expect(sources[1].coverUrl).toBeNull();
		expect(state.activeId).toBe("c1");
	});

	it("activeId 指向不存在的会话时置空", () => {
		const state = parseGuestState(
			JSON.stringify({ version: 1, activeId: "missing", conversations: [] }),
		);
		expect(state.activeId).toBeNull();
	});
});

describe("本地存储读写与降级", () => {
	function memory(): StorageLike {
		const map = new Map<string, string>();
		return {
			getItem: (k) => map.get(k) ?? null,
			setItem: (k, v) => void map.set(k, v),
			removeItem: (k) => void map.delete(k),
		};
	}

	it("写后可读回；会话按 updatedAt 倒序", () => {
		const storage = memory();
		const state = {
			version: 1 as const,
			activeId: "c2",
			conversations: [
				{ id: "c1", title: "旧", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", messages: [] },
				{ id: "c2", title: "新", createdAt: "2026-01-02T00:00:00.000Z", updatedAt: "2026-01-03T00:00:00.000Z", messages: [] },
			],
		};
		expect(writeGuestState(state, storage)).toBe(true);
		const { state: loaded } = readGuestState(storage);
		expect(loaded.activeId).toBe("c2");
		expect(loaded.conversations).toHaveLength(2);
		expect(sortConversations(loaded.conversations).map((c) => c.id)).toEqual(["c2", "c1"]);
	});

	it("配额满时先丢弃空会话重试一次；仍失败降级为内存实现并返回 false", () => {
		const state = {
			version: 1 as const,
			activeId: "c2",
			conversations: [
				{ id: "c1", title: "空", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", messages: [] },
				{
					id: "c2",
					title: "有消息",
					createdAt: "2026-01-02T00:00:00.000Z",
					updatedAt: "2026-01-02T00:00:00.000Z",
					messages: [{ id: "m1", seq: 1, role: "user" as const, content: "q", createdAt: "2026-01-02T00:00:00.000Z" }],
				},
			],
		};
		let saved = "";
		const flaky: StorageLike = {
			getItem: () => saved || null,
			setItem: (_k, v) => {
				if (v.includes('"空"')) throw new DOMException("quota", "QuotaExceededError");
				saved = v;
			},
			removeItem: () => {},
		};
		expect(writeGuestState(state, flaky)).toBe(true);
		expect(JSON.parse(saved).conversations.map((c: { id: string }) => c.id)).toEqual(["c2"]);

		const broken: StorageLike = {
			getItem: () => null,
			setItem: () => {
				throw new DOMException("denied", "SecurityError");
			},
			removeItem: () => {},
		};
		expect(writeGuestState(state, broken)).toBe(false);
	});

	it("readGuestState 在读抛错时返回空列表与 degraded", () => {
		const broken: StorageLike = {
			getItem: () => {
				throw new Error("SecurityError");
			},
			setItem: () => {},
			removeItem: () => {},
		};
		const res = readGuestState(broken);
		expect(res.degraded).toBe(true);
		expect(res.state).toEqual(emptyGuestState());
	});
});

describe("消息映射与工具函数", () => {
	it("toWhiteListHistory 取最近 12 条并映射 tool 字段", () => {
		const messages = Array.from({ length: 15 }, (_, i) => ({
			id: `m${i}`,
			seq: i + 1,
			role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
			content: `c${i}`,
			createdAt: "2026-01-01T00:00:00.000Z",
		}));
		messages.push({
			id: "tool1",
			seq: 16,
			role: "tool" as unknown as "user",
			content: "r",
			createdAt: "2026-01-01T00:00:00.000Z",
			toolCallId: "call_1",
		} as never);
		const history = toWhiteListHistory(messages as never, 12);
		expect(history).toHaveLength(12);
		expect(history[history.length - 1]).toMatchObject({
			role: "tool",
			content: "r",
			tool_call_id: "call_1",
		});
		expect(history[0]).toEqual({ role: "user", content: "c4" });
	});

	it("标题取前 30 字形并加省略号；相对时间；seq 递增", () => {
		const long = "一".repeat(35);
		expect(titleFromQuestion("短问题")).toBe("短问题");
		expect(titleFromQuestion(long)).toBe(`${"一".repeat(29)}…`);
		expect(Array.from(titleFromQuestion(long))).toHaveLength(30);
		const now = Date.parse("2026-01-02T00:00:00.000Z");
		expect(relativeTime("2026-01-02T00:00:00.000Z", now)).toBe("刚刚");
		expect(relativeTime("2026-01-01T23:55:00.000Z", now)).toBe("5 分钟前");
		expect(relativeTime("2026-01-01T21:00:00.000Z", now)).toBe("3 小时前");
		expect(nextSeq([{ id: "a", seq: 3, role: "user", content: "", createdAt: "" }])).toBe(4);
		expect(
			sortMessages([
				{ id: "b", seq: 2, role: "user", content: "", createdAt: "" },
				{ id: "a", seq: 1, role: "user", content: "", createdAt: "" },
			]).map((m) => m.id),
		).toEqual(["a", "b"]);
	});
});
