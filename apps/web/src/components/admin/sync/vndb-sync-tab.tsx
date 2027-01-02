import { Button } from "@web/components/ui/button";
import { useAdminMutation } from "@web/hooks/use-admin-mutation";
import { adminKeys } from "@web/lib/admin/query-keys";
import {
	triggerDeltaSync,
	triggerFullSync,
	triggerProducersSync,
	triggerTagHierarchySync,
} from "@web/server/admin/vndb-sync";
import {
	DatabaseIcon,
	GitBranchIcon,
	Loader2Icon,
	PlayIcon,
	RefreshCwIcon,
	UsersIcon,
} from "lucide-react";
import {
	describeError,
	type SyncDisplayStatus,
	type VndbProgressData,
	vndbProgressPercent,
	vndbStageLabel,
	type VndbSyncType,
	vndbTypeLabel,
} from "./sync-helpers";
import { type SyncMetricItem, SyncProgressPanel } from "./sync-progress-panel";

interface VndbSyncTabProps {
	progress: VndbProgressData | null | undefined;
	isLoading: boolean;
	isFetching: boolean;
	dataUpdatedAt: number;
	queuedType: VndbSyncType | null;
	onQueued: (type: VndbSyncType) => void;
	onRefresh: () => void;
}

function optimisticVndbProgress(
	previous: VndbProgressData | undefined,
	type: VndbSyncType,
	label: string,
): VndbProgressData {
	const now = new Date().toISOString();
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
		logs: [
			...(previous?.logs ?? []).slice(-99),
			{
				time: now,
				level: "info" as const,
				message: `${label}已入队，等待执行…`,
			},
		],
		lastUpdated: now,
	};
}

function useVndbTrigger(
	type: VndbSyncType,
	onQueued: (type: VndbSyncType) => void,
) {
	const label = vndbTypeLabel(type) ?? type;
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
			queryClient.setQueryData<VndbProgressData>(
				adminKeys.vndbSyncProgress(),
				(previous) => optimisticVndbProgress(previous, type, label),
			);
		},
		affects: [adminKeys.vndbSyncProgress()],
		successMessage: (data) => data?.message ?? `${label}已入队`,
		errorMessage: (error) => `${label}触发失败：${describeError(error)}`,
		onSuccess: () => onQueued(type),
	});
}

export function VndbSyncTab({
	progress,
	isLoading,
	isFetching,
	dataUpdatedAt,
	queuedType,
	onQueued,
	onRefresh,
}: VndbSyncTabProps) {
	const deltaSync = useVndbTrigger("delta", onQueued);
	const fullSync = useVndbTrigger("full", onQueued);
	const producersSync = useVndbTrigger("producers", onQueued);

	const tagHierarchySync = useAdminMutation<
		{ ok?: boolean; tags?: number; edges?: number; message?: string } | null,
		void
	>({
		mutationFn: async () => {
			const data = await triggerTagHierarchySync();
			if (data && data.ok === false) {
				throw new Error(data.message || "标签层级同步失败");
			}
			return data;
		},
		affects: [adminKeys.vndbSyncProgress()],
		successMessage: (data) =>
			data && typeof data.tags === "number"
				? `标签层级已同步：${data.tags} 个标签、${data.edges ?? 0} 条边`
				: (data?.message ?? "标签层级同步完成"),
		errorMessage: (error) => `标签层级同步失败：${describeError(error)}`,
	});

	const rawStatus = progress?.status ?? "idle";
	const displayStatus: SyncDisplayStatus =
		rawStatus === "running"
			? "running"
			: queuedType
				? "queued"
				: (rawStatus as SyncDisplayStatus);
	const busy =
		displayStatus === "running" ||
		displayStatus === "queued" ||
		deltaSync.isPending ||
		fullSync.isPending ||
		producersSync.isPending;

	const activeType =
		rawStatus === "running" ? progress?.type : (queuedType ?? progress?.type);
	const percent = vndbProgressPercent(progress);
	const stageLabel = vndbStageLabel(progress?.stage);
	const typeLabel = vndbTypeLabel(activeType);
	const hasRecord = progress != null && progress.status !== "idle";

	const progressLabel =
		progress && progress.stageTotal > 0
			? `${progress.stageProcessed} / ${progress.stageTotal}`
			: progress
				? `${progress.processedItems} / ${progress.totalItems} VN`
				: "等待任务开始";

	const metrics: SyncMetricItem[] = [
		{
			label: "作品 (VN)",
			value: progress
				? `${progress.processedItems} / ${progress.totalItems}`
				: "—",
		},
		{
			label: "批次",
			value: progress?.totalBatches
				? `${progress.processedBatches} / ${progress.totalBatches}`
				: "—",
		},
		{
			label: "当前阶段",
			value: stageLabel ?? "—",
			hint: progress?.stageTotal
				? `${progress.stageProcessed} / ${progress.stageTotal}`
				: undefined,
		},
		{
			label: "错误",
			value: progress?.errors ?? 0,
			hint: progress?.errors ? "请展开日志排查" : "无错误",
			tone: (progress?.errors ?? 0) > 0 ? "destructive" : "success",
		},
	];

	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap gap-2 justify-between items-center px-1">
				<p className="text-xs text-muted-foreground">
					锚点数据源：维护 VN、标签、发行版与开发者数据（标签层级独立从官方 dump
					更新）
				</p>
				<div className="flex flex-wrap gap-2 items-center">
					<Button
						size="sm"
						onClick={() => deltaSync.mutate()}
						disabled={busy}
						title="只同步尚未入库的新 VN 及其标签、发行版、开发者"
					>
						{deltaSync.isPending ? (
							<Loader2Icon className="size-4 animate-spin" />
						) : (
							<RefreshCwIcon className="size-4" />
						)}
						增量同步
					</Button>
					<Button
						size="sm"
						variant="outline"
						onClick={() => fullSync.mutate()}
						disabled={busy}
						title="重刷全部 alistb 关联的 VN / 标签 / 发行版 / 开发者"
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
						onClick={() => producersSync.mutate()}
						disabled={busy}
						title="从现有 releases 记录重刷开发者信息"
					>
						{producersSync.isPending ? (
							<Loader2Icon className="size-4 animate-spin" />
						) : (
							<UsersIcon className="size-4" />
						)}
						开发者同步
					</Button>
					<Button
						size="sm"
						variant="outline"
						onClick={() => tagHierarchySync.mutate()}
						disabled={tagHierarchySync.isPending}
						title="拉取官方 tag dump 重建标签父子层级与闭包表"
					>
						{tagHierarchySync.isPending ? (
							<Loader2Icon className="size-4 animate-spin" />
						) : (
							<GitBranchIcon className="size-4" />
						)}
						标签层级
					</Button>
				</div>
			</div>

			<SyncProgressPanel
				emptyIcon={DatabaseIcon}
				emptyTitle="暂无 VNDB 同步记录"
				emptyDescription="点击上方「增量同步」开始维护 VNDB 锚点数据"
				emptyAction={
					<Button
						size="sm"
						variant="outline"
						onClick={() => deltaSync.mutate()}
						disabled={busy}
					>
						<RefreshCwIcon className="size-4" />
						开始增量同步
					</Button>
				}
				hasRecord={hasRecord}
				isLoading={isLoading}
				isFetching={isFetching}
				status={displayStatus}
				typeLabel={typeLabel}
				stageLabel={stageLabel}
				progressLabel={progressLabel}
				progressPercent={percent}
				metrics={metrics}
				startedAt={progress?.startedAt}
				completedAt={progress?.completedAt}
				dataUpdatedAt={dataUpdatedAt}
				errors={progress?.errors ?? 0}
				logs={progress?.logs ?? []}
				onRefresh={onRefresh}
			/>
		</div>
	);
}
