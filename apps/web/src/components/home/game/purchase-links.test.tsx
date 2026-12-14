import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PurchaseLinks, type StoreLink } from "./purchase-links";

/**
 * 入口只在「有可用链接」时出现：菜单本体是 Portal（SSR 不下发），所以这里只断言
 * 触发按钮的有无，不依赖展开后的菜单项。
 */

const dlsite: StoreLink = {
	source: "dlsite",
	label: "DLsite",
	url: "https://www.dlsite.com/maniax/work/=/product_id/RJ123456.html",
};

const steam: StoreLink = {
	source: "steam",
	label: "Steam",
	url: "https://store.steampowered.com/app/123456/",
};

describe("PurchaseLinks", () => {
	it("没有 links 字段：不渲染入口", () => {
		expect(renderToString(<PurchaseLinks />)).not.toContain("正版购买");
	});

	it("links 是空数组：不渲染入口", () => {
		const html = renderToString(<PurchaseLinks links={[]} />);
		expect(html).not.toContain("正版购买");
	});

	it("links 为 null：不渲染入口", () => {
		const html = renderToString(<PurchaseLinks links={null} />);
		expect(html).not.toContain("正版购买");
	});

	it("有 links：渲染购物车触发按钮（aria-label 为正版购买）", () => {
		const html = renderToString(<PurchaseLinks links={[dlsite, steam]} />);
		// 按钮本身不再有可见文字，名称由 aria-label 提供
		expect(html).toContain('aria-label="正版购买"');
		expect(html).toContain("aria-haspopup");
		// 按钮语义：不是主导航链接，而是弹层触发；同时给出可读的 title
		expect(html).toContain('title="在正版商店购买"');
	});

	it("全部 url 都不是 http 开头：过滤后整块隐藏", () => {
		const html = renderToString(
			<PurchaseLinks
				links={[
					{ source: "dlsite", label: "DLsite", url: "/dlsite/RJ123456" },
					{ source: "steam", label: "Steam", url: "javascript:alert(1)" },
					{ source: "dmm", label: "FANZA", url: "" },
				]}
			/>,
		);
		expect(html).not.toContain("正版购买");
	});

	it("混有非法 url：仍保留入口（合法项照常展示）", () => {
		const html = renderToString(
			<PurchaseLinks
				links={[dlsite, { source: "dmm", label: "FANZA", url: "/fanzy" }]}
			/>,
		);
		expect(html).toContain("正版购买");
	});
});
