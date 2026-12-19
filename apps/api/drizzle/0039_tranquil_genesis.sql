CREATE TABLE "galrc_chat_conversations" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"userId" varchar(255) NOT NULL,
	"title" varchar(120) DEFAULT '新对话' NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "galrc_chat_guest_quota" (
	"browserId" varchar(64) NOT NULL,
	"ipHash" varchar(64) NOT NULL,
	"used" integer DEFAULT 0 NOT NULL,
	"firstUsedAt" timestamp with time zone DEFAULT now() NOT NULL,
	"lastUsedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_galrc_chat_guest_quota" PRIMARY KEY("browserId","ipHash")
);
--> statement-breakpoint
CREATE TABLE "galrc_chat_messages" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"conversationId" varchar(64) NOT NULL,
	"seq" integer NOT NULL,
	"role" varchar(16) NOT NULL,
	"content" text DEFAULT '' NOT NULL,
	"model" varchar(64),
	"finishReason" varchar(16),
	"usage" jsonb,
	"sources" jsonb,
	"toolCalls" jsonb,
	"toolCallId" varchar(128),
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_galrc_chat_messages_role" CHECK ("galrc_chat_messages"."role" in ('user', 'assistant', 'tool')),
	CONSTRAINT "ck_galrc_chat_messages_finish_reason" CHECK ("galrc_chat_messages"."finishReason" is null or "galrc_chat_messages"."finishReason" in ('stop', 'length', 'aborted'))
);
--> statement-breakpoint
ALTER TABLE "galrc_chat_conversations" ADD CONSTRAINT "galrc_chat_conversations_userId_galrc_user_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."galrc_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "galrc_chat_messages" ADD CONSTRAINT "galrc_chat_messages_conversationId_galrc_chat_conversations_id_fk" FOREIGN KEY ("conversationId") REFERENCES "public"."galrc_chat_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_galrc_chat_conversations_user_updated" ON "galrc_chat_conversations" USING btree ("userId","updatedAt" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_galrc_chat_guest_quota_ip" ON "galrc_chat_guest_quota" USING btree ("ipHash","lastUsedAt");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_galrc_chat_messages_conversation_seq" ON "galrc_chat_messages" USING btree ("conversationId","seq");