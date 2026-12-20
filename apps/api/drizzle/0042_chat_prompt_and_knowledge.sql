-- 0042：AI 问答配置新增自定义系统提示词（system_prompt）与站点资料/补充知识（site_knowledge）。
--
-- system_prompt 为空串时运行期使用内置默认提示词；site_knowledge 非空时自动追加到系统提示词末尾，
-- 方便管理员在后台维护站点解压码、下载说明、常见 FAQ 等常驻资料。
-- 幂等约定（docs/migration-journal.md）：DDL 带 IF NOT EXISTS，重放不中止整批迁移。
ALTER TABLE "galrc_ai_chat_settings"
	ADD COLUMN IF NOT EXISTS "system_prompt" text DEFAULT '' NOT NULL;
ALTER TABLE "galrc_ai_chat_settings"
	ADD COLUMN IF NOT EXISTS "site_knowledge" text DEFAULT '' NOT NULL;
