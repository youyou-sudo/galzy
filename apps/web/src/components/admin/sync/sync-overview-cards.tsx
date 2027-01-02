import { StatusPill } from "@web/components/admin/admin-table";
import { IconTile } from "@web/components/shared/icon-tile";
import { Progress } from "@web/components/ui/progress";
import { cn } from "@web/lib/utils";
import {
	CheckCircleIcon,
	Clock3Icon,
	DatabaseIcon,
	DatabaseZapIcon,
	FolderSyncIcon,
	Loader2Icon,
	TriangleAlertIcon,
} from "lucide-react";
import {
	type CloudreveStatusData,
	formatShortTime,
	type KungalProgressData,
	kungalProgressPercent,
	kungalStageLabel,
	kungalTypeLabel,
	SYNC_STATUS_CONFIG,
	type SyncDisplayStatus,
	type SyncTab,
	type VndbProgressData,
	vndbProgressPercent,
	vndbStageLabel,
	vndbTypeLabel,
} from "./sync-helpers";

interface SyncOverviewCardsProps {
	activeTab: SyncTab;
	onSelectTab: (tab: SyncTab) => void;
	kungalProgress: KungalProgressData | null | undefined;
	kungalQueued: boolean;
	vndbProgress: VndbProgressData | null | undefined;
	vndbQueued: boolean;
	cloudreveStatus: CloudreveStatusData | null | undefined;
	cloudreveBusy: boolean;
}

function resolveStatus(
	rawStatus: string | undefined,
	queued: boolean,
): SyncDisplayStatus {
	if (rawStatus === "running") return "running";
	if (queued) return "queued";
	if (
		rawStatus === "completed" ||
		rawStatus === "failed" ||
		rawStatus === "idle"
	) {
		return rawStatus;
	}
	return "idle";
}

export function SyncOverviewCards({
	activeTab,
	onSelectTab,
	kungalProgress,
	kungalQueued,
	vndbProgress,
	vndbQueued,
	cloudreveStatus,
	cloudreveBusy,
}: SyncOverviewCardsProps) {
	const kungalStatus = resolveStatus(kungalProgress?.status, kungalQueued);
	const kungalMeta = SYNC_STATUS_CONFIG[kungalStatus];
	const kungalPercent = kungalProgressPercent(kungalProgress);
	const kungalStage = kungalStageLabel(kungalProgress?.stage);
	const kungalType = kungalTypeLabel(kungalProgress?.type);

	const vndbStatus = resolveStatus(vndbProgress?.status, vndbQueued);
	const vndbMeta = SYNC_STATUS_CONFIG[vndbStatus];
	const vndbPercent = vndbProgressPercent(vndbProgress);
	const vndbStage = vndbStageLabel(vndbProgress?.stage);
	const vndbType = vndbTypeLabel(vndbProgress?.type);

	const cloudreveSyncing = Boolean(cloudreveStatus?.syncing || cloudreveBusy);

	return (
		<div className="grid grid-cols-1 gap-3 md:grid-cols-3">
			{/* Kungal 主库 */}
			<button
				type="button"
				onClick={() => onSelectTab("kungal")}
				className={cn(
					"flex flex-col gap-3 p-4 text-left bg-card rounded-2xl ring-1 transition-all cursor-pointer",
					activeTab === "kungal"
						? "ring-primary/50 bg-accent/20 shadow-xs"
						: "ring-border/60 hover:ring-border hover:bg-muted/20",
				)}
			>
				<div className="flex gap-2.5 justify-between items-start w-full">
					<div className="flex gap-2.5 items-center min-w-0">
						<IconTile
							icon={DatabaseZapIcon}
							size="md"
							tone={activeTab === "kungal" ? "primary" : "muted"}
						/>
						<div className="flex flex-col min-w-0">
							<span className="text-sm font-semibold truncate">
								Kungal 主库
							</span>
							<span className="text-xs text-muted-foreground truncate">
								作品 · 角色 · 攻略
							</span>
						</div>
					</div>
					<StatusPill
						tone={kungalMeta.tone}
						icon={kungalMeta.icon}
						spin={kungalMeta.spin}
					>
						{kungalMeta.label}
					</StatusPill>
				</div>

				{kungalStatus === "running" ? (
					<div className="flex flex-col gap-1.5 w-full">
						<div className="flex justify-between text-xs text-muted-foreground">
							<span className="truncate">{kungalStage ?? "执行中"}</span>
							<span className="tabular-nums">{kungalPercent}%</span>
						</div>
						<Progress value={kungalPercent} className="h-1.5" />
					</div>
				) : (
					<div className="flex gap-2 justify-between items-center w-full text-xs text-muted-foreground">
						<span className="truncate tabular-nums">
							{kungalType ? `${kungalType} · ` : ""}
							{formatShortTime(
								kungalProgress?.completedAt ?? kungalProgress?.lastUpdated,
							)}
						</span>
						{(kungalProgress?.errors ?? 0) > 0 && (
							<span className="inline-flex shrink-0 gap-1 items-center text-destructive tabular-nums">
								<TriangleAlertIcon className="size-3" />
								{kungalProgress?.errors}
							</span>
						)}
					</div>
				)}
			</button>

			{/* VNDB 锚点 */}
			<button
				type="button"
				onClick={() => onSelectTab("vndb")}
				className={cn(
					"flex flex-col gap-3 p-4 text-left bg-card rounded-2xl ring-1 transition-all cursor-pointer",
					activeTab === "vndb"
						? "ring-primary/50 bg-accent/20 shadow-xs"
						: "ring-border/60 hover:ring-border hover:bg-muted/20",
				)}
			>
				<div className="flex gap-2.5 justify-between items-start w-full">
					<div className="flex gap-2.5 items-center min-w-0">
						<IconTile
							icon={DatabaseIcon}
							size="md"
							tone={activeTab === "vndb" ? "primary" : "muted"}
						/>
						<div className="flex flex-col min-w-0">
							<span className="text-sm font-semibold truncate">VNDB 锚点</span>
							<span className="text-xs text-muted-foreground truncate">
								VN · 标签 · 发行版 · 开发者
							</span>
						</div>
					</div>
					<StatusPill
						tone={vndbMeta.tone}
						icon={vndbMeta.icon}
						spin={vndbMeta.spin}
					>
						{vndbMeta.label}
					</StatusPill>
				</div>

				{vndbStatus === "running" ? (
					<div className="flex flex-col gap-1.5 w-full">
						<div className="flex justify-between text-xs text-muted-foreground">
							<span className="truncate">{vndbStage ?? "执行中"}</span>
							<span className="tabular-nums">{vndbPercent}%</span>
						</div>
						<Progress value={vndbPercent} className="h-1.5" />
					</div>
				) : (
					<div className="flex gap-2 justify-between items-center w-full text-xs text-muted-foreground">
						<span className="truncate tabular-nums">
							{vndbType ? `${vndbType} · ` : ""}
							{formatShortTime(
								vndbProgress?.completedAt ?? vndbProgress?.lastUpdated,
							)}
						</span>
						{(vndbProgress?.errors ?? 0) > 0 && (
							<span className="inline-flex shrink-0 gap-1 items-center text-destructive tabular-nums">
								<TriangleAlertIcon className="size-3" />
								{vndbProgress?.errors}
							</span>
						)}
					</div>
				)}
			</button>

			{/* Cloudreve 网盘 */}
			<button
				type="button"
				onClick={() => onSelectTab("cloudreve")}
				className={cn(
					"flex flex-col gap-3 p-4 text-left bg-card rounded-2xl ring-1 transition-all cursor-pointer",
					activeTab === "cloudreve"
						? "ring-primary/50 bg-accent/20 shadow-xs"
						: "ring-border/60 hover:ring-border hover:bg-muted/20",
				)}
			>
				<div className="flex gap-2.5 justify-between items-start w-full">
					<div className="flex gap-2.5 items-center min-w-0">
						<IconTile
							icon={FolderSyncIcon}
							size="md"
							tone={activeTab === "cloudreve" ? "primary" : "muted"}
						/>
						<div className="flex flex-col min-w-0">
							<span className="text-sm font-semibold truncate">
								Cloudreve 网盘
							</span>
							<span className="text-xs text-muted-foreground truncate">
								目录索引 · 精确抓取
							</span>
						</div>
					</div>
					{cloudreveSyncing ? (
						<StatusPill tone="info" icon={Loader2Icon} spin>
							同步中
						</StatusPill>
					) : cloudreveStatus ? (
						<StatusPill tone="success" icon={CheckCircleIcon}>
							已同步
						</StatusPill>
					) : (
						<StatusPill tone="neutral" icon={Clock3Icon}>
							未同步
						</StatusPill>
					)}
				</div>

				<div className="flex gap-2 justify-between items-center w-full text-xs text-muted-foreground">
					<span className="truncate tabular-nums">
						{cloudreveStatus
							? `${cloudreveStatus.foldersFound} 个目录 · ${formatShortTime(cloudreveStatus.lastUpdate)}`
							: "尚未执行过网盘扫描"}
					</span>
					{cloudreveStatus && cloudreveStatus.added > 0 && (
						<span className="shrink-0 text-success tabular-nums">
							+{cloudreveStatus.added}
						</span>
					)}
				</div>
			</button>
		</div>
	);
}
