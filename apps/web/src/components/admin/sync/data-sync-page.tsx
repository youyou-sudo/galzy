import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AdminPageHeader } from "@web/components/admin/admin-page-header";
import { Button } from "@web/components/ui/button";
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from "@web/components/ui/tabs";
import { useShallowSearch } from "@web/lib/admin/use-shallow-search";
import { adminKeys } from "@web/lib/admin/query-keys";
import { Link } from "@web/lib/nav";
import { cn } from "@web/lib/utils";
import type { SyncSearch } from "@web/pages/admin/sync";
import { getKungalSyncProgress } from "@web/server/admin/kungal-sync";
import {
	getCloudreveSyncStatus,
	getSyncProgress,
} from "@web/server/admin/vndb-sync";
import {
	DatabaseIcon,
	DatabaseZapIcon,
	FolderSyncIcon,
	ListTodoIcon,
	RefreshCwIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { CloudreveSyncTab } from "./cloudreve-sync-tab";
import { KungalSyncTab } from "./kungal-sync-tab";
import {
	BOOST_POLL_WINDOW_MS,
	type CloudreveStatusData,
	IDLE_POLL_MS,
	type KungalSyncType,
	RUNNING_POLL_MS,
	type SyncTab,
	type VndbSyncType,
} from "./sync-helpers";
import { SyncOverviewCards } from "./sync-overview-cards";
import { VndbSyncTab } from "./vndb-sync-tab";

const SYNC_SEARCH_DEFAULTS: SyncSearch = { tab: "kungal" };

export function DataSyncPage({ initialQuery }: { initialQuery: SyncSearch }) {
	const queryClient = useQueryClient();
	const [query, patchSearch] = useShallowSearch<SyncSearch>(
		initialQuery,
		SYNC_SEARCH_DEFAULTS,
	);
	const activeTab: SyncTab = query.tab;

	const kungalBoostUntilRef = useRef(0);
	const vndbBoostUntilRef = useRef(0);
	const [kungalQueued, setKungalQueued] = useState<KungalSyncType | null>(null);
	const [vndbQueued, setVndbQueued] = useState<VndbSyncType | null>(null);
	const [cloudreveBusy, setCloudreveBusy] = useState(false);

	// ── Kungal 进度（统一托管，供顶部总览卡与 Tab 共享） ──────
	const kungalQuery = useQuery({
		queryKey: adminKeys.kungalSyncProgress(),
		queryFn: () => getKungalSyncProgress(),
		refetchInterval: (q) => {
			if (kungalBoostUntilRef.current > Date.now()) return RUNNING_POLL_MS;
			return q.state.data?.status === "running"
				? RUNNING_POLL_MS
				: IDLE_POLL_MS;
		},
	});

	// ── VNDB 进度 ──────────────────────────────────────────────
	const vndbQuery = useQuery({
		queryKey: adminKeys.vndbSyncProgress(),
		queryFn: () => getSyncProgress(),
		refetchInterval: (q) => {
			if (vndbBoostUntilRef.current > Date.now()) return RUNNING_POLL_MS;
			return q.state.data?.status === "running"
				? RUNNING_POLL_MS
				: IDLE_POLL_MS;
		},
	});

	// ── Cloudreve 状态 ─────────────────────────────────────────
	const cloudreveQuery = useQuery<CloudreveStatusData | null>({
		queryKey: adminKeys.vndbSyncCloudreve(),
		queryFn: () => getCloudreveSyncStatus(),
	});

	// 服务端进入 running 后清除 optimistic queued 标记
	useEffect(() => {
		if (!kungalQueued) return;
		if (kungalQuery.data?.status === "running") {
			setKungalQueued(null);
			return;
		}
		const timer = setTimeout(() => setKungalQueued(null), BOOST_POLL_WINDOW_MS);
		return () => clearTimeout(timer);
	}, [kungalQueued, kungalQuery.data?.status]);

	useEffect(() => {
		if (
			kungalQuery.data?.status === "completed" ||
			kungalQuery.data?.status === "failed"
		) {
			kungalBoostUntilRef.current = 0;
		}
	}, [kungalQuery.data?.status]);

	useEffect(() => {
		if (!vndbQueued) return;
		if (vndbQuery.data?.status === "running") {
			setVndbQueued(null);
			return;
		}
		const timer = setTimeout(() => setVndbQueued(null), BOOST_POLL_WINDOW_MS);
		return () => clearTimeout(timer);
	}, [vndbQueued, vndbQuery.data?.status]);

	useEffect(() => {
		if (
			vndbQuery.data?.status === "completed" ||
			vndbQuery.data?.status === "failed"
		) {
			vndbBoostUntilRef.current = 0;
		}
	}, [vndbQuery.data?.status]);

	const handleTabChange = (value: string | number | null) => {
		if (value === "kungal" || value === "vndb" || value === "cloudreve") {
			patchSearch({ tab: value });
		}
	};

	const refreshAll = () => {
		kungalBoostUntilRef.current = Date.now() + BOOST_POLL_WINDOW_MS;
		vndbBoostUntilRef.current = Date.now() + BOOST_POLL_WINDOW_MS;
		void Promise.all([
			queryClient.invalidateQueries({
				queryKey: adminKeys.kungalSyncProgress(),
			}),
			queryClient.invalidateQueries({
				queryKey: adminKeys.vndbSyncProgress(),
			}),
			queryClient.invalidateQueries({
				queryKey: adminKeys.vndbSyncCloudreve(),
			}),
		]);
		toast.info("正在刷新同步状态");
	};

	const refreshKungal = () => {
		kungalBoostUntilRef.current = Date.now() + BOOST_POLL_WINDOW_MS;
		void queryClient.invalidateQueries({
			queryKey: adminKeys.kungalSyncProgress(),
		});
	};

	const refreshVndb = () => {
		vndbBoostUntilRef.current = Date.now() + BOOST_POLL_WINDOW_MS;
		void queryClient.invalidateQueries({
			queryKey: adminKeys.vndbSyncProgress(),
		});
	};

	const anyFetching =
		kungalQuery.isFetching ||
		vndbQuery.isFetching ||
		cloudreveQuery.isFetching;

	return (
		<div className="flex flex-col gap-6">
			<AdminPageHeader
				icon={DatabaseIcon}
				eyebrow="系统"
				title="数据同步"
				description="统一管理 Kungal 主库、VNDB 锚点与 Cloudreve 网盘同步"
				actions={
					<div className="flex gap-2 items-center">
						<Button
							size="sm"
							variant="outline"
							onClick={refreshAll}
							disabled={anyFetching}
						>
							<RefreshCwIcon
								className={cn("size-4", anyFetching && "animate-spin")}
							/>
							全部刷新
						</Button>
						<Button
							size="sm"
							variant="outline"
							nativeButton={false}
							render={<Link to="/admin/tasks" />}
						>
							<ListTodoIcon className="size-4" />
							任务队列
						</Button>
					</div>
				}
			/>

			<SyncOverviewCards
				activeTab={activeTab}
				onSelectTab={(tab) => patchSearch({ tab })}
				kungalProgress={kungalQuery.data}
				kungalQueued={kungalQueued !== null}
				vndbProgress={vndbQuery.data}
				vndbQueued={vndbQueued !== null}
				cloudreveStatus={cloudreveQuery.data}
				cloudreveBusy={cloudreveBusy}
			/>

			<Tabs
				value={activeTab}
				onValueChange={handleTabChange}
				className="flex flex-col gap-4"
			>
				<TabsList>
					<TabsTrigger value="kungal">
						<DatabaseZapIcon className="size-4" />
						Kungal 主库
					</TabsTrigger>
					<TabsTrigger value="vndb">
						<DatabaseIcon className="size-4" />
						VNDB 锚点
					</TabsTrigger>
					<TabsTrigger value="cloudreve">
						<FolderSyncIcon className="size-4" />
						Cloudreve 网盘
					</TabsTrigger>
				</TabsList>

				<TabsContent value="kungal">
					<KungalSyncTab
						progress={kungalQuery.data}
						isLoading={kungalQuery.isLoading}
						isFetching={kungalQuery.isFetching}
						dataUpdatedAt={kungalQuery.dataUpdatedAt}
						queuedType={kungalQueued}
						onQueued={(type) => {
							kungalBoostUntilRef.current = Date.now() + BOOST_POLL_WINDOW_MS;
							setKungalQueued(type);
						}}
						onRefresh={refreshKungal}
					/>
				</TabsContent>

				<TabsContent value="vndb">
					<VndbSyncTab
						progress={vndbQuery.data}
						isLoading={vndbQuery.isLoading}
						isFetching={vndbQuery.isFetching}
						dataUpdatedAt={vndbQuery.dataUpdatedAt}
						queuedType={vndbQueued}
						onQueued={(type) => {
							vndbBoostUntilRef.current = Date.now() + BOOST_POLL_WINDOW_MS;
							setVndbQueued(type);
						}}
						onRefresh={refreshVndb}
					/>
				</TabsContent>

				<TabsContent value="cloudreve">
					<CloudreveSyncTab
						status={cloudreveQuery.data}
						onBusyChange={setCloudreveBusy}
					/>
				</TabsContent>
			</Tabs>
		</div>
	);
}
