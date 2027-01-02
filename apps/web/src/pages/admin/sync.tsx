import { defineRoute } from "@teyik0/furin";
import { DataSyncPage } from "@web/components/admin/sync/data-sync-page";
import { adminKeys } from "@web/lib/admin/query-keys";
import { useSeedQueries } from "@web/lib/query-seed";
import { seoMeta } from "@web/lib/seo";
import { documentOnly } from "@web/lib/spa-request";
import { getKungalSyncProgress } from "@web/server/admin/kungal-sync";
import {
	getCloudreveSyncStatus,
	getSyncProgress,
} from "@web/server/admin/vndb-sync";
import * as z from "zod/mini";

const ADMIN_TITLE = "数据同步 | GalZY - Galgame 资源站";

const syncSearchSchema = z.object({
	tab: z._default(z.optional(z.enum(["kungal", "vndb", "cloudreve"])), "kungal"),
});

export type SyncSearch = z.infer<typeof syncSearchSchema>;

type SeedBundle = {
	kungalProgress: Awaited<ReturnType<typeof getKungalSyncProgress>> | null;
	vndbProgress: Awaited<ReturnType<typeof getSyncProgress>> | null;
	cloudreveStatus: Awaited<ReturnType<typeof getCloudreveSyncStatus>> | null;
};

/** 合并后的统一数据同步页（Kungal 主库 / VNDB 锚点 / Cloudreve 网盘）。 */
export const route = defineRoute("/admin/sync")
	.config({ mode: "ssr", query: syncSearchSchema })
	.loader(async ({ request }) => {
		const seed = await documentOnly<SeedBundle>(request, async () => {
			const [kungalProgress, vndbProgress, cloudreveStatus] = await Promise.all(
				[
					getKungalSyncProgress().catch(() => null),
					getSyncProgress().catch(() => null),
					getCloudreveSyncStatus().catch(() => null),
				],
			);
			return { kungalProgress, vndbProgress, cloudreveStatus };
		});
		return { seed };
	})
	.head(() => seoMeta({ title: ADMIN_TITLE, noindex: true }))
	.page(({ query, seed }) => (
		<DataSyncRoute initialQuery={query} seed={seed} />
	));

function DataSyncRoute({
	initialQuery,
	seed,
}: {
	initialQuery: SyncSearch;
	seed: SeedBundle | null;
}) {
	const entries: Array<[readonly unknown[], unknown]> = [];
	if (seed?.kungalProgress) {
		entries.push([adminKeys.kungalSyncProgress(), seed.kungalProgress]);
	}
	if (seed?.vndbProgress) {
		entries.push([adminKeys.vndbSyncProgress(), seed.vndbProgress]);
	}
	if (seed?.cloudreveStatus) {
		entries.push([adminKeys.vndbSyncCloudreve(), seed.cloudreveStatus]);
	}
	useSeedQueries(entries);
	return <DataSyncPage initialQuery={initialQuery} />;
}
