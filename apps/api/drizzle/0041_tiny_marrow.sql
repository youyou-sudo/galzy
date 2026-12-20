-- 0041：Chat / Meilisearch 用的大模型 API 配置入库（单行表，id 恒为 1）。
--
-- 把 baseUrl / apiKey / chat_model / embedding_model 从环境变量搬到数据库，后台
-- 「Meilisearch 管理 → 模型配置」tab（GET/PUT /chat/admin/settings）可读可改，保存后
-- 由 API 推送 Meilisearch（workspace 设置与 default embedder）。空列 = 未配置，运行期
-- 回落环境变量。api_key 可为 NULL（三态保存：不传=保留、空串=清空、非空=覆盖）。
-- updated_at 每次保存更新；enabled 是聊天总开关（行存在时不回落 env）。
-- 幂等约定（docs/migration-journal.md）：DDL 带 IF NOT EXISTS，重放不中止整批迁移。
CREATE TABLE IF NOT EXISTS "galrc_ai_chat_settings" (
	"id" integer PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"api_base" text DEFAULT '' NOT NULL,
	"api_key" text,
	"chat_model" varchar(128) DEFAULT '' NOT NULL,
	"embedding_model" varchar(128) DEFAULT '' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
