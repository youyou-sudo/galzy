import { describe, expect, it } from "vitest";
import { adminNavItems, findNavItem } from "./admin-nav";

describe("adminNav 问答统计入口", () => {
	it("挂在「系统」分组，label/description/keywords 符合规格 §13.1.4", () => {
		const found = findNavItem("/admin/chat-stats");
		expect(found?.section).toBe("系统");
		expect(found?.item).toMatchObject({
			to: "/admin/chat-stats",
			label: "问答统计",
			description: "Chat 请求量与 token 用量",
		});
		for (const keyword of ["chat", "usage", "token", "统计"]) {
			expect(found?.item.keywords).toContain(keyword);
		}
	});

	it("不再位于「概览」分组", () => {
		const overview = adminNavItems.filter((item) =>
			item.to.startsWith("/admin/chat-stats"),
		);
		expect(overview).toHaveLength(1);
		const sections = adminNavItems.map((item) => item.to);
		expect(sections.indexOf("/admin/chat-stats")).toBeGreaterThan(
			sections.indexOf("/admin/users"),
		);
	});
});

describe("adminNav 数据同步合并入口", () => {
	it("合并 Kungal 与 VNDB 为统一的 /admin/sync", () => {
		const found = findNavItem("/admin/sync");
		expect(found?.section).toBe("系统");
		expect(found?.item.label).toBe("数据同步");
		for (const keyword of ["sync", "kungal", "vndb", "cloudreve", "同步"]) {
			expect(found?.item.keywords).toContain(keyword);
		}
		expect(findNavItem("/admin/kungal-sync")).toBeNull();
		expect(findNavItem("/admin/vndb-sync")).toBeNull();
	});
});
