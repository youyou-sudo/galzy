import type { QueryClient } from "@tanstack/react-query";
import type { ChatMessage } from "./chat-history-store";
import type { ConversationMeta } from "./chat-sidebar";
import type { DisplayItem } from "./chat-types";

export type CachedConversationData = {
	conversation?: ConversationMeta;
	items: DisplayItem[];
	history: ChatMessage[];
	questionByAssistant: Array<[string, string]>;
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
