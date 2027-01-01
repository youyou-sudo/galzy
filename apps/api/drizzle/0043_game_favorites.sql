-- 0043：新增游戏条目收藏表（galrc_game_favorites），支持用户在游戏详情页收藏并在个人中心查看。
-- 幂等约定（docs/migration-journal.md）：DDL 带 IF NOT EXISTS，重放不中止整批迁移。
CREATE TABLE IF NOT EXISTS "galrc_game_favorites" (
	"id" serial PRIMARY KEY NOT NULL,
	"gameId" varchar(128) NOT NULL,
	"userId" varchar(255) NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_galrc_game_favorites_game_id" ON "galrc_game_favorites" USING btree ("gameId");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_galrc_game_favorites_user_created" ON "galrc_game_favorites" USING btree ("userId","createdAt");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "idx_galrc_game_favorites_unique" ON "galrc_game_favorites" USING btree ("gameId","userId");
