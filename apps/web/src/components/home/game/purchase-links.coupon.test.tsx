// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { COUPON_LINK, PurchaseLinks, type StoreLink } from "./purchase-links";

/**
 * 优惠劵领取是菜单里的固定项（Portal 内容，SSR 断言不到），这里在 jsdom 里
 * 真把「正版购买」菜单展开，确认它排在第一个、地址与粉色样式都对。
 */

afterEach(cleanup);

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

/** Base UI 的触发器在 pointerdown 时展开；jsdom 里补一次 click 更稳。 */
function openMenu() {
	const trigger = screen.getByRole("button", { name: "正版购买" });
	fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
	fireEvent.click(trigger);
}

describe("PurchaseLinks 优惠劵入口", () => {
	it("COUPON_LINK 指向 DLsite 优惠劵推广地址", () => {
		expect(COUPON_LINK.label).toBe("优惠劵领取");
		expect(COUPON_LINK.url).toBe(
			"https://cn.dlsite-coupon.com/kol_galzy/?utm_source=indep_y&utm_content=cppg_kol_galzy&cpid=b53d53af-7a1b-4005-8665-7b2ebb1308b5&oid=a2920388-5f93-4ac1-9116-34eae2368084",
		);
	});

	it("展开菜单：优惠劵领取排在商店链接之前，新窗口打开且是粉色", async () => {
		render(<PurchaseLinks links={[dlsite, steam]} />);
		openMenu();

		// Menu.Item 的 role 是 menuitem（盖掉 a 的 link 语义），渲染出来仍是 <a>
		const coupon = await screen.findByRole("menuitem", {
			name: /优惠劵领取/,
		});
		expect(coupon.tagName).toBe("A");
		expect(coupon.getAttribute("href")).toBe(COUPON_LINK.url);
		expect(coupon.getAttribute("target")).toBe("_blank");
		expect(coupon.getAttribute("rel")).toContain("noopener");

		// 顺序：菜单项里第一项就是它，商店链接都排在后面
		const items = screen.getAllByRole("menuitem");
		expect(items[0]).toBe(coupon);
		expect(items.map((item) => item.textContent)).toEqual([
			expect.stringContaining("优惠劵领取"),
			expect.stringContaining("DLsite"),
			expect.stringContaining("Steam"),
		]);

		// 粉色适配浅色 / 深色主题
		expect(coupon.textContent).toContain("优惠劵领取");
		const classes = coupon.className;
		expect(classes).toContain("text-pink-600!");
		expect(classes).toContain("dark:text-pink-400!");
		// 图标也在同一个链接里
		expect(coupon.querySelector("svg")).not.toBeNull();
	});

	it("没有商店链接时整块入口仍不渲染（优惠劵也跟着不出现）", () => {
		const { container } = render(<PurchaseLinks links={[]} />);
		expect(container.innerHTML).toBe("");
	});
});
