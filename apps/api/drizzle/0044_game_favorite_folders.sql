-- 0044：新增游戏收藏夹表（galrc_game_favorite_folders），并让 galrc_game_favorites 支持同一游戏加入多个收藏夹。
-- 幂等约定（docs/migration-journal.md）：DDL 带 IF NOT EXISTS，重放不中止整批迁移。
CREATE TABLE IF NOT EXISTS "galrc_game_favorite_folders" (
	"id" serial PRIMARY KEY NOT NULL,
	"userId" varchar(255) NOT NULL,
	"name" varchar(100) NOT NULL,
	"isDefault" boolean DEFAULT false NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_galrc_game_favorite_folders_user_id" ON "galrc_game_favorite_folders" USING btree ("userId");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "idx_galrc_game_favorite_folders_user_name" ON "galrc_game_favorite_folders" USING btree ("userId","name");
--> statement-breakpoint
ALTER TABLE "galrc_game_favorites" ADD COLUMN IF NOT EXISTS "folderId" integer;
--> statement-breakpoint
INSERT INTO "galrc_game_favorite_folders" ("userId", "name", "isDefault")
SELECT DISTINCT f."userId", '默认收藏夹', true
FROM "galrc_game_favorites" f
WHERE NOT EXISTS (
	SELECT 1 FROM "galrc_game_favorite_folders" ff
	WHERE ff."userId" = f."userId" AND ff."isDefault" = true
)
ON CONFLICT ("userId", "name") DO NOTHING;
--> statement-breakpoint
UPDATE "galrc_game_favorites" f
SET "folderId" = (
	SELECT ff."id" FROM "galrc_game_favorite_folders" ff
	WHERE ff."userId" = f."userId"
	ORDER BY ff."isDefault" DESC, ff."id" ASC
	LIMIT 1
)
WHERE f."folderId" IS NULL;
--> statement-breakpoint
ALTER TABLE "galrc_game_favorites" ALTER COLUMN "folderId" SET NOT NULL;
--> statement-breakpoint
DO $$
BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint WHERE conname = 'galrc_game_favorites_folderId_fkey'
	) THEN
		ALTER TABLE "galrc_game_favorites"
		ADD CONSTRAINT "galrc_game_favorites_folderId_fkey"
		FOREIGN KEY ("folderId") REFERENCES "galrc_game_favorite_folders"("id") ON DELETE CASCADE;
	END IF;
END $$;
--> statement-breakpoint
DROP INDEX IF EXISTS "idx_galrc_game_favorites_unique";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "idx_galrc_game_favorites_unique" ON "galrc_game_favorites" USING btree ("gameId","userId","folderId");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_galrc_game_favorites_folder_created" ON "galrc_game_favorites" USING btree ("folderId","createdAt");
