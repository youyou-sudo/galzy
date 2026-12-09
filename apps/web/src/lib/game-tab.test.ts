import { describe, expect, it } from "vitest";
import { gameTabOf } from "./game-tab";

/**
 * 页签判定的唯一实现：布局壳与 pending 态都靠它决定「下载提示 / 页内广告」
 * 只在下载页签渲染，所以这里把每个页签段都钉住，避免两处判定漂移。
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

	it("kungal 侧 id（work id 大小写原样）同样按第二段判定", () => {
		expect(gameTabOf("/kgAbC")).toBe("download");
		expect(gameTabOf("/kgAbC/comment")).toBe("comment");
	});
});
