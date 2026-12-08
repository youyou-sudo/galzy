import { describe, expect, it } from "vitest";
import { middleTruncateName } from "./file-tree";

const ELLIPSIS = "\u2026";

/**
 * 半角宽度：ASCII / 半角算 1，CJK 与全角字符算 2。
 * 这里独立实现一份（不复用实现里的私有函数），确保断言不是自证。
 */
const FULL_WIDTH_RANGES: [number, number][] = [
	[0x1100, 0x115f],
	[0x2e80, 0x303e],
	[0x3041, 0x33ff],
	[0x3400, 0x4dbf],
	[0x4e00, 0x9fff],
	[0xa000, 0xa4cf],
	[0xac00, 0xd7a3],
	[0xf900, 0xfaff],
	[0xfe10, 0xfe6f],
	[0xff00, 0xff60],
	[0xffe0, 0xffe6],
	[0x1f300, 0x1f64f],
	[0x1f900, 0x1faff],
	[0x20000, 0x3fffd],
];

/**
 * 省略号 U+2026 不落在上面的全角区间里，但按约定记 2 个单位：
 * CJK 字体里省略号按全角渲染，实现也按 2 个单位做预算，
 * 这里显式声明同一个约定（仍不 import 实现的私有函数）。
 */
const ELLIPSIS_WIDTH = 2;

const width = (text: string) => {
	let total = 0;
	for (const char of text) {
		const cp = char.codePointAt(0) ?? 0;
		if (cp === 0x2026) {
			total += ELLIPSIS_WIDTH;
			continue;
		}
		const full = FULL_WIDTH_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi);
		total += full ? 2 : 1;
	}
	return total;
};

const charLen = (text: string) => Array.from(text).length;

describe("middleTruncateName", () => {
	it("短名原样返回，一个字都不改", () => {
		const short = "game.rar";
		expect(middleTruncateName(short)).toBe(short);

		// 正好用满 48 个单位宽度的 ASCII 名不动
		const exact = "a".repeat(48);
		expect(width(exact)).toBe(48);
		expect(middleTruncateName(exact)).toBe(exact);

		// 24 个汉字同样是 48 个单位：按码点算会误判为超长，按宽度算刚好用满
		const cjkExact = "汉".repeat(24);
		expect(width(cjkExact)).toBe(48);
		expect(middleTruncateName(cjkExact)).toBe(cjkExact);
	});

	it("超长名中间截断：保留头部与扩展名，省略号只出现一次", () => {
		const long =
			"【PC电脑端生肉】某部非常非常长的作品名字带特典和补丁v1.2.3.rar";
		const out = middleTruncateName(long, 32);

		expect(width(out)).toBeLessThanOrEqual(32);
		expect(out).not.toBe(long);
		// 单个 U+2026，且只出现一次
		expect(out.split(ELLIPSIS)).toHaveLength(2);
		expect(out).not.toContain("...");

		const [head, tail] = out.split(ELLIPSIS);
		// 头尾都非空，且头部来自原名开头
		expect(head.length).toBeGreaterThan(0);
		expect(tail.length).toBeGreaterThan(0);
		expect(long.startsWith(head)).toBe(true);
		// 尾部优先保留扩展名
		expect(out.endsWith(".rar")).toBe(true);
	});

	it("尾部不止扩展名：还带上扩展名前的尾段（版本号 / 分卷序号）", () => {
		// 扩展名本身够短时，tail 就是扩展名；再长的截断也不吃掉它
		const out = middleTruncateName(
			"【汉化补丁】某某作品的中文补丁与全CG存档合集v1.2.3.7z",
			24,
		);
		expect(out.endsWith(".7z")).toBe(true);
		expect(width(out)).toBeLessThanOrEqual(24);
	});

	it("7-Zip 数字分卷名保留整段后缀：xxx.7z.001 → …7z.001", () => {
		const name =
			"某部作品名字很长很长很长很长很长很长很长很长很长很长xxx.7z.001";
		const out = middleTruncateName(name, 28);

		expect(out).toContain(ELLIPSIS);
		expect(out.endsWith(".7z.001")).toBe(true);
		expect(width(out)).toBeLessThanOrEqual(28);

		// 图片的数字分卷同理，不会截成 …001
		const png = middleTruncateName(
			"某某作品全CG包第一部分超长文件名超长文件名超长文件名.png.001",
			24,
		);
		expect(png.endsWith(".png.001")).toBe(true);
		expect(width(png)).toBeLessThanOrEqual(24);
	});

	it("中文名（含全角标点）按半角宽度计数并正常截断", () => {
		const name = "「神様ちゅ～ず！」完整汉化版附赠原声集与设定集";
		const out = middleTruncateName(name, 16);

		expect(width(out)).toBeLessThanOrEqual(16);
		expect(out).toContain(ELLIPSIS);
		// 没有扩展名时也保留尾部（不能截出空 tail）
		const [head, tail] = out.split(ELLIPSIS);
		expect(head.length).toBeGreaterThan(0);
		expect(tail.length).toBeGreaterThan(0);
		expect(name.startsWith(head)).toBe(true);
		expect(name.endsWith(tail)).toBe(true);
	});

	it("maxChars 极小时仍返回非空 head 与 tail", () => {
		const name = "とても長いファイル名です.rar";

		// 预算 3 连「头 1 字 + 省略号 + 尾 1 字」都放不下：退化成最小形态，
		// 但头尾都必须非空；单个全角字本身就有 2 个单位，无法再压。
		const tiny = middleTruncateName(name, 3);
		expect(tiny).toContain(ELLIPSIS);
		const [tinyHead, tinyTail] = tiny.split(ELLIPSIS);
		expect(charLen(tinyHead)).toBe(1);
		expect(charLen(tinyTail)).toBe(1);
		expect(width(tiny)).toBeLessThanOrEqual(4 + 1);

		// 同样的极限预算换成 ASCII 名就能精确落在 6 个单位上
		const asciiTiny = middleTruncateName("abcdefghij.rar", 6);
		expect(asciiTiny).toBe(`a${ELLIPSIS}rar`);
		expect(width(asciiTiny)).toBe(6);

		// 预算放宽到 8 就能把扩展名整段留下
		const out = middleTruncateName(name, 8);
		expect(out.endsWith(".rar")).toBe(true);
		expect(width(out)).toBeLessThanOrEqual(8);
	});

	it("全角按 2 个单位计入预算：长中文名不超出 48 个单位且保住扩展名", () => {
		const name = "某部作品的中文名很长很长很长很长很长很长.rar";
		const out = middleTruncateName(name);

		expect(width(out)).toBeLessThanOrEqual(48);
		expect(out.endsWith(".rar")).toBe(true);

		// 48 个汉字 = 96 个单位：按码点计数时整名原样返回，窄列里就会溢出；
		// 按宽度预算必须真正截断，并且结果不超过 48 个单位。
		const cjk48 = `${"汉".repeat(48)}.rar`;
		const cjkOut = middleTruncateName(cjk48);
		expect(width(cjk48)).toBe(100);
		expect(cjkOut).not.toBe(cjk48);
		expect(width(cjkOut)).toBeLessThanOrEqual(48);
		expect(cjkOut).toContain(ELLIPSIS);
		expect(cjkOut.endsWith(".rar")).toBe(true);
		// 头部仍取自原名开头，尾部仍取自原名结尾
		const [cjkHead, cjkTail] = cjkOut.split(ELLIPSIS);
		expect(cjk48.startsWith(cjkHead)).toBe(true);
		expect(cjk48.endsWith(cjkTail)).toBe(true);
	});
});
