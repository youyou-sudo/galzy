import { describe, expect, it } from "vitest";
import { markdownToPlainText } from "./markdown-plain-text";

describe("markdownToPlainText", () => {
	it("将行内链接转为纯文本（保留显示文字、去掉 URL）", () => {
		expect(
			markdownToPlainText("已上传 [冬日狂想曲](https://www.galzy.moe/v44101)"),
		).toBe("已上传 冬日狂想曲");
		expect(
			markdownToPlainText(
				'查看 [Wiki](https://en.wikipedia.org/wiki/Foo_(bar) "标题")',
			),
		).toBe("查看 Wiki");
	});

	it("支持引用链接与图片占位", () => {
		expect(markdownToPlainText("参考 [文档][doc]\n\n[doc]: https://x.com")).toBe(
			"参考 文档",
		);
		expect(markdownToPlainText("截图：![封面](https://a.com/1.png)")).toBe(
			"截图：[图片]",
		);
	});

	it("剥离粗体、斜体、删除线与行内代码标记", () => {
		expect(
			markdownToPlainText("**加粗** *斜体* ~~删除~~ `code` ___全强调___"),
		).toBe("加粗 斜体 删除 code 全强调");
	});

	it("去掉围栏代码块围栏与块级前缀", () => {
		expect(markdownToPlainText("# 标题\n> 引用\n- 列表项\n```ts\nconst a = 1\n```")).toBe(
			"标题 引用 列表项 const a = 1",
		);
	});

	it("保留正常的波浪号、连字符与 snake_case 下划线", () => {
		expect(markdownToPlainText("期待接下来的更新喵~ 版本 v1-0_test")).toBe(
			"期待接下来的更新喵~ 版本 v1-0_test",
		);
	});

	it("处理空字符串与转义字符", () => {
		expect(markdownToPlainText("")).toBe("");
		expect(markdownToPlainText("星号 \\* 和方括号 \\[a\\]")).toBe(
			"星号 * 和方括号 [a]",
		);
	});
});
