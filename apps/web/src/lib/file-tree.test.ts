import { describe, expect, it } from "vitest";
import { splitFileName } from "./file-tree";

/**
 * 渲染层是「头部 truncate + 尾部 shrink-0」，也就是中间截断、末尾顶满边；
 * 这里只约束拆分结果：尾部必须是被完整保留在右边的那一段。
 */
describe("splitFileName", () => {
	it("普通文件：尾部就是扩展名", () => {
		expect(splitFileName("game.rar")).toEqual({
			head: "game",
			tail: ".rar",
		});
		expect(splitFileName("【PC电脑】【生肉】王樣恋愛.7z")).toEqual({
			head: "【PC电脑】【生肉】王樣恋愛",
			tail: ".7z",
		});
	});

	it("7-Zip 数字分卷：尾部连扩展名一起保留，不会只剩 .001", () => {
		expect(splitFileName("xxx.7z.001")).toEqual({
			head: "xxx",
			tail: ".7z.001",
		});
		// 图片分卷同理
		expect(splitFileName("全CG包.png.002")).toEqual({
			head: "全CG包",
			tail: ".png.002",
		});
	});

	it("超出扩展名长度上限的尾段不算扩展名：整名都留在头部", () => {
		const name = "some.name.with.a.reallylongextensionname";
		expect(splitFileName(name)).toEqual({ head: name, tail: "" });
	});

	it("没有点号 / 点号在开头时整名都在头部", () => {
		expect(splitFileName("readme")).toEqual({ head: "readme", tail: "" });
		expect(splitFileName(".gitignore")).toEqual({
			head: ".gitignore",
			tail: "",
		});
	});

	it("拼接回来等于原名（拆分不丢字符）", () => {
		for (const name of [
			"a.7z",
			"【汉化补丁】某作品 v1.2.3.7z",
			"某部作品.2024.rar",
			"no-ext",
			"a.b.c.d.001",
		]) {
			const { head, tail } = splitFileName(name);
			expect(head + tail).toBe(name);
		}
	});
});
