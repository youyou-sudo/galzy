import { EmptyState } from "@web/components/shared/empty-state";
import { Button } from "@web/components/ui/button";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@web/components/ui/card";
import { Progress } from "@web/components/ui/progress";
import { cn } from "@web/lib/utils";
import type { LucideIcon } from "lucide-react";
import {
	AlertCircleIcon,
	CheckCircleIcon,
	ChevronDownIcon,
	ChevronRightIcon,
	RadioIcon,
	RefreshCwIcon,
	TerminalIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
	formatClockTime,
	formatShortTime,
	type SyncDisplayStatus,
	type SyncLogEntry,
} from "./sync-helpers";

export interface SyncMetricItem {
	label: string;
	value: ReactNode;
	hint?: string;
	tone?: "default" | "destructive" | "success";
}

interface SyncProgressPanelProps {
	emptyIcon: LucideIcon;
	emptyTitle: string;
	emptyDescription: string;
	emptyAction?: ReactNode;
	hasRecord: boolean;
	isLoading: boolean;
	isFetching: boolean;
	status: SyncDisplayStatus;
	typeLabel: string | null;
	stageLabel: string | null;
	progressLabel: string;
	progressPercent: number;
	metrics: SyncMetricItem[];
	startedAt?: string | null;
	completedAt?: string | null;
	dataUpdatedAt: number;
	errors: number;
	logs: SyncLogEntry[];
	onRefresh: () => void;
}

const logLevelConfig: Record<
	string,
	{ icon: LucideIcon | null; className: string }
> = {
	info: { icon: null, className: "text-muted-foreground" },
	success: { icon: CheckCircleIcon, className: "text-success" },
	error: { icon: AlertCircleIcon, className: "text-destructive" },
};

export function SyncProgressPanel({
	emptyIcon,
	emptyTitle,
	emptyDescription,
	emptyAction,
	hasRecord,
	isLoading,
	isFetching,
	status,
	typeLabel,
	stageLabel,
	progressLabel,
	progressPercent,
	metrics,
	startedAt,
	completedAt,
	dataUpdatedAt,
	errors,
	logs,
	onRefresh,
}: SyncProgressPanelProps) {
	const isRunning = status === "running";
	const isQueued = status === "queued";
	const logsRef = useRef<HTMLDivElement>(null);
	const [logsOpen, setLogsOpen] = useState(
		() => isRunning || errors > 0,
	);

	// 进入运行态或出现错误时自动展开日志
	useEffect(() => {
		if (isRunning || errors > 0) {
			setLogsOpen(true);
		}
	}, [isRunning, errors]);

	useEffect(() => {
		if (logsOpen && logsRef.current) {
			logsRef.current.scrollTop = logsRef.current.scrollHeight;
		}
	}, [logsOpen, logs.length]);

	const timeParts: string[] = [];
	if (startedAt) timeParts.push(`开始 ${formatShortTime(startedAt)}`);
	if (completedAt) timeParts.push(`完成 ${formatShortTime(completedAt)}`);
	if (dataUpdatedAt > 0) {
		timeParts.push(`检查 ${formatClockTime(dataUpdatedAt)}`);
	}

	return (
		<Card>
			<CardHeader className="pb-3">
				<div className="flex flex-wrap gap-2 justify-between items-center">
					<CardTitle className="flex gap-2 items-center text-sm font-semibold">
						<span>{typeLabel ?? "同步进度"}</span>
						{stageLabel && (
							<span className="text-xs font-normal text-muted-foreground">
								· {stageLabel}
							</span>
						)}
					</CardTitle>
					<div className="flex gap-2 items-center">
						{isRunning && (
							<span className="inline-flex gap-1 items-center text-xs text-muted-foreground">
								<RadioIcon className="size-3 text-success" />
								实时刷新
							</span>
						)}
						<Button
							variant="ghost"
							size="icon-sm"
							onClick={onRefresh}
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
					isFetching && !isLoading && "opacity-75",
				)}
			>
				{isLoading ? (
					<div className="flex flex-col gap-3">
						<div className="h-2 bg-muted rounded-full animate-pulse" />
						<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
							{Array.from({ length: 4 }).map((_, i) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: 骨架占位
								<div key={i} className="h-14 bg-muted rounded-xl animate-pulse" />
							))}
						</div>
					</div>
				) : !hasRecord && !isQueued ? (
					<EmptyState
						icon={emptyIcon}
						title={emptyTitle}
						description={emptyDescription}
						size="sm"
						action={emptyAction}
					/>
				) : (
					<>
						<div className="flex flex-col gap-1.5">
							<div className="flex justify-between items-center text-xs text-muted-foreground">
								<span className="tabular-nums">
									{isQueued ? "已入队，等待执行…" : progressLabel}
								</span>
								<span className="font-medium tabular-nums">
									{progressPercent}%
								</span>
							</div>
							<Progress value={progressPercent} />
						</div>

						<div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
							{metrics.map((metric) => (
								<div
									key={metric.label}
									className="flex flex-col gap-0.5 px-3 py-2.5 bg-muted/30 rounded-xl ring-1 ring-border/50 min-w-0"
								>
									<span className="text-xs text-muted-foreground truncate">
										{metric.label}
									</span>
									<span
										className={cn(
											"text-base font-semibold tabular-nums truncate",
											metric.tone === "destructive" && "text-destructive",
											metric.tone === "success" && "text-success",
										)}
									>
										{metric.value}
									</span>
									{metric.hint && (
										<span className="text-[11px] text-muted-foreground/80 truncate tabular-nums">
											{metric.hint}
										</span>
									)}
								</div>
							))}
						</div>

						{timeParts.length > 0 && (
							<p className="text-xs text-muted-foreground tabular-nums">
								{timeParts.join(" · ")}
							</p>
						)}

						<div className="flex flex-col gap-2 pt-3 border-t border-border/50">
							<button
								type="button"
								onClick={() => setLogsOpen((open) => !open)}
								className="flex gap-1.5 justify-between items-center w-full text-left text-xs font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
							>
								<span className="inline-flex gap-1.5 items-center">
									{logsOpen ? (
										<ChevronDownIcon className="size-3.5" />
									) : (
										<ChevronRightIcon className="size-3.5" />
									)}
									<TerminalIcon className="size-3.5" />
									执行日志
									<span className="tabular-nums text-muted-foreground/70">
										({logs.length})
									</span>
								</span>
								<span>{logsOpen ? "收起" : "展开"}</span>
							</button>

							{logsOpen && (
								<div
									ref={logsRef}
									className="overflow-y-auto p-3 space-y-1 max-h-72 font-mono text-xs bg-muted/40 rounded-xl ring-1 ring-border/60"
								>
									{logs.length > 0 ? (
										logs.map((log, index) => {
											const config =
												logLevelConfig[log.level] ?? logLevelConfig.info;
											const LogIcon = config.icon;
											return (
												<div
													// biome-ignore lint/suspicious/noArrayIndexKey: 日志按时间追加，索引即稳定顺序
													key={`${log.time}-${index}`}
													className={cn(
														"flex gap-1.5 items-start",
														config.className,
													)}
												>
													<span className="shrink-0 text-muted-foreground/60 tabular-nums">
														{formatClockTime(log.time)}
													</span>
													{LogIcon && (
														<LogIcon className="shrink-0 mt-0.5 size-3" />
													)}
													<span className="break-all">{log.message}</span>
												</div>
											);
										})
									) : (
										<span className="text-muted-foreground">等待日志输出…</span>
									)}
								</div>
							)}
						</div>
					</>
				)}
			</CardContent>
		</Card>
	);
}
