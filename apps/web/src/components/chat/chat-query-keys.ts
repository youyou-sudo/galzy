import type { QueryClient } from "@tanstack/react-query";
import type { ConversationMeta } from "./chat-sidebar";
import type { ChatMessage, DisplayItem } from "./chat-types";

export type CachedConversationData = {
	conversation?: ConversationMeta;
	items: DisplayItem[];
	history: ChatMessage[];
	questionByAssistant: Array<[string, string]>;
};

export type ConversationScrollAnchor = {
	scrollTop: number;
	atBottom: boolean;
};

export const CHAT_LIST_STALE_TIME = 60_000;
export const CHAT_CONVERSATION_STALE_TIME = 5 * 60_000;
export const CHAT_CACHE_GC_TIME = 30 * 60_000;

export const chatQueryKeys = {
	all: ["chat"] as const,
	user: (userId: string) => ["chat", userId] as const,
	conversations: (userId: string) => ["chat", userId, "conversations"] as const,
	conversation: (userId: string, id: string) =>
		["chat", userId, "conversation", id] as const,
	scrollAnchor: (scope: string, id: string) =>
		["chat", scope, "scroll-anchor", id] as const,
};

export function getCachedConversations(
	queryClient: QueryClient | undefined,
	userId: string | null | undefined,
): ConversationMeta[] | null {
	if (!queryClient || !userId) return null;
	return (
		queryClient.getQueryData<ConversationMeta[]>(
			chatQueryKeys.conversations(userId),
		) ?? null
	);
}

export function setCachedConversations(
	queryClient: QueryClient | undefined,
	userId: string | null | undefined,
	list: ConversationMeta[],
): void {
	if (!queryClient || !userId) return;
	queryClient.setQueryData<ConversationMeta[]>(
		chatQueryKeys.conversations(userId),
		list,
	);
}

export function getCachedConversation(
	queryClient: QueryClient | undefined,
	userId: string | null | undefined,
	conversationId: string | null | undefined,
): CachedConversationData | null {
	if (!queryClient || !userId || !conversationId) return null;
	return (
		queryClient.getQueryData<CachedConversationData>(
			chatQueryKeys.conversation(userId, conversationId),
		) ?? null
	);
}

export function setCachedConversation(
	queryClient: QueryClient | undefined,
	userId: string | null | undefined,
	conversationId: string | null | undefined,
	data: CachedConversationData,
): void {
	if (!queryClient || !userId || !conversationId) return;
	queryClient.setQueryData<CachedConversationData>(
		chatQueryKeys.conversation(userId, conversationId),
		data,
	);
}

export function getCachedScrollAnchor(
	queryClient: QueryClient | undefined,
	scope: string | null | undefined,
	conversationId: string | null | undefined,
): ConversationScrollAnchor | null {
	if (!queryClient || !scope || !conversationId) return null;
	return (
		queryClient.getQueryData<ConversationScrollAnchor>(
			chatQueryKeys.scrollAnchor(scope, conversationId),
		) ?? null
	);
}

export function setCachedScrollAnchor(
	queryClient: QueryClient | undefined,
	scope: string | null | undefined,
	conversationId: string | null | undefined,
	anchor: ConversationScrollAnchor,
): void {
	if (!queryClient || !scope || !conversationId) return;
	queryClient.setQueryData<ConversationScrollAnchor>(
		chatQueryKeys.scrollAnchor(scope, conversationId),
		anchor,
	);
}

export function removeCachedConversation(
	queryClient: QueryClient | undefined,
	userId: string | null | undefined,
	conversationId: string | null | undefined,
): void {
	if (!queryClient || !userId || !conversationId) return;
	queryClient.removeQueries({
		queryKey: chatQueryKeys.conversation(userId, conversationId),
		exact: true,
	});
	queryClient.removeQueries({
		queryKey: chatQueryKeys.scrollAnchor(userId, conversationId),
		exact: true,
	});
}

export function clearUserChatQueries(
	queryClient: QueryClient | undefined,
	userId: string | null | undefined,
): void {
	if (!queryClient || !userId) return;
	queryClient.removeQueries({
		queryKey: chatQueryKeys.user(userId),
	});
}
