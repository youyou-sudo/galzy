import { defineRoute } from "@teyik0/furin";
import { redirect } from "@web/lib/nav";

/** 旧路由已合并到「数据同步」页的 Kungal 标签。 */
export const route = defineRoute("/admin/kungal-sync")
	.config({ mode: "ssr" })
	.loader(async () => {
		throw redirect({
			to: "/admin/sync",
			search: { tab: "kungal" },
			replace: true,
		});
	})
	.page(() => null);
