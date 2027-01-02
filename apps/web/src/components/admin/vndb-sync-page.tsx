import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AdminPageHeader } from "@web/components/admin/admin-page-header";
import { StatusPill, type StatusTone } from "@web/components/admin/admin-table";
import { EmptyState } from "@web/components/shared/empty-state";
import { IconTile } from "@web/components/shared/icon-tile";
import { Badge } from "@web/components/ui/badge";
import { Button } from "@web/components/ui/button";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@web/components/ui/card";
import { Input } from "@web/components/ui/input";
import { Progress } from "@web/components/ui/progress";
import { useAdminMutation } from "@web/hooks/use-admin-mutation";
import { adminKeys } from "@web/lib/admin/query-keys";
import { cn } from "@web/lib/utils";
import {
	checkCloudreveFiles,
	getCloudreveSyncStatus,
	getSyncProgress,
	manualCloudreveSync,
	triggerCloudreveSync,
	triggerDeltaSync,
	triggerFullSync,
	triggerProducersSync,
} from "@web/server/admin/vndb-sync";
import type { LucideIcon } from "lucide-react";
import {
	AlertCircleIcon,
	CheckCircleIcon,
	Clock3Icon,
	DatabaseIcon,
	FolderSearchIcon,
	FolderSyncIcon,
	Loader2Icon,
	PlayIcon,
	RadioIcon,
	RefreshCwIcon,
	TimerIcon,
	TriangleAlertIcon,
	XCircleIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

// ─── 类型 ─────────────────────────────────────────────────────

type SyncType = "full" | "delta" | "producers";

/** 服务端同步进度（Eden 推断，避免本地重复声明漂移） */
type SyncProgressData = NonNullable<
	Awaited<ReturnType<typeof getSyncProgress>>
>;

/** Cloudreve 同步统计；syncing 是本地乐观标记，仅用于「同步中」状态展示 */
type CloudreveStatusData = NonNullable<
	Awaited<ReturnType<typeof getCloudreveSyncStatus>>
> & { syncing?: boolean };

/** 文件巡检结果 */
type CloudreveCheckResult = NonNullable<
	Awaited<ReturnType<typeof checkCloudreveFiles>>
>;

/** 手动抓取结果 */
type ManualSyncResult = NonNullable<
	Awaited<ReturnType<typeof manualCloudreveSync>>
>;

/** 手动抓取成功结果 */
type ManualSyncSuccessResult = Extract<
	ManualSyncResult,
	{ requested: unknown }
>;

/** Cloudreve 新增游戏条目 */
type AddedGameRow = {
	displayId: string;
	paths: string[];
};

/** 手动抓取批次参数 */
type ManualSyncBatch = {
	category: "vndb" | "kungal";
	ids: string;
};

type SyncDisplayStatus = "idle" | "queued" | "running" | "completed" | "failed";

// ─── 文案 / 样式映射 ──────────────────────────────────────────

const statusConfig: Record<
	SyncDisplayStatus,
	{
		label: string;
		tone: StatusTone;
		icon?: LucideIcon;
		spin?: boolean;
	}
> = {
	idle: { label: "空闲", tone: "neutral", icon: Clock3Icon },
	queued: { label: "已入队", tone: "info", icon: Clock3Icon },
	running: { label: "运行中", tone: "info", icon: Loader2Icon, spin: true },
	completed: { label: "已完成", tone: "success", icon: CheckCircleIcon },
	failed: { label: "失败", tone: "destructive", icon: XCircleIcon },
};

const typeLabels: Record<SyncType, string> = {
	full: "全量同步",
	delta: "增量同步",
	producers: "开发者同步",
};

const stageLabels: Record<string, string> = {
	vn: "同步 VN 数据",
	tags: "同步标签",
	releases: "同步发行版",
	producers: "同步开发者",
	cache: "清理缓存",
};

const logLevelConfig: Record<
	string,
	{ icon: LucideIcon | null; className: string }
> = {
	info: { icon: null, className: "text-muted-foreground" },
	success: { icon: CheckCircleIcon, className: "text-success" },
	error: { icon: AlertCircleIcon, className: "text-destructive" },
};

/** 轮询节奏：运行中 2s，空闲 15s（不空转请求）。 */
const RUNNING_POLL_MS = 2000;
const IDLE_POLL_MS = 15000;
/** 触发同步后的加速轮询窗口：覆盖「入队 → worker 拉起」的空档 */
const BOOST_POLL_WINDOW_MS = 60_000;

const MANUAL_SYNC_BATCH_SIZE = 50;

function describeError(error: unknown): string {
	if (error instanceof Error) return error.message;
	if (typeof error === "string") return error;
	return "未知错误";
}

/** 从新增游戏列表中自动识别并分组 VNDB / Kungal ID */
function parseAddedRowTargets(rows: AddedGameRow[]): {
	vndbIds: string[];
	kungalIds: string[];
} {
	const vndbSet = new Set<string>();
	const kungalSet = new Set<string>();
	const vndbIds: string[] = [];
	const kungalIds: string[] = [];

	for (const row of rows) {
		let matchedVndb: string | null = null;
		for (const path of row.paths) {
			const match = path.match(/\[vndb-v(\d+)\]/i);
			if (match) {
				matchedVndb = `v${match[1]}`;
				break;
			}
		}
		if (!matchedVndb) {
			const match = row.displayId.match(/^v(\d+)$/i);
			if (match) matchedVndb = `v${match[1]}`;
		}
		if (matchedVndb) {
			const key = matchedVndb.toLowerCase();
			if (!vndbSet.has(key)) {
				vndbSet.add(key);
				vndbIds.push(matchedVndb);
			}
			continue;
		}

		let matchedKungal: string | null = null;
		for (const path of row.paths) {
			const match = path.match(/\[kungal-([^\]\s/]+)\]/i);
			if (match) {
				matchedKungal = match[1];
				break;
			}
		}
		if (!matchedKungal) {
			const match = row.displayId.match(/^kg(.+)$/i);
			if (match) matchedKungal = match[1];
		}
		if (matchedKungal) {
			const key = matchedKungal.toLowerCase();
			if (!kungalSet.has(key)) {
				kungalSet.add(key);
				kungalIds.push(matchedKungal);
			}
		}
	}

	return { vndbIds, kungalIds };
}

function buildManualSyncBatches(targets: {
	vndbIds: string[];
	kungalIds: string[];
}): ManualSyncBatch[] {
	const batches: ManualSyncBatch[] = [];
	const pushChunks = (category: "vndb" | "kungal", ids: string[]) => {
		for (let i = 0; i < ids.length; i += MANUAL_SYNC_BATCH_SIZE) {
			batches.push({
				category,
				ids: ids.slice(i, i + MANUAL_SYNC_BATCH_SIZE).join(", "),
			});
		}
	};
	pushChunks("vndb", targets.vndbIds);
	pushChunks("kungal", targets.kungalIds);
	return batches;
}

function mergeManualSyncResults(
	results: ManualSyncSuccessResult[],
): ManualSyncSuccessResult {
	const [first, ...rest] = results;
	if (rest.length === 0) return first;
	return rest.reduce<ManualSyncSuccessResult>(
		(acc, cur) => ({
			...acc,
			requested: [...acc.requested, ...cur.requested],
			notFound: [...acc.notFound, ...cur.notFound],
			invalid: [...acc.invalid, ...cur.invalid],
			foldersFound: acc.foldersFound + cur.foldersFound,
			added: acc.added + cur.added,
			updated: acc.updated + cur.updated,
			unchanged: acc.unchanged + cur.unchanged,
			renamed: acc.renamed + cur.renamed,
			wrote: acc.wrote + cur.wrote,
			blocked: acc.blocked + cur.blocked,
			blockedRows: [...acc.blockedRows, ...cur.blockedRows],
			addedRows: [...acc.addedRows, ...cur.addedRows],
			updatedRows: [...acc.updatedRows, ...cur.updatedRows],
			renamedRows: [...acc.renamedRows, ...cur.renamedRows],
			vndbSynced: acc.vndbSynced + cur.vndbSynced,
			kungalSynced: acc.kungalSynced + cur.kungalSynced,
			metadataErrors: [...acc.metadataErrors, ...cur.metadataErrors],
			meiliDocs: acc.meiliDocs + cur.meiliDocs,
			tookMs: acc.tookMs + cur.tookMs,
		}),
		first,
	);
}

/** 触发同步后的乐观进度：立刻把进度卡切到「运行中」，不等下一次轮询。 */
function optimisticProgress(
	previous: SyncProgressData | undefined,
	type: SyncType,
	label: string,
): SyncProgressData {
	const now = new Date().toISOString();
	const logs = [
		...(previous?.logs ?? []).slice(-199),
		{ time: now, level: "info" as const, message: `${label}已入队，等待执行…` },
	];
	return {
		status: "running",
		type,
		startedAt: now,
		completedAt: null,
		stage: null,
		totalItems: 0,
		processedItems: 0,
		totalBatches: 0,
		processedBatches: 0,
		stageTotal: 0,
		stageProcessed: 0,
		errors: 0,
		logs,
		lastUpdated: now,
	};
}

// ─── 通用卡片原语 ────────────────────────────────────────────

/** 统一 KPI 卡：图标底片 + 数值 + 说明，数字统一 tabular-nums。 */
function KpiCard({
	icon,
	label,
	value,
	hint,
	tone = "muted",
}: {
	icon: LucideIcon;
	label: string;
	value: ReactNode;
	hint?: ReactNode;
	tone?: "muted" | "primary" | "success" | "warning" | "info" | "destructive";
}) {
	return (
		<div className="flex gap-3 items-start p-4 bg-card rounded-2xl ring-1 ring-border/60">
			<IconTile icon={icon} size="md" tone={tone} />
			<div className="flex flex-col gap-0.5 min-w-0">
				<p className="text-xs text-muted-foreground">{label}</p>
				<div className="text-lg font-semibold tabular-nums truncate">
					{value}
				</div>
				{hint && (
					<p className="text-xs text-muted-foreground/70 truncate">{hint}</p>
				)}
			</div>
		</div>
	);
}

/** 紧凑统计项（Cloudreve 数字区）。 */
function MiniStat({ label, value }: { label: string; value: ReactNode }) {
	return (
		<div className="flex flex-col gap-0.5 min-w-0">
			<span className="text-xs text-muted-foreground">{label}</span>
			<span className="text-sm font-medium tabular-nums truncate">{value}</span>
		</div>
	);
}

// ─── 同步触发（乐观更新） ────────────────────────────────────

function useSyncTrigger(
	type: SyncType,
	handlers: {
		onQueued: (type: SyncType) => void;
		boostPolling: () => void;
	},
) {
	const label = typeLabels[type];
	const trigger =
		type === "full"
			? triggerFullSync
			: type === "delta"
				? triggerDeltaSync
				: triggerProducersSync;

	return useAdminMutation<{ ok?: boolean; message?: string } | null, void>({
		mutationFn: async () => {
			const data = await trigger();
			if (data && data.ok === false) {
				throw new Error(data.message || `${label}触发失败`);
			}
			return data;
		},
		optimistic: (queryClient) => {
			queryClient.setQueryData<SyncProgressData>(
				adminKeys.vndbSyncProgress(),
				(previous) => optimisticProgress(previous, type, label),
			);
		},
		affects: [adminKeys.vndbSyncProgress()],
		successMessage: (data) => data?.message ?? `${label}已触发`,
		errorMessage: (error) => `${label}触发失败：${describeError(error)}`,
		onSuccess: () => {
			handlers.onQueued(type);
			handlers.boostPolling();
		},
	});
}

// ─── 页面 ────────────────────────────────────────────────────

export default function RouteComponent() {
	const queryClient = useQueryClient();
	const logsRef = useRef<HTMLDivElement>(null);
	const boostPollUntilRef = useRef(0);
	const [queued, setQueued] = useState<{ type: SyncType } | null>(null);
	const [cloudreveReport, setCloudreveReport] =
		useState<CloudreveCheckResult | null>(null);
	const [syncedAddedRows, setSyncedAddedRows] = useState<AddedGameRow[]>([]);

	// ── 同步进度（运行中 2s / 空闲 15s） ──────────────────────
	const {
		data: progress,
		isLoading,
		isFetching,
		dataUpdatedAt,
	} = useQuery({
		queryKey: adminKeys.vndbSyncProgress(),
		queryFn: () => getSyncProgress(),
		refetchInterval: (query) => {
			if (boostPollUntilRef.current > Date.now()) return RUNNING_POLL_MS;
			const data = query.state.data;
			if (data && data.status === "running") return RUNNING_POLL_MS;
			return IDLE_POLL_MS;
		},
	});

	const boostPolling = () => {
		boostPollUntilRef.current = Date.now() + BOOST_POLL_WINDOW_MS;
	};
	const handleQueued = (type: SyncType) => setQueued({ type });

	const fullSync = useSyncTrigger("full", {
		onQueued: handleQueued,
		boostPolling,
	});
	const deltaSync = useSyncTrigger("delta", {
		onQueued: handleQueued,
		boostPolling,
	});
	const producersSync = useSyncTrigger("producers", {
		onQueued: handleQueued,
		boostPolling,
	});

	// 服务端真正进入 running 后清掉「已入队」标记；超时兜底避免一直挂着
	useEffect(() => {
		if (!queued) return;
		const running = progress?.status === "running";
		if (running) {
			setQueued(null);
			return;
		}
		const timer = setTimeout(() => setQueued(null), BOOST_POLL_WINDOW_MS);
		return () => clearTimeout(timer);
	}, [queued, progress?.status]);

	// 任务结束后退出加速轮询
	useEffect(() => {
		if (progress?.status === "completed" || progress?.status === "failed") {
			boostPollUntilRef.current = 0;
		}
	}, [progress?.status]);

	// ── Cloudreve 文件同步 ──────────────────────────────────────
	const { data: cloudreveStatus } = useQuery<CloudreveStatusData | null>({
		queryKey: adminKeys.vndbSyncCloudreve(),
		queryFn: () => getCloudreveSyncStatus(),
	});

	const cloudreveCheck = useAdminMutation<
		CloudreveCheckResult | null | undefined,
		void
	>({
		mutationFn: () => checkCloudreveFiles(),
		affects: [],
		successMessage: "",
		errorMessage: (error) => `文件巡检失败：${describeError(error)}`,
		onSuccess: (data) => setCloudreveReport(data ?? null),
	});

	const cloudreveSync = useAdminMutation<
		Awaited<ReturnType<typeof triggerCloudreveSync>>,
		void
	>({
		mutationFn: async () => {
			const data = await triggerCloudreveSync();
			if (data && data.ok === false) {
				throw new Error(
					"message" in data && data.message
						? data.message
						: "Cloudreve 同步失败",
				);
			}
			return data;
		},
		// 乐观：立刻把状态卡切成「同步中」，避免等待整次同步返回
		optimistic: (client) => {
			client.setQueryData<CloudreveStatusData | null>(
				adminKeys.vndbSyncCloudreve(),
				(previous) => (previous ? { ...previous, syncing: true } : previous),
			);
		},
		affects: [adminKeys.vndbSyncCloudreve()],
		successMessage: (data) =>
			data && "message" in data && data.message
				? data.message
				: "Cloudreve 同步完成",
		errorMessage: (error) => describeError(error),
		onSuccess: (data) => {
			setCloudreveReport(null);
			const added =
				data && "addedRows" in data && Array.isArray(data.addedRows)
					? data.addedRows
					: [];
			setSyncedAddedRows(added);
			// 同步完成后自动巡检一次，展示修复结果
			cloudreveCheck.mutate();
		},
	});

	// ── 手动抓取指定 ID ────────────────────────────────────────
	const [manualCategory, setManualCategory] = useState<"vndb" | "kungal">(
		"vndb",
	);
	const [manualIds, setManualIds] = useState("");
	const [manualResult, setManualResult] = useState<ManualSyncResult | null>(
		null,
	);

	const manualSync = useAdminMutation<
		ManualSyncResult | null | undefined,
		ManualSyncBatch[] | undefined
	>({
		mutationFn: async (batches) => {
			const queue: ManualSyncBatch[] =
				batches && batches.length > 0
					? batches
					: [{ category: manualCategory, ids: manualIds }];
			const successes: ManualSyncSuccessResult[] = [];
			for (const batch of queue) {
				const data = await manualCloudreveSync({ data: batch });
				if (data && data.ok === false) {
					throw new Error(
						"message" in data && data.message ? data.message : "抓取失败",
					);
				}
				if (data && "requested" in data) {
					successes.push(data);
				}
			}
			if (successes.length === 0) return null;
			return mergeManualSyncResults(successes);
		},
		affects: [adminKeys.vndbSyncCloudreve()],
		successMessage: (data) => {
			if (!data || !("notFound" in data)) return "抓取完成";
			const foundCount = data.requested.filter(
				(r) => r.folders.length > 0,
			).length;
			if (foundCount === 0 && data.notFound.length > 0) {
				return `未在网盘找到对应目录（${data.notFound.length} 个 ID），已跳过入库`;
			}
			if (data.notFound.length > 0) {
				return `已入库 ${foundCount} 个条目并更新索引，${data.notFound.length} 个 ID 未找到目录已跳过`;
			}
			return `抓取完成，已入库并写入索引（${data.meiliDocs} 条）`;
		},
		errorMessage: (error) => `手动抓取失败：${describeError(error)}`,
		onSuccess: (data, batches) => {
			setManualResult(data ?? null);
			if (batches && batches.length > 0) {
				setSyncedAddedRows([]);
				if (cloudreveReport && cloudreveReport.addedRows.length > 0) {
					cloudreveCheck.mutate();
				}
			}
		},
	});

	const handleSyncAddedGames = (rows: AddedGameRow[]) => {
		const targets = parseAddedRowTargets(rows);
		const batches = buildManualSyncBatches(targets);
		if (batches.length === 0) {
			toast.error("未识别到可同步的 VNDB 或 Kungal ID");
			return;
		}
		// 自动识别并填入下方「手动抓取指定条目」表单，随后直接复用其抓取与索引逻辑
		if (targets.vndbIds.length > 0) {
			setManualCategory("vndb");
			setManualIds(targets.vndbIds.join(", "));
		} else {
			setManualCategory("kungal");
			setManualIds(targets.kungalIds.join(", "));
		}
		manualSync.mutate(batches);
	};

	// ── 派生状态 ───────────────────────────────────────────────
	const progressStatus = progress?.status ?? "idle";
	const isRunning = progressStatus === "running";
	const displayStatus: SyncDisplayStatus = isRunning
		? "running"
		: queued
			? "queued"
			: progressStatus;
	const status = statusConfig[displayStatus];
	const displayType = isRunning
		? progress?.type
		: (queued?.type ?? progress?.type);
	const busy = displayStatus === "running" || displayStatus === "queued";

	const progressPercent =
		progress && progress.stageTotal > 0
			? Math.round((progress.stageProcessed / progress.stageTotal) * 100)
			: progress && progress.totalItems > 0
				? Math.round((progress.processedItems / progress.totalItems) * 100)
				: 0;

	const hasRecord = progress != null && progress.status !== "idle";

	useEffect(() => {
		if (logsRef.current) {
			logsRef.current.scrollTop = logsRef.current.scrollHeight;
		}
	}, [progress?.logs.length]);

	const refreshProgress = () => {
		boostPolling();
		void queryClient.invalidateQueries({
			queryKey: adminKeys.vndbSyncProgress(),
		});
		toast.info("正在刷新同步进度");
	};

	return (
		<div className="flex flex-col gap-6">
			<AdminPageHeader
				icon={DatabaseIcon}
				eyebrow="系统"
				title="VNDB 数据同步"
				description="维护 VNDB 侧的 VN / 标签 / 发行版 / 开发者锚点数据；角色与攻略请到「Kungal 数据同步」"
				actions={
					<div className="flex flex-wrap gap-2">
						<Button
							size="sm"
							onClick={() => fullSync.mutate()}
							disabled={busy || fullSync.isPending}
						>
							{fullSync.isPending ? (
								<Loader2Icon className="size-4 animate-spin" />
							) : (
								<PlayIcon className="size-4" />
							)}
							全量同步
						</Button>
						<Button
							size="sm"
							variant="outline"
							onClick={() => deltaSync.mutate()}
							disabled={busy || deltaSync.isPending}
						>
							{deltaSync.isPending ? (
								<Loader2Icon className="size-4 animate-spin" />
							) : (
								<PlayIcon className="size-4" />
							)}
							增量同步
						</Button>
						<Button
							size="sm"
							variant="outline"
							onClick={() => producersSync.mutate()}
							disabled={busy || producersSync.isPending}
						>
							{producersSync.isPending ? (
								<Loader2Icon className="size-4 animate-spin" />
							) : (
								<PlayIcon className="size-4" />
							)}
							开发者同步
						</Button>
					</div>
				}
			/>

			{/* ── KPI 概览 ─────────────────────────────────────── */}
			<div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
				<KpiCard
					icon={RadioIcon}
					label="同步状态"
					value={
						<StatusPill
							tone={status.tone}
							icon={status.icon}
							spin={status.spin}
						>
							{status.label}
						</StatusPill>
					}
					hint={isRunning ? "自动刷新中…" : "每 15 秒自动检查"}
					tone={status.tone === "neutral" ? "muted" : status.tone}
				/>
				<KpiCard
					icon={DatabaseIcon}
					label="同步类型"
					value={displayType ? typeLabels[displayType] : "-"}
					hint={
						progress?.totalBatches
							? `共 ${progress.totalBatches} 批`
							: "尚未开始"
					}
				/>
				<KpiCard
					icon={TimerIcon}
					label="当前阶段"
					value={
						progress?.stage
							? (stageLabels[progress.stage] ?? progress.stage)
							: "-"
					}
					hint={
						progress?.stageTotal
							? `${progress.stageProcessed}/${progress.stageTotal}`
							: "等待任务开始"
					}
				/>
				<KpiCard
					icon={
						progress && progress.errors > 0
							? TriangleAlertIcon
							: CheckCircleIcon
					}
					label="错误数"
					value={progress?.errors ?? 0}
					tone={progress && progress.errors > 0 ? "destructive" : "success"}
					hint={progress?.errors ? "请查看同步日志" : "无错误"}
				/>
			</div>

			{/* ── 同步进度 ─────────────────────────────────────── */}
			<Card>
				<CardHeader>
					<div className="flex flex-wrap gap-2 justify-between items-center">
						<CardTitle className="flex gap-2.5 items-center text-base">
							<IconTile icon={RadioIcon} size="sm" tone="muted" />
							同步进度
							{progress && (
								<StatusPill
									tone={status.tone}
									icon={status.icon}
									spin={status.spin}
								>
									{status.label}
								</StatusPill>
							)}
						</CardTitle>
						<div className="flex gap-2 items-center">
							{isRunning && (
								<span className="inline-flex gap-1 items-center text-xs text-muted-foreground">
									<RadioIcon className="size-3 text-success" />
									自动刷新中…
								</span>
							)}
							<Button
								variant="ghost"
								size="icon-sm"
								onClick={refreshProgress}
								aria-label="刷新同步进度"
							>
								<RefreshCwIcon
									className={cn("size-4", isFetching && "animate-spin")}
								/>
							</Button>
						</div>
					</div>
				</CardHeader>
				<CardContent
					className={cn(
						"flex flex-col gap-4 transition-opacity duration-200",
						isFetching && !isLoading && "opacity-60",
					)}
				>
					{isLoading ? (
						<div className="flex flex-col gap-3">
							<div className="h-2 bg-muted rounded-full animate-pulse" />
							<div className="w-1/2 h-3 bg-muted rounded animate-pulse" />
						</div>
					) : !hasRecord && !queued ? (
						<EmptyState
							icon={DatabaseIcon}
							title="暂无同步记录"
							description="触发一次全量或增量同步后，这里会实时展示阶段进度与日志"
							size="sm"
							action={
								<Button
									size="sm"
									variant="outline"
									onClick={() => deltaSync.mutate()}
								>
									<PlayIcon className="size-4" />
									开始增量同步
								</Button>
							}
						/>
					) : (
						<>
							<div className="flex flex-col gap-1.5">
								<div className="flex justify-between items-center text-xs text-muted-foreground">
									<span className="tabular-nums">
										{displayStatus === "queued"
											? "已入队，等待执行"
											: progress && progress.stageTotal > 0
												? `${progress.stageProcessed} / ${progress.stageTotal}`
												: progress
													? `${progress.processedItems} / ${progress.totalItems}`
													: "等待任务开始"}
									</span>
									<span className="tabular-nums">{progressPercent}%</span>
								</div>
								<Progress value={progressPercent} />
							</div>

							<div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
								{progress?.startedAt && (
									<span>
										开始时间: {new Date(progress.startedAt).toLocaleString()}
									</span>
								)}
								{progress?.completedAt && (
									<span>
										完成时间: {new Date(progress.completedAt).toLocaleString()}
									</span>
								)}
								{dataUpdatedAt > 0 && (
									<span>
										数据更新: {new Date(dataUpdatedAt).toLocaleTimeString()}
									</span>
								)}
							</div>

							<div className="flex flex-col gap-2">
								<div className="flex gap-2.5 items-center">
									<IconTile icon={AlertCircleIcon} size="sm" tone="muted" />
									<span className="text-sm font-medium">同步日志</span>
								</div>
								<div
									ref={logsRef}
									className="overflow-y-auto p-3 space-y-1 max-h-72 font-mono text-xs bg-muted/40 rounded-xl ring-1 ring-border/60"
								>
									{progress?.logs && progress.logs.length > 0 ? (
										progress.logs.map((log, index) => {
											const config =
												logLevelConfig[log.level] ?? logLevelConfig.info;
											const LogIcon = config.icon;
											return (
												<div
													key={`${log.time}-${index}`}
													className={cn(
														"flex gap-1.5 items-start",
														config.className,
													)}
												>
													<span className="shrink-0 text-muted-foreground/60">
														{new Date(log.time).toLocaleTimeString()}
													</span>
													{LogIcon && (
														<LogIcon className="shrink-0 mt-0.5 size-3" />
													)}
													<span className="break-all">{log.message}</span>
												</div>
											);
										})
									) : (
										<span className="text-muted-foreground">等待同步开始…</span>
									)}
								</div>
							</div>
						</>
					)}
				</CardContent>
			</Card>

			{/* ── Cloudreve 文件同步 ───────────────────────────── */}
			<Card>
				<CardHeader>
					<div className="flex flex-wrap gap-2 justify-between items-center">
						<CardTitle className="flex gap-2.5 items-center text-base">
							<IconTile icon={FolderSyncIcon} size="sm" tone="muted" />
							Cloudreve 文件同步
						</CardTitle>
						<div className="flex flex-wrap gap-2 items-center">
							{(cloudreveStatus?.syncing || cloudreveSync.isPending) && (
								<StatusPill tone="info" icon={Loader2Icon} spin>
									同步中
								</StatusPill>
							)}
							{cloudreveCheck.isPending && (
								<StatusPill tone="info" icon={Loader2Icon} spin>
									检测中
								</StatusPill>
							)}
							<Button
								size="sm"
								onClick={() => cloudreveSync.mutate()}
								disabled={cloudreveSync.isPending || cloudreveCheck.isPending}
							>
								{cloudreveSync.isPending ? (
									<Loader2Icon className="size-4 animate-spin" />
								) : (
									<PlayIcon className="size-4" />
								)}
								{cloudreveSync.isPending ? "同步中…" : "立即同步"}
							</Button>
							<Button
								size="sm"
								variant="outline"
								onClick={() => {
									setSyncedAddedRows([]);
									cloudreveCheck.mutate();
								}}
								disabled={cloudreveCheck.isPending || cloudreveSync.isPending}
							>
								{cloudreveCheck.isPending ? (
									<Loader2Icon className="size-4 animate-spin" />
								) : (
									<FolderSearchIcon className="size-4" />
								)}
								检测文件缺失
							</Button>
						</div>
					</div>
				</CardHeader>
				<CardContent className="flex flex-col gap-4">
					{cloudreveStatus ? (
						<div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4 lg:grid-cols-7">
							<MiniStat
								label="上次同步"
								value={new Date(cloudreveStatus.lastUpdate).toLocaleString()}
							/>
							<MiniStat
								label="发现文件夹"
								value={cloudreveStatus.foldersFound}
							/>
							<MiniStat label="新增" value={cloudreveStatus.added} />
							<MiniStat label="更新" value={cloudreveStatus.updated} />
							<MiniStat label="保留" value={cloudreveStatus.kept} />
							<MiniStat label="删除" value={cloudreveStatus.deleted} />
							<MiniStat
								label="耗时"
								value={`${(cloudreveStatus.tookMs / 1000).toFixed(1)}s`}
							/>
						</div>
					) : (
						<EmptyState
							icon={FolderSyncIcon}
							title="尚未执行过 Cloudreve 文件同步"
							description="同步会拉取 Cloudreve 目录并补齐 / 修正文件的路径记录"
							size="sm"
							action={
								<Button
									size="sm"
									variant="outline"
									onClick={() => cloudreveSync.mutate()}
									disabled={cloudreveSync.isPending}
								>
									<PlayIcon className="size-4" />
									立即同步
								</Button>
							}
						/>
					)}

					{cloudreveReport ? (
						<CloudreveReport
							report={cloudreveReport}
							syncedAddedRows={syncedAddedRows}
							onSyncAddedGames={handleSyncAddedGames}
							isSyncingGames={manualSync.isPending}
						/>
					) : syncedAddedRows.length > 0 ? (
						<div className="flex flex-col gap-3 pt-4 border-t border-border/60">
							<AddedGamesSection
								title="本次同步新增游戏"
								rows={syncedAddedRows}
								onSyncGames={handleSyncAddedGames}
								isSyncing={manualSync.isPending}
							/>
						</div>
					) : null}

					{/* ── 手动抓取指定条目 ─────────────────────────── */}
					<div className="flex flex-col gap-3 pt-4 border-t border-border/60">
						<div className="flex flex-col gap-1">
							<p className="text-sm font-medium">手动抓取指定条目</p>
							<p className="text-xs text-muted-foreground">
								按 ID 精确抓取 Cloudreve 目录并同步元数据：输入 VNDB ID
								时同步拉取 VNDB 与关联 Kungal 信息（Kungal 优先、无则回退
								VNDB）；输入 Kungal ID 时仅拉取 Kungal 信息，若含 VNDB 锚点仍按
								VNDB 路由。多个 ID 用逗号分隔，只写入、不删除任何条目。
							</p>
						</div>
						<div className="flex flex-col gap-2 sm:flex-row sm:items-center">
							<div className="flex gap-1">
								{(["vndb", "kungal"] as const).map((category) => (
									<Button
										key={category}
										size="sm"
										variant={
											manualCategory === category ? "default" : "outline"
										}
										onClick={() => setManualCategory(category)}
									>
										{category}
									</Button>
								))}
							</div>
							<Input
								className="sm:max-w-md"
								value={manualIds}
								onChange={(event) => setManualIds(event.target.value)}
								placeholder={
									manualCategory === "vndb"
										? "v123, v456（也可只填数字）"
										: "280232, 280233"
								}
							/>
							<Button
								size="sm"
								onClick={() => manualSync.mutate(undefined)}
								disabled={manualSync.isPending || manualIds.trim() === ""}
							>
								{manualSync.isPending ? (
									<Loader2Icon className="size-4 animate-spin" />
								) : (
									<FolderSearchIcon className="size-4" />
								)}
								{manualSync.isPending ? "抓取中…" : "抓取"}
							</Button>
						</div>
						{manualResult && <ManualSyncReport result={manualResult} />}
					</div>
				</CardContent>
			</Card>
		</div>
	);
}

// ── 手动抓取结果 ────────────────────────────────────

function ManualSyncReport({ result }: { result: ManualSyncResult }) {
	if (!("requested" in result)) {
		return (
			<p className="text-sm text-destructive">{result.message ?? "抓取失败"}</p>
		);
	}

	const found = result.requested.filter((r) => r.folders.length > 0);

	return (
		<div className="flex flex-col gap-2">
			<div className="flex flex-wrap gap-2">
				<Badge variant="secondary">命中目录 {result.foldersFound}</Badge>
				{"vndbSynced" in result && result.vndbSynced > 0 && (
					<Badge variant="secondary">VNDB 元数据 {result.vndbSynced}</Badge>
				)}
				{"kungalSynced" in result && result.kungalSynced > 0 && (
					<Badge variant="secondary">Kungal 元数据 {result.kungalSynced}</Badge>
				)}
				{"meiliDocs" in result && result.meiliDocs > 0 && (
					<Badge variant="secondary">Meili 索引 {result.meiliDocs}</Badge>
				)}
				<Badge variant="secondary">新增 {result.added}</Badge>
				<Badge variant="secondary">路径更新 {result.updated}</Badge>
				<Badge variant="secondary">无变化 {result.unchanged}</Badge>
				{result.renamed > 0 && (
					<Badge variant="secondary">锚点升级 {result.renamed}</Badge>
				)}
				{result.blocked > 0 && (
					<Badge variant="destructive">被占用跳过 {result.blocked}</Badge>
				)}
				<Badge variant="secondary">
					耗时 {(result.tookMs / 1000).toFixed(1)}s
				</Badge>
			</div>
			{"metadataErrors" in result &&
				Array.isArray(result.metadataErrors) &&
				result.metadataErrors.length > 0 && (
					<p className="text-xs text-destructive">
						元数据同步告警：{result.metadataErrors.join("；")}
					</p>
				)}
			{result.notFound.length > 0 && (
				<p className="text-xs text-destructive">
					以下 ID 未在网盘找到对应目录，已跳过入库：{result.notFound.join(", ")}
					（Cloudreve 中双渠道锚点均未命中，或搜索索引尚未更新）
				</p>
			)}
			{result.invalid.length > 0 && (
				<p className="text-xs text-muted-foreground">
					无法识别的输入：{result.invalid.join(", ")}
				</p>
			)}
			{found.length > 0 && (
				<ul className="flex flex-col gap-1 text-xs text-muted-foreground">
					{found.map((r) => (
						<li key={r.id} className="truncate">
							<span className="font-medium text-foreground">
								{r.id}
								{"linkedId" in r && r.linkedId ? ` ↔ ${r.linkedId}` : ""}
							</span>
							：{r.folders.map((f) => f.name).join(" / ")}
						</li>
					))}
				</ul>
			)}
			{result.blocked > 0 && (
				<p className="text-xs text-destructive">
					被唯一索引占用：
					{result.blockedRows
						.map((b) => `${b.displayId}(${b.reason} ← ${b.occupantId})`)
						.join(", ")}
				</p>
			)}
		</div>
	);
}

// ── 新增游戏列表 + 一键同步 ───────────────────────────

function AddedGamesSection({
	title,
	rows,
	onSyncGames,
	isSyncing,
}: {
	title: string;
	rows: AddedGameRow[];
	onSyncGames: (rows: AddedGameRow[]) => void;
	isSyncing: boolean;
}) {
	const { vndbIds, kungalIds } = parseAddedRowTargets(rows);
	const totalRecognized = vndbIds.length + kungalIds.length;
	const summaryParts: string[] = [];
	if (vndbIds.length > 0) summaryParts.push(`VNDB ${vndbIds.length} 个`);
	if (kungalIds.length > 0) summaryParts.push(`Kungal ${kungalIds.length} 个`);

	return (
		<div className="flex flex-col gap-2">
			<p className="text-sm font-medium">{title}</p>
			<div className="flex overflow-y-auto flex-col gap-1 p-3 max-h-40 font-mono text-xs bg-muted/40 rounded-xl ring-1 ring-border/60">
				{rows.map((row) => (
					<div key={row.displayId}>
						<span className="text-primary">{row.displayId}</span>{" "}
						{row.paths.join(" / ")}
					</div>
				))}
			</div>
			<div className="flex flex-wrap gap-2 justify-between items-center">
				<p className="text-xs text-muted-foreground">
					{totalRecognized > 0
						? `已自动识别 ${summaryParts.join(" · ")}，点击将自动填入下方并复用手动抓取与索引逻辑`
						: "未识别到可自动抓取的 VNDB / Kungal ID"}
				</p>
				<Button
					size="sm"
					onClick={() => onSyncGames(rows)}
					disabled={isSyncing || totalRecognized === 0}
				>
					{isSyncing ? (
						<Loader2Icon className="size-4 animate-spin" />
					) : (
						<PlayIcon className="size-4" />
					)}
					{isSyncing ? "同步游戏中…" : "同步游戏"}
				</Button>
			</div>
		</div>
	);
}

// ── Cloudreve 文件缺失巡检结果 ────────────────────────

function CloudreveReport({
	report,
	syncedAddedRows,
	onSyncAddedGames,
	isSyncingGames,
}: {
	report: CloudreveCheckResult;
	syncedAddedRows: AddedGameRow[];
	onSyncAddedGames: (rows: AddedGameRow[]) => void;
	isSyncingGames: boolean;
}) {
	const displayedAddedRows =
		report.addedRows.length > 0 ? report.addedRows : syncedAddedRows;
	const addedSectionTitle =
		report.addedRows.length > 0 ? "Cloudreve 新增文件夹" : "本次同步新增游戏";
	const hasIssue =
		report.added > 0 ||
		report.updated > 0 ||
		report.deleted > 0 ||
		report.vnWithoutAlistb.samples.length > 0;

	return (
		<div className="flex flex-col gap-3 pt-4 border-t border-border/60">
			<div className="flex flex-wrap gap-2">
				<Badge variant="secondary">发现文件夹 {report.foldersFound}</Badge>
				<Badge variant="secondary">待新增 {report.added}</Badge>
				<Badge variant={report.updated > 0 ? "destructive" : "secondary"}>
					路径待更新 {report.updated}
				</Badge>
				<Badge variant="secondary">待删除 {report.deleted}</Badge>
				<Badge variant="secondary">保留 {report.kept}</Badge>
				{(report.blocked ?? 0) > 0 && (
					<Badge variant="destructive">唯一索引阻塞 {report.blocked}</Badge>
				)}
				<Badge
					variant={
						report.vnWithoutAlistb.samples.length > 0
							? "destructive"
							: "secondary"
					}
				>
					无文件条目 {report.vnWithoutAlistb.total}
				</Badge>
			</div>

			{!hasIssue && (
				<p className="text-sm font-medium text-success">
					未发现异常，Cloudreve 目录与文件条目一致
				</p>
			)}

			{report.updatedRows.length > 0 && (
				<div className="flex flex-col gap-1">
					<p className="text-sm font-medium">
						路径已变更（文件夹被移动/改名，同步后自动修复）
					</p>
					<div className="flex overflow-y-auto flex-col gap-2 p-3 max-h-48 font-mono text-xs bg-muted/40 rounded-xl ring-1 ring-border/60">
						{report.updatedRows.map((row) => (
							<div key={row.displayId} className="flex flex-col">
								<span className="text-primary">{row.displayId}</span>
								<span className="text-muted-foreground line-through">
									{row.oldPaths.join(" / ") || "（无路径）"}
								</span>
								<span className="text-success">{row.newPaths.join(" / ")}</span>
							</div>
						))}
					</div>
				</div>
			)}

			{report.renamedRows.length > 0 && (
				<div className="flex flex-col gap-1">
					<p className="text-sm font-medium">
						条目身份已收口（kungal 锚点补到 vndb /
						文件夹改名，同步后合并为一条）
					</p>
					<div className="flex overflow-y-auto flex-col gap-2 p-3 max-h-48 font-mono text-xs bg-muted/40 rounded-xl ring-1 ring-border/60">
						{report.renamedRows.map((row) => (
							<div key={`${row.fromId}->${row.toId}`} className="flex flex-col">
								<span className="text-primary">
									<span className="line-through">{row.fromId}</span>
									{" → "}
									{row.toId}
								</span>
								<span className="text-success">{row.paths.join(" / ")}</span>
							</div>
						))}
					</div>
				</div>
			)}

			{displayedAddedRows.length > 0 && (
				<AddedGamesSection
					title={addedSectionTitle}
					rows={displayedAddedRows}
					onSyncGames={onSyncAddedGames}
					isSyncing={isSyncingGames}
				/>
			)}

			{(report.blockedRows?.length ?? 0) > 0 && (
				<div className="flex flex-col gap-1">
					<p className="text-sm font-medium">
						以下条目同步时会被唯一索引挡下（展示身份 / kungal
						锚点已被另一行占用）， 修掉占用行后下一轮自动收口
					</p>
					<div className="flex overflow-y-auto flex-col gap-1 p-3 max-h-40 font-mono text-xs bg-muted/40 rounded-xl ring-1 ring-border/60">
						{report.blockedRows?.map((row) => (
							<div key={`${row.id}->${row.occupantId}`}>
								<span className="text-destructive">{row.displayId}</span>{" "}
								<span className="text-muted-foreground">
									{row.reason === "display_id_taken"
										? "展示身份被占用"
										: "kungal 锚点被占用"}{" "}
									← {row.occupantId}
								</span>
							</div>
						))}
					</div>
				</div>
			)}

			{report.staleDeadRows.length > 0 && (
				<div className="flex flex-col gap-1">
					<p className="text-sm font-medium">
						文件夹已从 Cloudreve 删除（同步时移除文件条目）
					</p>
					<div className="flex overflow-y-auto flex-col gap-1 p-3 max-h-40 font-mono text-xs bg-muted/40 rounded-xl ring-1 ring-border/60">
						{report.staleDeadRows.map((row) => (
							<div key={row.displayId}>
								<span className="text-primary">{row.displayId}</span>{" "}
								{row.paths.join(" / ")}
							</div>
						))}
					</div>
				</div>
			)}

			{report.staleAliveRows.length > 0 && (
				<p className="text-xs text-muted-foreground">
					搜索结果缺失但路径仍存在 {report.staleAliveRows.length}{" "}
					个（保留不动）：
					{report.staleAliveRows.map((row) => row.displayId).join(", ")}
				</p>
			)}

			{report.vnWithoutAlistb.samples.length > 0 && (
				<div className="flex flex-col gap-1">
					<p className="text-sm font-medium">
						有 VNDB 数据但无文件条目（文件夹已删除或改名，共{" "}
						{report.vnWithoutAlistb.total}
						{report.vnWithoutAlistb.truncated ? "+" : ""} 个）
					</p>
					<div className="flex overflow-y-auto flex-wrap gap-x-2 gap-y-1 p-3 max-h-32 font-mono text-xs bg-muted/40 rounded-xl ring-1 ring-border/60">
						{report.vnWithoutAlistb.samples.map((vid) => (
							<span key={vid} className="text-muted-foreground">
								{vid}
							</span>
						))}
					</div>
				</div>
			)}
		</div>
	);
}
