DROP INDEX "word_revisions_word_revision_idx";--> statement-breakpoint
DROP INDEX "word_revisions_content_scope_idx";--> statement-breakpoint
-- ADR 0093: renumber existing revisions so each (word, purpose, theme) scope counts from 1,
-- keeping the original order inside the scope.
UPDATE "word_revisions" AS "revision"
SET "revision_number" = "numbered"."scope_number"
FROM (
  SELECT
    "id",
    row_number() OVER (
      PARTITION BY "word_id", "purpose_id", "theme_id"
      ORDER BY "revision_number", "created_at", "id"
    ) AS "scope_number"
  FROM "word_revisions"
) AS "numbered"
WHERE "revision"."id" = "numbered"."id"
  AND "revision"."revision_number" <> "numbered"."scope_number";--> statement-breakpoint
-- Bulk TTS export items keep a copy of the number used for their audio folder names.
UPDATE "tts_bulk_export_items" AS "item"
SET "revision_number" = "revision"."revision_number"
FROM "word_revisions" AS "revision"
WHERE "item"."word_revision_id" = "revision"."id"
  AND "item"."revision_number" <> "revision"."revision_number";--> statement-breakpoint
CREATE UNIQUE INDEX "word_revisions_content_scope_idx" ON "word_revisions" USING btree ("word_id","purpose_id","theme_id","revision_number");
