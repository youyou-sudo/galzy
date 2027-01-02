import { Button } from "@web/components/ui/button";
import { useAdminMutation } from "@web/hooks/use-admin-mutation";
import { adminKeys } from "@web/lib/admin/query-keys";
import {
	triggerKungalCharactersSync,
	triggerKungalDeltaSync,
	triggerKungalFullSync,
	triggerKungalWalkthroughsSync,
} from "@web/server/admin/kungal-sync";
import {
	DatabaseZapIcon,
	Loader2Icon,
	PlayIcon,
	RefreshCwIcon,
	RouteIcon,
	UserRoundIcon,
} from "lucide-react";
import {
	describeError,
	type KungalProgressData,
	kungalProgressPercent,
	kungalStageLabel,
	kungalTypeLabel,
	type KungalSyncType,
	type SyncDisplayStatus,
} from "./sync-helpers";
import { type SyncMetricItem, SyncProgressPanel } from "./sync-progress-panel";

interface KungalSyncTabProps {
	progress: KungalProgressData | null | undefined;
	isLoading: boolean;
	isFetching: boolean;
	dataUpdatedAt: number;
	queuedType: KungalSyncType | null;
	onQueued: (type: KungalSyncType) => void;
	onRefresh: () => void;
}

function optimisticKungalProgress(
	previous: KungalProgressData | undefined,
	type: KungalSyncType,
	label: string,
): KungalProgressData {
	const now = new Date().toISOString();
	return {
		status: "running",
		type,
		startedAt: now,
		completedAt: null,
		stage: null,
		totalItems: 0,
		processedItems: 0,
		errors: 0,
		resolvedCount: 0,
		characterTotal: 0,
		charactersUpserted: 0,
		appearancesUpserted: 0,
		walkthroughTotal: 0,
		walkthroughsUpserted: 0,
		walkthroughDetails: 0,
		walkthroughsRemoved: 0,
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

function useKungalTrigger(
	type: KungalSyncType,
	onQueued: (type: KungalSyncType) => void,
) {
	const label = kungalTypeLabel(type) ?? type;
	const trigger =
		type === "full"
			? triggerKungalFullSync
			: type === "delta"
				? triggerKungalDeltaSync
				: type === "characters"
					? triggerKungalCharactersSync
					: triggerKungalWalkthroughsSync;

	return useAdminMutation<{ ok?: boolean; message?: string } | null, void>({
		mutationFn: async () => {
			const data = await trigger();
			if (data && data.ok === false) {
				throw new Error(data.message || `${label}触发失败`);
			}
			return data;
		},
		optimistic: (queryClient) => {
			queryClient.setQueryData<KungalProgressData>(
				adminKeys.kungalSyncProgress(),
				(previous) => optimisticKungalProgress(previous, type, label),
			);
		},
		affects: [adminKeys.kungalSyncProgress()],
		successMessage: (data) => data?.message ?? `${label}已入队`,
		errorMessage: (error) => `${label}触发失败：${describeError(error)}`,
		onSuccess: () => onQueued(type),
	});
}

export function KungalSyncTab({
	progress,
	isLoading,
	isFetching,
	dataUpdatedAt,
	queuedType,
	onQueued,
	onRefresh,
}: KungalSyncTabProps) {
	const deltaSync = useKungalTrigger("delta", onQueued);
	const fullSync = useKungalTrigger("full", onQueued);
	const charsSync = useKungalTrigger("characters", onQueued);
	const wtSync = useKungalTrigger("walkthroughs", onQueued);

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
		charsSync.isPending ||
		wtSync.isPending;

	const activeType =
		rawStatus === "running" ? progress?.type : (queuedType ?? progress?.type);
	const percent = kungalProgressPercent(progress);
	const stageLabel = kungalStageLabel(progress?.stage);
	const typeLabel = kungalTypeLabel(activeType);
	const hasRecord = progress != null && progress.status !== "idle";

	const metrics: SyncMetricItem[] = [
		{
			label: "作品",
			value: progress
				? `${progress.processedItems} / ${progress.totalItems}`
				: "—",
			hint: `命中锚点 ${progress?.resolvedCount ?? 0}`,
		},
		{
			label: "角色",
			value: progress?.charactersUpserted ?? 0,
			hint: `名册 ${progress?.appearancesUpserted ?? 0} · 目标 ${progress?.characterTotal ?? 0}`,
		},
		{
			label: "攻略",
			value: progress?.walkthroughsUpserted ?? 0,
			hint: `详情 ${progress?.walkthroughDetails ?? 0} · 下线 ${progress?.walkthroughsRemoved ?? 0}`,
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
					主数据源：同步作品、角色与攻略（全量耗时较长，日常建议使用增量同步）
				</p>
				<div className="flex flex-wrap gap-2 items-center">
					<Button
						size="sm"
						onClick={() => deltaSync.mutate()}
						disabled={busy}
						title="处理新增/变更作品，并顺带补一批历史角色与攻略缺口"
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
						title="作品 → 角色 → 攻略一轮到底，首次上线或目录大改后使用"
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
						onClick={() => charsSync.mutate()}
						disabled={busy}
						title="作品未变、仅补充角色资料与名册"
					>
						{charsSync.isPending ? (
							<Loader2Icon className="size-4 animate-spin" />
						) : (
							<UserRoundIcon className="size-4" />
						)}
						仅同步角色
					</Button>
					<Button
						size="sm"
						variant="outline"
						onClick={() => wtSync.mutate()}
						disabled={busy}
						title="按更新时间跳过未变更攻略，重复触发成本低"
					>
						{wtSync.isPending ? (
							<Loader2Icon className="size-4 animate-spin" />
						) : (
							<RouteIcon className="size-4" />
						)}
						仅同步攻略
					</Button>
				</div>
			</div>

			<SyncProgressPanel
				emptyIcon={DatabaseZapIcon}
				emptyTitle="暂无 Kungal 同步记录"
				emptyDescription="点击上方「增量同步」开始拉取新增作品、角色与攻略"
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
				progressLabel={
					progress
						? `${progress.processedItems} / ${progress.totalItems} 作品`
						: "等待任务开始"
				}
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
