export type ChatSourceItem = {
	id: string;
	titles_obj: Array<{ lang?: string | null; title?: string | null }>;
	olang: string | null;
	coverUrl: string | null;
	rating: number | null;
	releasedFirst: string | null;
	updatedAt?: string | null;
	url: string;
};

export type ChatToolStep = {
	id?: string;
	tool?: string;
	label?: string;
	query?: string;
	index?: string;
};

export type ChatTagRankingItem = {
	rank: number;
	id: string;
	name: string;
	views: number;
};

export type ChatTagRankingWidget = {
	kind: "tag_ranking";
	title: string;
	period: "week" | "month" | "all";
	periodLabel: string;
	items: ChatTagRankingItem[];
};

export type ChatDownloadFileItem = {
	hash: string;
	name: string;
	path: string;
	size: number;
	sizeText: string;
	relativePath?: string;
};

export type ChatDownloadGameGroup = {
	gameId: string;
	title: string;
	url: string;
	coverUrl?: string | null;
	files: ChatDownloadFileItem[];
};

export type ChatDownloadWidget = {
	kind: "game_downloads";
	title: string;
	games: ChatDownloadGameGroup[];
};

export type ChatWidget = ChatTagRankingWidget | ChatDownloadWidget;

export type ChatMessage = {
	role: "user" | "assistant" | "tool";
	content: string;
	tool_calls?: unknown[];
	tool_call_id?: string | null;
};

export type ChatErrorInfo = {
	code: string;
	message: string;
	retryable: boolean;
	requestId?: string;
};

export type ChatEvent =
	| {
			type: "status";
			stage: "searching" | "compressing";
			query?: string;
			index?: string;
			label?: string;
			stepId?: string;
	  }
	| { type: "sources"; callId: string; query?: string; items: ChatSourceItem[] }
	| { type: "widget"; widget: ChatWidget }
	| { type: "delta"; text: string }
	| {
			type: "done";
			reason: "stop" | "length";
			nextHistory: ChatMessage[];
			steps?: ChatToolStep[];
			usage?: { promptTokens: number; completionTokens: number };
			elapsedMs: number;
			compressed?: boolean;
			guestQuota?: { limit: number; used: number; remaining: number };
	  }
	| (ChatErrorInfo & { type: "error" });

export type AssistantStatus =
	| "submitting"
	| "searching"
	| "streaming"
	| "done"
	| "stopped"
	| "error"
	| "no_results";

export type UserDisplayItem = {
	id: string;
	role: "user";
	content: string;
};

export type AssistantDisplayItem = {
	id: string;
	role: "assistant";
	status: AssistantStatus;
	text: string;
	statusLines: ChatToolStep[];
	sources: ChatSourceItem[];
	tagRanking?: ChatTagRankingWidget | null;
	downloads?: ChatDownloadWidget | null;
	error?: ChatErrorInfo;
};

export type DisplayItem = UserDisplayItem | AssistantDisplayItem;
