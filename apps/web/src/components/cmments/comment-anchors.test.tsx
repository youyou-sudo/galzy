// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * 锚点 id 的落地位置：两套评论渲染（游戏评论页 / 帖子详情页）里，
 * **每一条**评论（一级 + 每一层回复）的外层容器都要有 `id="comment-<评论 id>"`，
 * 操作行里都要有「链接」入口。
 *
 * 这里只渲染评论子树：markdown / 编辑框 / 编辑删除按钮都换成替身，
 * 免得把重组件和编辑器一起拉进 jsdom。
 */

// 页面 loader 下发的数据：一条一级评论 + 两条回复（API 侧回复是扁平挂在根评论下的）
const DATA = {
	comments: [
		{
			id: "c-root",
			content: "一级评论",
			type: "comment",
			createdAt: "2026-01-01T00:00:00.000Z",
			userId: "u1",
			user: { id: "u1", name: "紫缘" },
			re: [
				{
					id: "c-reply-1",
					content: "第一条回复",
					createdAt: "2026-01-01T00:01:00.000Z",
					userId: "u2",
					user: { id: "u2", name: "小缘" },
					re: [],
				},
				{
					id: "c-reply-2",
					content: "第二条回复",
					createdAt: "2026-01-01T00:02:00.000Z",
					userId: "u2",
					user: { id: "u2", name: "小缘" },
					re: [],
				},
			],
		},
	],
	total: 3,
	totalPages: 1,
};

vi.mock("@web/lib/nav", () => ({
	getRouteApi: () => ({
		useLoaderData: () => ({ commentsData: DATA, id: "v17" }),
	}),
}));

vi.mock("@web/server/comments", () => ({
	getCmments: async () => DATA,
}));

vi.mock("@web/server/auth/auth-client", () => ({
	authClient: { getSession: async () => ({ data: null, error: null }) },
}));

vi.mock("@web/stores/reply-edit-input", () => ({
	replycardActions: { openReId: vi.fn() },
}));

vi.mock("./reply-edit-input", async () => {
	const { createElement } = await import("react");
	return {
		ReplyEidtInput: () => createElement("div", { "data-reply-input": "" }),
	};
});

vi.mock("./comment-markdown", async () => {
	const { createElement } = await import("react");
	return {
		CommentMarkdown: ({ content }: { content: string }) =>
			createElement("p", null, content),
	};
});

vi.mock("./comment-actions", () => ({ CommentActions: () => null }));

const { CommentItem } = await import("./index");

function renderComments() {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(
		<QueryClientProvider client={client}>
			<CommentItem targetType="game" />
		</QueryClientProvider>,
	);
}

/** 页面上所有评论锚点的 id（顺序即 DOM 顺序） */
function anchorIds(): string[] {
	return [...document.querySelectorAll<HTMLElement>('[id^="comment-"]')].map(
		(element) => element.id,
	);
}

afterEach(() => {
	cleanup();
	document.body.innerHTML = "";
});

describe("游戏评论页的评论锚点", () => {
	it("一级评论与每一条回复都有 id=comment-<id>，且不重复", () => {
		renderComments();

		expect(anchorIds()).toEqual([
			"comment-c-root",
			"comment-c-reply-1",
			"comment-c-reply-2",
		]);
		// id 唯一：查询命中的就是那一条，不会定位到别的评论
		expect(document.querySelectorAll("#comment-c-reply-2")).toHaveLength(1);
	});

	it("每条评论（含回复）操作行里都有「链接」入口", () => {
		renderComments();

		const permalinks = document.querySelectorAll(
			'button[aria-label="复制这条评论的链接"]',
		);
		// 1 条一级评论 + 2 条回复
		expect(permalinks).toHaveLength(3);
	});

	it("锚点元素里就是那条评论的正文", () => {
		renderComments();

		expect(document.getElementById("comment-c-root")?.textContent).toContain(
			"一级评论",
		);
		expect(document.getElementById("comment-c-reply-2")?.textContent).toContain(
			"第二条回复",
		);
	});
});
