import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { LatestComment } from "./latest-comments-section";

/**
 * 首页「最新评论」的行渲染。
 *
 * 这一档要守住三件事（都是上一轮踩过的坑）：
 * 1. `/comments/latest` 是根评论与回复混排的，**回复行要说清「回复谁」**，
 *    否则时间流里一条没有上下文的回复等于读不懂；
 * 2. 根评论不能跟着显示「回复 @某人」（判断条件写反了就会全站都带）；
 * 3. 整行是一条链接，且带 `#comment-<id>` 锚点——点进去要能落到**那一条**
 *    （回复有自己的 id，不需要额外映射）。
 */

// 组件依赖 BFF surface（`server-only` + Eden Treaty），测试里换成空实现：
// 这里只测行渲染，数据获取不在覆盖范围内。
vi.mock("@web/server/comments", () => ({
	getLatestComments: async () => null,
}));

// 真实 Link 需要 furin 的路由上下文；这里把 to/params/hash 还原成真实 href，
// 断言才能覆盖到锚点，而不只是基础路径。
vi.mock("@web/lib/nav", async () => {
	const { createElement } = await import("react");
	const href = (to: string, params?: Record<string, string>, hash?: string) => {
		const path = params
			? Object.entries(params).reduce(
					(acc, [key, value]) => acc.replace(":" + key, value),
					to,
				)
			: to;
		if (hash === undefined) return path;
		return path + "#" + String(hash).replace(/^#/, "");
	};
	return {
		Link: ({
			to,
			params,
			hash,
			children,
			...rest
		}: {
			to: string;
			params?: Record<string, string>;
			hash?: string;
			children?: never;
			[key: string]: unknown;
		}) =>
			createElement("a", { href: href(to, params, hash), ...rest }, children),
	};
});

const { LatestCommentRow } = await import("./latest-comments-section");

/** 一级评论：depth 0，没有「回复谁」。 */
const ROOT: LatestComment = {
	id: "c-root",
	targetType: "game",
	targetId: "v17",
	// 表结构把 parentId 声明成 notNull，实际根评论在库里是 null；
	// 首页行渲染不用这个字段，这里给个占位值。
	parentId: "c-root",
	rootId: "c-root",
	depth: 0,
	content: "一级评论",
	type: "comment",
	createdAt: new Date("2026-01-01T00:00:00.000Z"),
	user: { id: "u1", name: "小缘", image: "" },
	reUser: null,
};

/** 回复：depth 1，`reUser` 指向被回复的人。 */
const REPLY: LatestComment = {
	...ROOT,
	id: "c-reply",
	depth: 1,
	content: "回复内容",
	reUser: { id: "u2", name: "紫缘", image: "" },
};

const render = (comment: LatestComment) =>
	renderToString(<LatestCommentRow comment={comment} />);

describe("LatestCommentRow", () => {
	it("回复行在昵称旁标出「回复 @某人」", () => {
		const markup = render(REPLY);

		expect(markup).toContain("回复 @");
		expect(markup).toContain("紫缘");
	});

	it("根评论不显示「回复 @某人」", () => {
		expect(render(ROOT)).not.toContain("回复 @");
	});

	it("整行是指向目标页 + 该条评论锚点的链接", () => {
		// 根评论与回复各用各自的 id 做锚点，点进去直接落到那一条
		expect(render(ROOT)).toContain('href="/v17/comment#comment-c-root"');
		expect(render(REPLY)).toContain('href="/v17/comment#comment-c-reply"');

		// 帖子类目标走帖子页
		const topicMarkup = renderToString(
			<LatestCommentRow
				comment={{ ...ROOT, targetType: "topic", targetId: "42" }}
			/>,
		);
		expect(topicMarkup).toContain('href="/topics/42#comment-c-root"');
	});

	it("回复 / 评论在无障碍文案上可区分", () => {
		expect(render(REPLY)).toContain("在游戏评论页查看这条回复");
		expect(render(ROOT)).toContain("在游戏评论页查看这条评论");
	});

	it("Markdown 链接只显示渲染后的文本，不保留源码 URL 或嵌套超链接", () => {
		const markup = render({
			...ROOT,
			content: "已上传 [冬日狂想曲](https://www.galzy.moe/v44101)",
		});
		expect(markup).toContain("已上传 冬日狂想曲");
		expect(markup).not.toContain("https://www.galzy.moe/v44101");
		expect(markup).not.toContain("[冬日狂想曲]");
		expect(markup.match(/<a /g)).toHaveLength(1);
	});
});
