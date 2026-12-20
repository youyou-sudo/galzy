CREATE TABLE "galrc_chat_usage" (
	"id" serial PRIMARY KEY NOT NULL,
	"userId" varchar(255),
	"guestKeyHash" varchar(64),
	"conversationId" varchar(64),
	"model" varchar(128) DEFAULT '' NOT NULL,
	"promptTokens" integer,
	"completionTokens" integer,
	"totalTokens" integer,
	"finishReason" varchar(16) NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_galrc_chat_usage_finish_reason" CHECK ("galrc_chat_usage"."finishReason" in ('stop', 'length', 'aborted', 'error'))
);
--> statement-breakpoint
ALTER TABLE "galrc_chat_usage" ADD CONSTRAINT "galrc_chat_usage_userId_galrc_user_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."galrc_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "galrc_chat_usage" ADD CONSTRAINT "galrc_chat_usage_conversationId_galrc_chat_conversations_id_fk" FOREIGN KEY ("conversationId") REFERENCES "public"."galrc_chat_conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_galrc_chat_usage_created" ON "galrc_chat_usage" USING btree ("createdAt");--> statement-breakpoint
CREATE INDEX "idx_galrc_chat_usage_user_created" ON "galrc_chat_usage" USING btree ("userId","createdAt");