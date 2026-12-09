import { describe, expect, it } from "vitest";
import { gameTabOf, isGamePagePath, showsGameAds } from "./game-tab";

/**
 * 广告门控的唯一判据：条目页只有「下载」页签出广告，其它页签不出；
 * 非条目页（首页/列表/搜索/标签…）保持原样。三件事分开测，避免以后
 * 改了其中一个函数、另一个悄悄跟着变。
 */
describe("gameTabOf", () => {
	it("第二段命中页签段时用它", () => {
		expect(gameTabOf("/v123/characters")).toBe("characters");
		expect(gameTabOf("/v123/walkthrough")).toBe("walkthrough");
		expect(gameTabOf("/v123/comment")).toBe("comment");
		expect(gameTabOf("/v123/translate")).toBe("translate");
		expect(gameTabOf("/v123/relations")).toBe("relations");
	});

	it("嵌套的攻略详情仍归 walkthrough", () => {
		expect(gameTabOf("/v123/walkthrough/9")).toBe("walkthrough");
	});

	it("条目根路径与未知第二段都归 download", () => {
		expect(gameTabOf("/v123")).toBe("download");
		expect(gameTabOf("/v123/")).toBe("download");
		expect(gameTabOf("/v123/unknown-segment")).toBe("download");
	});
});

describe("isGamePagePath", () => {
	it("首段是合法路由 id 才算条目页", () => {
		expect(isGamePagePath("/v123")).toBe(true);
		expect(isGamePagePath("/v123/characters")).toBe(true);
		expect(isGamePagePath("/v123/walkthrough/9")).toBe(true);
		expect(isGamePagePath("/d123")).toBe(true);
		expect(isGamePagePath("/kgAbC")).toBe(true);
		expect(isGamePagePath("/kgAbC/characters")).toBe(true);
		// 结尾斜杠
		expect(isGamePagePath("/v123/")).toBe(true);
	});

	it("顶层路由不会被误判成条目页", () => {
		for (const pathname of [
			"/",
			"/games",
			"/search",
			"/tags/xxx",
			"/tags",
			"/topics/create",
			"/user/settings",
			"/admin/games",
			"/walkthrough/v123",
		]) {
			expect(isGamePagePath(pathname)).toBe(false);
		}
	});
});

describe("showsGameAds", () => {
	it("下载页签出广告", () => {
		expect(showsGameAds("/v123")).toBe(true);
		expect(showsGameAds("/v123/")).toBe(true);
		// kungal 侧 id（work id 大小写原样）
		expect(showsGameAds("/kgAbC")).toBe(true);
	});

	it("其它页签不出广告", () => {
		for (const pathname of [
			"/v123/characters",
			"/v123/walkthrough",
			"/v123/walkthrough/9",
			"/v123/comment",
			"/v123/translate",
			"/v123/relations",
			"/kgAbC/comment",
		]) {
			expect(showsGameAds(pathname)).toBe(false);
		}
	});

	it("非条目页一律出广告", () => {
		for (const pathname of ["/", "/games", "/tags/xxx", "/search"]) {
			expect(showsGameAds(pathname)).toBe(true);
		}
	});
});
