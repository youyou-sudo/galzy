import type { StatusTone } from "@web/components/admin/admin-table";
import type {
	checkCloudreveFiles,
	getCloudreveSyncStatus,
	getSyncProgress,
	manualCloudreveSync,
} from "@web/server/admin/vndb-sync";
import type { getKungalSyncProgress } from "@web/server/admin/kungal-sync";
import type { LucideIcon } from "lucide-react";
import {
	CheckCircleIcon,
	Clock3Icon,
	Loader2Icon,
	XCircleIcon,
} from "lucide-react";

// ─── 通用类型 ─────────────────────────────────────────────────

export type SyncTab = "kungal" | "vndb" | "cloudreve";

export type SyncDisplayStatus =
	| "idle"
	| "queued"
	| "running"
	| "completed"
	| "failed";

export type KungalSyncType = "full" | "delta" | "characters" | "walkthroughs";
export type VndbSyncType = "full" | "delta" | "producers";

export type KungalProgressData = NonNullable<
	Awaited<ReturnType<typeof getKungalSyncProgress>>
>;

export type VndbProgressData = NonNullable<
	Awaited<ReturnType<typeof getSyncProgress>>
>;

export type CloudreveStatusData = NonNullable<
	Awaited<ReturnType<typeof getCloudreveSyncStatus>>
> & { syncing?: boolean };

export type CloudreveCheckResult = NonNullable<
	Awaited<ReturnType<typeof checkCloudreveFiles>>
>;

export type ManualSyncResult = NonNullable<
	Awaited<ReturnType<typeof manualCloudreveSync>>
>;

export type ManualSyncSuccessResult = Extract<
	ManualSyncResult,
	{ requested: unknown }
>;

export type AddedGameRow = {
	displayId: string;
	paths: string[];
};

export type ManualSyncBatch = {
	category: "vndb" | "kungal";
	ids: string;
};

export type SyncLogEntry = {
	time: string;
	level: "info" | "error" | "success";
	message: string;
};

// ─── 轮询节奏 ─────────────────────────────────────────────────

export const RUNNING_POLL_MS = 2000;
export const IDLE_POLL_MS = 15000;
export const BOOST_POLL_WINDOW_MS = 60_000;
export const MANUAL_SYNC_BATCH_SIZE = 50;

// ─── 状态与标签映射 ───────────────────────────────────────────

export const SYNC_STATUS_CONFIG: Record<
	SyncDisplayStatus,
	{
		label: string;
		tone: StatusTone;
		icon: LucideIcon;
		spin?: boolean;
	}
> = {
	idle: { label: "空闲", tone: "neutral", icon: Clock3Icon },
	queued: { label: "已入队", tone: "info", icon: Clock3Icon },
	running: { label: "运行中", tone: "info", icon: Loader2Icon, spin: true },
	completed: { label: "已完成", tone: "success", icon: CheckCircleIcon },
	failed: { label: "失败", tone: "destructive", icon: XCircleIcon },
};

/** Kungal 阶段文案：与 API 侧 KungalSyncProgress['stage'] 一一对应。 */
export const KUNGAL_STAGE_LABELS: Record<string, string> = {
	resolve: "解析作品锚点",
	works: "同步作品",
	characters: "同步角色",
	walkthroughs: "同步攻略",
	cache: "刷新索引与 CDN",
};

/** Kungal 任务类型文案：与队列里的 kungal-* 任务类型对齐。 */
export const KUNGAL_TYPE_LABELS: Record<string, string> = {
	full: "全量同步",
	delta: "增量同步",
	characters: "角色同步",
	walkthroughs: "攻略同步",
};

/** VNDB 阶段文案：与 API 侧 SyncProgress['stage'] 一一对应。 */
export const VNDB_STAGE_LABELS: Record<string, string> = {
	vn: "同步 VN 数据",
	tags: "同步标签",
	releases: "同步发行版",
	producers: "同步开发者",
	cache: "清理缓存",
};

/** VNDB 任务类型文案：与队列里的 vndb-* 任务类型对齐。 */
export const VNDB_TYPE_LABELS: Record<string, string> = {
	full: "全量同步",
	delta: "增量同步",
	producers: "开发者同步",
};

export function kungalStageLabel(
	stage: string | null | undefined,
): string | null {
	if (!stage) return null;
	return KUNGAL_STAGE_LABELS[stage] ?? stage;
}

export function kungalTypeLabel(
	type: string | null | undefined,
): string | null {
	if (!type) return null;
	return KUNGAL_TYPE_LABELS[type] ?? type;
}

export function vndbStageLabel(
	stage: string | null | undefined,
): string | null {
	if (!stage) return null;
	return VNDB_STAGE_LABELS[stage] ?? stage;
}

export function vndbTypeLabel(type: string | null | undefined): string | null {
	if (!type) return null;
	return VNDB_TYPE_LABELS[type] ?? type;
}

// ─── 进度与格式化 ─────────────────────────────────────────────

/** Kungal 进度百分比：以作品条数为主；已完成恒 100，未开始恒 0。 */
export function kungalProgressPercent(
	progress:
		| {
				status: string;
				totalItems: number;
				processedItems: number;
		  }
		| null
		| undefined,
): number {
	if (!progress) return 0;
	if (progress.status === "completed") return 100;
	if (!progress.totalItems) return 0;
	return Math.min(
		100,
		Math.round((progress.processedItems / progress.totalItems) * 100),
	);
}

/** VNDB 进度百分比：当前阶段有总数时优先按阶段算，否则按主项算。 */
export function vndbProgressPercent(
	progress:
		| {
				status: string;
				stageTotal: number;
				stageProcessed: number;
				totalItems: number;
				processedItems: number;
		  }
		| null
		| undefined,
): number {
	if (!progress) return 0;
	if (progress.status === "completed") return 100;
	if (progress.stageTotal > 0) {
		return Math.min(
			100,
			Math.round((progress.stageProcessed / progress.stageTotal) * 100),
		);
	}
	if (progress.totalItems > 0) {
		return Math.min(
			100,
			Math.round((progress.processedItems / progress.totalItems) * 100),
		);
	}
	return 0;
}

export function formatShortTime(
	value: string | number | null | undefined,
): string {
	if (!value) return "—";
	const date = typeof value === "number" ? new Date(value) : new Date(value);
	if (Number.isNaN(date.getTime())) return "—";
	return date.toLocaleString("zh-CN", {
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		hour12: false,
	});
}

export function formatClockTime(
	value: string | number | null | undefined,
): string {
	if (!value) return "—";
	const date = typeof value === "number" ? new Date(value) : new Date(value);
	if (Number.isNaN(date.getTime())) return "—";
	return date.toLocaleTimeString("zh-CN", {
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		hour12: false,
	});
}

export function describeError(error: unknown): string {
	if (error instanceof Error) return error.message;
	if (typeof error === "string") return error;
	return "未知错误";
}

// ─── Cloudreve 新增条目解析与批处理 ───────────────────────────

/** 从新增游戏列表中自动识别并分组 VNDB / Kungal ID */
export function parseAddedRowTargets(rows: AddedGameRow[]): {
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

export function buildManualSyncBatches(targets: {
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

export function mergeManualSyncResults(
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
