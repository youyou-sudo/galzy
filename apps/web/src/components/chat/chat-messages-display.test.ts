import { describe, expect, it } from "vitest";
import type { StoredMessage } from "./chat-history-store";
import { messagesToDisplay } from "./chat-surface";

const now = "2026-12-25T04:00:00.000Z";

describe("messagesToDisplay", () => {
	it("跳过多轮工具调用中带 toolCalls 的中间 assistant 消息，只渲染最终一条回答", () => {
		const messages: StoredMessage[] = [
			{
				id: "u1",
				seq: 1,
				role: "user",
				content: "来几部触手游戏，注意不要 ntr 和 巨乳",
				createdAt: now,
			},
			{
				id: "a1",
				seq: 2,
				role: "assistant",
				content: "喵~小优这就去站内翻一翻！",
				toolCalls: [{ id: "call_1", type: "function" }],
				createdAt: now,
			},
			{
				id: "t1",
				seq: 3,
				role: "tool",
				content: "[]",
				toolCallId: "call_1",
				createdAt: now,
			},
			{
				id: "a2",
				seq: 4,
				role: "assistant",
				content: "再核实几部候选的标签喵：",
				toolCalls: [{ id: "call_2", type: "function" }],
				createdAt: now,
			},
			{
				id: "t2",
				seq: 5,
				role: "tool",
				content: "[]",
				toolCallId: "call_2",
				createdAt: now,
			},
			{
				id: "a3",
				seq: 6,
				role: "assistant",
				content: "筛选完成喵~ 下面这几部符合要求。",
				steps: [
					{ id: "call_1", label: "并行检索游戏" },
					{ id: "call_2", label: "查询作品详情" },
				],
				createdAt: now,
			},
		];

		const display = messagesToDisplay(messages);

		expect(display).toHaveLength(2);
		expect(display[0]).toMatchObject({ role: "user", id: "u1" });
		expect(display[1]).toMatchObject({
			role: "assistant",
			id: "a3",
			text: "筛选完成喵~ 下面这几部符合要求。",
			statusLines: [
				{ id: "call_1", label: "并行检索游戏" },
				{ id: "call_2", label: "查询作品详情" },
			],
		});
	});
});
