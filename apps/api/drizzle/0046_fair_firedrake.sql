CREATE TABLE "vn_screenshots" (
	"vid" text NOT NULL,
	"id" text NOT NULL,
	"url" text NOT NULL,
	"width" integer,
	"height" integer,
	"thumbnail" text,
	"thumbnail_width" integer,
	"thumbnail_height" integer,
	"sexual" real,
	"violence" real,
	"votecount" integer,
	"sort_order" integer,
	"synced_at" timestamp with time zone,
	CONSTRAINT "vn_screenshots_vid_id_pk" PRIMARY KEY("vid","id")
);
--> statement-breakpoint
ALTER TABLE "galrc_kungal_works" ADD COLUMN "screenshots" jsonb;--> statement-breakpoint
CREATE INDEX "idx_vn_screenshots_vid" ON "vn_screenshots" USING btree ("vid","sort_order");