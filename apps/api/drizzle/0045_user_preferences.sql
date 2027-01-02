-- 0045：新增用户个性设置表（galrc_user_preferences），存储账户级 R18 开关等偏好。
-- 幂等约定（docs/migration-journal.md）：DDL 带 IF NOT EXISTS，重放不中止整批迁移。
CREATE TABLE IF NOT EXISTS "galrc_user_preferences" (
	"userId" text PRIMARY KEY NOT NULL REFERENCES "galrc_user"("id") ON DELETE CASCADE,
	"showR18" boolean DEFAULT false NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now()
);
