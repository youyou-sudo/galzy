import { bffFn } from "@web/lib/bff/fn";
import type * as impl from "./../impl/admin/chat";

export const adminGetChatUsageSeries = bffFn<
	typeof impl.adminGetChatUsageSeries
>("admin.chat.adminGetChatUsageSeries");
export const adminGetChatUsageUsers = bffFn<typeof impl.adminGetChatUsageUsers>(
	"admin.chat.adminGetChatUsageUsers",
);

export type * from "./../impl/admin/chat";
