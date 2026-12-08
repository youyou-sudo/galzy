import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DownloadTips, Glgczujm, GlgczujmDl } from "./tips";

/**
 * 下载提示条从「页内广告」里拆出来单独导出：它只属于下载页签。
 * 这里锁住拆分结果，避免以后又把它塞回 Glgczujm（那样所有页签都会冒出来）。
 */
describe("tips", () => {
	it("下载提示只在 DownloadTips 里", () => {
		expect(renderToString(<DownloadTips />)).toContain("IDM");
		expect(renderToString(<Glgczujm />)).not.toContain("IDM");
		expect(renderToString(<Glgczujm />)).not.toContain("Aria2");
	});

	it("页内广告仍然保留机场推荐", () => {
		expect(renderToString(<Glgczujm />)).toContain("如无法下载 / 速度慢");
	});

	/**
	 * 回归：下载弹窗广告列表曾经被一层 <AlertDescription> 包着，
	 * 于是继承了 AlertDescription 的 text-balance（移动端），浏览器为了
	 * 「平衡行长」提前折行，弹窗右侧留白。列表应当只用自己的排版类。
	 */
	it("下载框广告列表不再继承 AlertDescription 的平衡折行", () => {
		const html = renderToString(<GlgczujmDl />);
		expect(html).toContain("如无法下载 / 速度慢");
		expect(html).toContain("从雨云");
		expect(html).not.toContain("text-balance");
	});
});
