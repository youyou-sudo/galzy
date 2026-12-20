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

/** 同步/比对结果（失败时 DB 值仍保留，页面展示 issues 原因）。 */
export interface ChatAiSettingsSync {
	ok: boolean;
	/** 逐条可定位的原因（如「Meilisearch 不可达：…」「workspace.baseUrl 与保存值不一致」） */
	issues: string[];
}

/** GET /chat/settings 的视图：永不包含明文 apiKey，只回 hasApiKey。 */
export interface ChatAiSettingsData {
	enabled: boolean;
	apiBase: string;
	chatModel: string;
	/** 后台自定义系统提示词（为空时使用系统内置默认提示词） */
	systemPrompt: string;
	/** 后台维护的站点资料与补充知识（如解压码、下载说明等） */
	siteKnowledge: string;
	/** 系统内置默认系统提示词（供后台查看或一键填入） */
	defaultSystemPrompt?: string;
	hasApiKey: boolean;
	/** false = 当前显示的是环境变量回落值（DB 尚无配置行） */
	configured: boolean;
	updatedAt: string | null;
	/** GET 与 PUT 均返回：配置完整性检查结果 */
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
