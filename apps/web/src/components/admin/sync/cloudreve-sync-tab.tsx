import { EmptyState } from "@web/components/shared/empty-state";
import { Badge } from "@web/components/ui/badge";
import { Button } from "@web/components/ui/button";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@web/components/ui/card";
import { Input } from "@web/components/ui/input";
import { useAdminMutation } from "@web/hooks/use-admin-mutation";
import { adminKeys } from "@web/lib/admin/query-keys";
import {
	checkCloudreveFiles,
	manualCloudreveSync,
	triggerCloudreveSync,
} from "@web/server/admin/vndb-sync";
import {
	FolderSearchIcon,
	FolderSyncIcon,
	Loader2Icon,
	PlayIcon,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
	type AddedGameRow,
	buildManualSyncBatches,
	type CloudreveCheckResult,
	type CloudreveStatusData,
	describeError,
	formatShortTime,
	type ManualSyncBatch,
	type ManualSyncResult,
	type ManualSyncSuccessResult,
	mergeManualSyncResults,
	parseAddedRowTargets,
} from "./sync-helpers";

interface CloudreveSyncTabProps {
	status: CloudreveStatusData | null | undefined;
	onBusyChange?: (busy: boolean) => void;
}

export function CloudreveSyncTab({
	status,
	onBusyChange,
}: CloudreveSyncTabProps) {
	const [report, setReport] = useState<CloudreveCheckResult | null>(null);
	const [syncedAddedRows, setSyncedAddedRows] = useState<AddedGameRow[]>([]);
	const [manualCategory, setManualCategory] = useState<"vndb" | "kungal">(
		"vndb",
	);
	const [manualIds, setManualIds] = useState("");
	const [manualResult, setManualResult] = useState<ManualSyncResult | null>(
		null,
	);

	const cloudreveCheck = useAdminMutation<
		CloudreveCheckResult | null | undefined,
		void
	>({
		mutationFn: () => checkCloudreveFiles(),
		affects: [],
		successMessage: "",
		errorMessage: (error) => `文件巡检失败：${describeError(error)}`,
		onSuccess: (data) => setReport(data ?? null),
	});

	const cloudreveSync = useAdminMutation<
		Awaited<ReturnType<typeof triggerCloudreveSync>>,
		void
	>({
		mutationFn: async () => {
			onBusyChange?.(true);
			try {
				const data = await triggerCloudreveSync();
				if (data && data.ok === false) {
					throw new Error(
						"message" in data && data.message
							? data.message
							: "Cloudreve 同步失败",
					);
				}
				return data;
			} finally {
				onBusyChange?.(false);
			}
		},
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
			setReport(null);
			const added =
				data && "addedRows" in data && Array.isArray(data.addedRows)
					? data.addedRows
					: [];
			setSyncedAddedRows(added);
			cloudreveCheck.mutate();
		},
	});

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
				if (report && report.addedRows.length > 0) {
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
		if (targets.vndbIds.length > 0) {
			setManualCategory("vndb");
			setManualIds(targets.vndbIds.join(", "));
		} else {
			setManualCategory("kungal");
			setManualIds(targets.kungalIds.join(", "));
		}
		manualSync.mutate(batches);
	};

	const busy = cloudreveSync.isPending || cloudreveCheck.isPending;

	return (
		<div className="flex flex-col gap-4">
			{/* 卡片 1：网盘目录同步与巡检 */}
			<Card>
				<CardHeader className="pb-3">
					<div className="flex flex-wrap gap-2 justify-between items-center">
						<CardTitle className="text-sm font-semibold">
							网盘目录同步与巡检
						</CardTitle>
						<div className="flex flex-wrap gap-2 items-center">
							<Button
								size="sm"
								onClick={() => cloudreveSync.mutate()}
								disabled={busy}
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
								disabled={busy}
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
					{status ? (
						<div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-7">
							<CompactStat label="发现目录" value={status.foldersFound} />
							<CompactStat label="新增" value={status.added} />
							<CompactStat label="更新" value={status.updated} />
							<CompactStat label="保留" value={status.kept} />
							<CompactStat label="删除" value={status.deleted} />
							<CompactStat
								label="耗时"
								value={`${(status.tookMs / 1000).toFixed(1)}s`}
							/>
							<CompactStat
								label="上次同步"
								value={formatShortTime(status.lastUpdate)}
							/>
						</div>
					) : (
						<EmptyState
							icon={FolderSyncIcon}
							title="尚未执行过 Cloudreve 文件同步"
							description="扫描网盘目录并补齐/修正文件路径记录"
							size="sm"
							action={
								<Button
									size="sm"
									variant="outline"
									onClick={() => cloudreveSync.mutate()}
									disabled={busy}
								>
									<PlayIcon className="size-4" />
									立即同步
								</Button>
							}
						/>
					)}

					{report ? (
						<CloudreveReport
							report={report}
							syncedAddedRows={syncedAddedRows}
							onSyncAddedGames={handleSyncAddedGames}
							isSyncingGames={manualSync.isPending}
						/>
					) : syncedAddedRows.length > 0 ? (
						<div className="pt-4 border-t border-border/50">
							<AddedGamesSection
								title="本次同步新增游戏"
								rows={syncedAddedRows}
								onSyncGames={handleSyncAddedGames}
								isSyncing={manualSync.isPending}
							/>
						</div>
					) : null}
				</CardContent>
			</Card>

			{/* 卡片 2：按 ID 精确抓取 */}
			<Card>
				<CardHeader className="pb-3">
					<CardTitle className="text-sm font-semibold">
						按 ID 精确抓取
					</CardTitle>
				</CardHeader>
				<CardContent className="flex flex-col gap-3">
					<p className="text-xs text-muted-foreground">
						仅写入不删除，多个 ID 用逗号分隔；VNDB 模式会同步拉取关联 Kungal
						信息（Kungal 优先，缺失回退 VNDB）。
					</p>
					<div className="flex flex-col gap-2 sm:flex-row sm:items-center">
						<div className="flex gap-1 shrink-0">
							{(["vndb", "kungal"] as const).map((category) => (
								<Button
									key={category}
									size="sm"
									variant={
										manualCategory === category ? "default" : "outline"
									}
									onClick={() => setManualCategory(category)}
								>
									{category === "vndb" ? "VNDB" : "Kungal"}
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
				</CardContent>
			</Card>
		</div>
	);
}

function CompactStat({
	label,
	value,
}: {
	label: string;
	value: string | number;
}) {
	return (
		<div className="flex flex-col gap-0.5 px-3 py-2 bg-muted/30 rounded-xl ring-1 ring-border/50 min-w-0">
			<span className="text-[11px] text-muted-foreground truncate">
				{label}
			</span>
			<span className="text-sm font-semibold tabular-nums truncate">
				{value}
			</span>
		</div>
	);
}

function ManualSyncReport({ result }: { result: ManualSyncResult }) {
	if (!("requested" in result)) {
		return (
			<p className="text-sm text-destructive">{result.message ?? "抓取失败"}</p>
		);
	}

	const found = result.requested.filter((r) => r.folders.length > 0);

	return (
		<div className="flex flex-col gap-2 pt-3 border-t border-border/50">
			<div className="flex flex-wrap gap-1.5">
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
						元数据告警：{result.metadataErrors.join("；")}
					</p>
				)}
			{result.notFound.length > 0 && (
				<p className="text-xs text-destructive">
					未找到对应目录（已跳过）：{result.notFound.join(", ")}
				</p>
			)}
			{result.invalid.length > 0 && (
				<p className="text-xs text-muted-foreground">
					无法识别：{result.invalid.join(", ")}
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
	if (vndbIds.length > 0) summaryParts.push(`VNDB ${vndbIds.length}`);
	if (kungalIds.length > 0) summaryParts.push(`Kungal ${kungalIds.length}`);

	return (
		<div className="flex flex-col gap-2">
			<div className="flex flex-wrap gap-2 justify-between items-center">
				<p className="text-sm font-medium">
					{title}
					{totalRecognized > 0 && (
						<span className="ml-2 text-xs font-normal text-muted-foreground">
							（已识别 {summaryParts.join(" · ")}）
						</span>
					)}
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
					{isSyncing ? "同步中…" : "一键同步新增"}
				</Button>
			</div>
			<div className="flex overflow-y-auto flex-col gap-1 p-3 max-h-40 font-mono text-xs bg-muted/40 rounded-xl ring-1 ring-border/60">
				{rows.map((row) => (
					<div key={row.displayId}>
						<span className="text-primary">{row.displayId}</span>{" "}
						{row.paths.join(" / ")}
					</div>
				))}
			</div>
		</div>
	);
}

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
		report.addedRows.length > 0 ? "Cloudreve 新增目录" : "本次同步新增游戏";
	const hasIssue =
		report.added > 0 ||
		report.updated > 0 ||
		report.deleted > 0 ||
		report.vnWithoutAlistb.samples.length > 0;

	return (
		<div className="flex flex-col gap-3 pt-4 border-t border-border/50">
			<div className="flex flex-wrap gap-1.5">
				<Badge variant="secondary">发现目录 {report.foldersFound}</Badge>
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
					<p className="text-xs font-medium text-muted-foreground">
						路径已变更（同步后自动修复）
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
					<p className="text-xs font-medium text-muted-foreground">
						条目身份收口（同步后合并为一条）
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
					<p className="text-xs font-medium text-destructive">
						唯一索引冲突（需先清理占用行）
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
					<p className="text-xs font-medium text-muted-foreground">
						网盘已删除目录（同步时移除记录）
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
					搜索缺失但路径仍存在 {report.staleAliveRows.length} 个（保留不动）：
					{report.staleAliveRows.map((row) => row.displayId).join(", ")}
				</p>
			)}

			{report.vnWithoutAlistb.samples.length > 0 && (
				<div className="flex flex-col gap-1">
					<p className="text-xs font-medium text-muted-foreground">
						有 VNDB 数据但无文件条目（共 {report.vnWithoutAlistb.total}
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
