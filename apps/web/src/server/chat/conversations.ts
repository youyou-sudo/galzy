import { bffFn } from "@web/lib/bff/fn";
import type * as impl from "./../impl/chat/conversations";

export const chatListConversations = bffFn<typeof impl.chatListConversations>(
	"chat.conversations.chatListConversations",
);
export const chatCreateConversation = bffFn<
	typeof impl.chatCreateConversation
>("chat.conversations.chatCreateConversation");
export const chatGetConversation = bffFn<typeof impl.chatGetConversation>(
	"chat.conversations.chatGetConversation",
);
export const chatRenameConversation = bffFn<typeof impl.chatRenameConversation>(
	"chat.conversations.chatRenameConversation",
);
export const chatDeleteConversation = bffFn<typeof impl.chatDeleteConversation>(
	"chat.conversations.chatDeleteConversation",
);

export type * from "./../impl/chat/conversations";
