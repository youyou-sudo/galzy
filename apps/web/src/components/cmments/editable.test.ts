import { describe, expect, it } from "vitest";
import { COMMENT_EDIT_WINDOW_MS, isCommentEditable } from "./editable";

const NOW = Date.parse("2026-01-01T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe("isCommentEditable", () => {
	it("12 小时窗口常量为 12h", () => {
		expect(COMMENT_EDIT_WINDOW_MS).toBe(12 * 60 * 60 * 1000);
	});

	it("本人 + 窗口内可编辑", () => {
		expect(
			isCommentEditable({ userId: "u1", createdAt: ago(1000) }, "u1", NOW),
		).toBe(true);
		expect(
			isCommentEditable(
				{ userId: "u1", createdAt: ago(COMMENT_EDIT_WINDOW_MS - 1) },
				"u1",
				NOW,
			),
		).toBe(true);
	});

	it("本人 + 恰好 12 小时仍可编辑（<=）", () => {
		expect(
			isCommentEditable(
				{ userId: "u1", createdAt: ago(COMMENT_EDIT_WINDOW_MS) },
				"u1",
				NOW,
			),
		).toBe(true);
	});

	it("超过窗口不可编辑", () => {
		expect(
			isCommentEditable(
				{ userId: "u1", createdAt: ago(COMMENT_EDIT_WINDOW_MS + 1) },
				"u1",
				NOW,
			),
		).toBe(false);
	});

	it("非本人 / 未登录 / 无作者不可编辑", () => {
		expect(
			isCommentEditable({ userId: "u1", createdAt: ago(1000) }, "u2", NOW),
		).toBe(false);
		expect(
			isCommentEditable({ userId: "u1", createdAt: ago(1000) }, null, NOW),
		).toBe(false);
		expect(
			isCommentEditable({ userId: null, createdAt: ago(1000) }, null, NOW),
		).toBe(false);
	});

	it("接受 Date 形态的 createdAt", () => {
		expect(
			isCommentEditable(
				{ userId: "u1", createdAt: new Date(NOW - 1000) },
				"u1",
				NOW,
			),
		).toBe(true);
	});

	it("非法时间不可编辑", () => {
		expect(
			isCommentEditable({ userId: "u1", createdAt: "not-a-date" }, "u1", NOW),
		).toBe(false);
	});
});
