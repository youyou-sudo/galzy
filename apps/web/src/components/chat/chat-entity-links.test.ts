import { describe, expect, it } from "vitest";
import { linkifyChatEntities } from "./chat-entity-links";
import type { ChatSourceItem, ChatTagRankingWidget } from "./chat-types";

const sampleSources: ChatSourceItem[] = [
	{
		id: "v38",
		titles_obj: [{ lang: "ja", title: "Kanon" }],
		olang: "ja",
		coverUrl: null,
		rating: 8.2,
		releasedFirst: "1999-06-04",
		url: "/v38",
	},
	{
		id: "v36",
		titles_obj: [{ lang: "ja", title: "AIR" }],
		olang: "ja",
		coverUrl: null,
		rating: 8.1,
		releasedFirst: "2000-09-08",
		url: "/v36",
	},
	{
		id: "v5",
		titles_obj: [
			{ lang: "ja", title: "Little Busters!" },
			{ lang: "zh-Hans", title: "小小克星" },
		],
		olang: "ja",
		coverUrl: null,
		rating: 8.64,
		releasedFirst: "2007-07-27",
		url: "/v5",
	},
	{
		id: "v20424",
		titles_obj: [
			{ lang: "en", title: "Summer Pockets" },
			{ lang: "zh-Hans", title: "夏日口袋" },
		],
		olang: "ja",
		coverUrl: null,
		rating: 8.46,
		releasedFirst: "2018-06-29",
		url: "/v20424",
	},
];

const sampleTagRanking: ChatTagRankingWidget = {
	kind: "tag_ranking",
	title: "热门标签",
	period: "week",
	periodLabel: "周榜",
	items: [
		{ rank: 1, id: "g96", name: "纯爱", views: 1200 },
		{ rank: 2, id: "g214", name: "催泪", views: 980 },
	],
};

describe("linkifyChatEntities", () => {
	it("将表格与正文中的作品标题和排行标签补全为站内 Markdown 链接", () => {
		const md = [
			"| 作品 | 发售日期 |",
			"| --- | --- |",
			"| Kanon | 1999-06-04 |",
			"| AIR | 2000-09-08 |",
			"| Little Busters! | 2007-07-27 |",
			"",
			"推荐 **《夏日口袋》**，主打纯爱与催泪路线。",
		].join("\n");

		const linked = linkifyChatEntities(md, {
			sources: sampleSources,
			tagRanking: sampleTagRanking,
		});

		expect(linked).toContain("| [Kanon](/v38) | 1999-06-04 |");
		expect(linked).toContain("| [AIR](/v36) | 2000-09-08 |");
		expect(linked).toContain("| [Little Busters!](/v5) | 2007-07-27 |");
		expect(linked).toContain("**《[夏日口袋](/v20424)》**");
		expect(linked).toContain("[纯爱](/tags/g96)");
		expect(linked).toContain("[催泪](/tags/g214)");
	});

	it("不重复包裹已有链接，不破坏代码块，且对纯 ASCII 短标题遵守词边界", () => {
		const md = [
			"已有链接：[Kanon](/v38) 与 [Key](/producer/p24)。",
			"词边界：PAIR 与 fair 不应被误匹配，但 AIR 应该匹配。",
			"行内代码：`AIR` 与 `Kanon` 不应替换。",
			"```",
			"Kanon / AIR",
			"```",
		].join("\n");

		const linked = linkifyChatEntities(md, { sources: sampleSources });

		expect(linked).toContain("[Kanon](/v38)");
		expect(linked).not.toContain("[[Kanon]");
		expect(linked).toContain(
			"PAIR 与 fair 不应被误匹配，但 [AIR](/v36) 应该匹配。",
		);
		expect(linked).toContain("`AIR` 与 `Kanon` 不应替换。");
		expect(linked).toContain("```\nKanon / AIR\n```");
	});
});
