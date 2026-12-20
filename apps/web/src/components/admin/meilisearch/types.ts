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

// ─── 大模型模型配置 ────────────────────────────────────────

/** 保存后推送 Meilisearch 的结果（失败时 DB 值仍保留，页面展示原因）。 */
export interface ChatAiSettingsSync {
	ok: boolean;
	/** 汇总文本（issues 拼接） */
	error?: string;
	/** 逐条可定位的原因（如「Meilisearch 未启用 chatCompletions（feature_not_enabled）」） */
	issues?: string[];
}

/** GET /chat/settings 的视图：永不包含明文 apiKey，只回 hasApiKey。 */
export interface ChatAiSettingsData {
	enabled: boolean;
	apiBase: string;
	chatModel: string;
	embeddingModel: string;
	hasApiKey: boolean;
	/** false = 当前显示的是环境变量回落值（DB 尚无配置行） */
	configured: boolean;
	updatedAt: string | null;
	/** 仅 PUT 响应带有 */
	sync?: ChatAiSettingsSync;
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
