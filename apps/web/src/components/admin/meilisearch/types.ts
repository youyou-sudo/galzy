/** 索引类型 */
export type IndexType = "game" | "tag" | "producer";

// ─── Meilisearch Stats ────────────────────────────────────────

export interface MeiliIndexInfo {
	numberOfDocuments: number;
	isIndexing: boolean;
	fieldDistribution: Record<string, number>;
}

export interface MeiliStats {
	databaseSize: number;
	lastUpdate: string | null;
	indexes: Record<string, MeiliIndexInfo>;
}

// ─── Embedders ────────────────────────────────────────────────

/** 后端 getEmbedders 归一化后的扁平形状（与表单字段一一对应） */
export interface EmbedderConfig {
	source: string;
	url: string;
	/** 后端不回显密钥，恒为空串 */
	apiKey: string;
	/** 是否已保存过密钥（留空保存将沿用旧密钥） */
	hasApiKey: boolean;
	model: string;
	documentTemplateMaxBytes?: number;
	documentTemplate: string;
}

export interface EmbeddersResponse {
	default?: EmbedderConfig;
	[embedderName: string]: EmbedderConfig | undefined;
}

// ─── Index Rebuild Progress ──────────────────────────────────

export interface MeiliLogEntry {
	time: string;
	level: "info" | "success" | "error";
	message: string;
}

export interface MeiliProgress {
	status: "idle" | "running" | "completed" | "failed";
	type: "game" | "tag" | "producer" | null;
	startedAt: string | null;
	completedAt: string | null;
	totalPages: number;
	processedPages: number;
	errors: number;
	logs: MeiliLogEntry[];
	lastUpdated: string;
}
