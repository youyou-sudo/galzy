export type ChatSourceItem = {
	id: string;
	titles_obj: Array<{ lang?: string | null; title?: string | null }>;
	olang: string | null;
	coverUrl: string | null;
	rating: number | null;
	releasedFirst: string | null;
	url: string;
};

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
	| { type: "status"; stage: "searching"; query?: string; index?: string }
	| { type: "sources"; callId: string; query?: string; items: ChatSourceItem[] }
	| { type: "delta"; text: string }
	| {
			type: "done";
			reason: "stop" | "length";
			nextHistory: ChatMessage[];
			usage?: { promptTokens: number; completionTokens: number };
			elapsedMs: number;
			guestQuota?: { limit: number; used: number; remaining: number };
	  }
	| ChatErrorInfo & { type: "error" };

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
	statusLines: Array<{ query?: string; index?: string }>;
	sources: ChatSourceItem[];
	error?: ChatErrorInfo;
};

export type DisplayItem = UserDisplayItem | AssistantDisplayItem;
