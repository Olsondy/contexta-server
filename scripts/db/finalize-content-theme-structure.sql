-- ADR 0091 existing-database cutover, invoked only by finalize-content-themes.ts.
-- The caller archives and verifies registration evidence and locks writers first.
-- No baseline replay, content rewriting, or migration-ledger change.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM wordbooks WHERE theme_id IS NULL)
    OR EXISTS (SELECT 1 FROM word_revisions
      WHERE theme_id IS NULL OR theme_scope_revision_id IS NULL OR creation_method IS NULL)
    OR EXISTS (SELECT 1 FROM generation_batch_purposes
      WHERE theme_id IS NULL OR theme_scope_revision_id IS NULL) THEN
    RAISE EXCEPTION 'Unresolved content ownership blocks cutover';
  END IF;
  IF EXISTS (SELECT 1 FROM background_jobs WHERE status IN ('pending', 'running'))
    OR EXISTS (SELECT 1 FROM generation_runs WHERE status IN ('pending', 'running'))
    OR EXISTS (SELECT 1 FROM tts_jobs WHERE status IN ('pending', 'running')) THEN
    RAISE EXCEPTION 'Drain active work before cutover';
  END IF;
  IF EXISTS (
    SELECT 1 FROM generation_runs r
    LEFT JOIN generation_batch_purposes g ON g.id=r.batch_purpose_id
    WHERE r.input_snapshot#>'{scheme,theme}' IS NULL
      AND ((SELECT count(*) FROM audit_logs a
        WHERE a.action='generation_batch_purpose.ownership_migrated'
          AND a.target_type='generation_batch_purpose' AND a.target_id=g.id::text) <> 1
      OR (SELECT count(*) FROM audit_logs a
        WHERE a.action='generation_batch_purpose.ownership_migrated'
          AND a.target_type='generation_batch_purpose' AND a.target_id=g.id::text
          AND a.metadata->>'approvedSchemeId'=r.approved_generation_scheme_id::text
          AND a.metadata->>'purposeId'=g.purpose_id::text
          AND a.metadata->>'wordbookId'=g.wordbook_id::text
          AND a.metadata#>>'{after,themeId}'=g.theme_id::text
          AND a.metadata#>>'{after,themeScopeRevisionId}'=g.theme_scope_revision_id::text) <> 1)
  ) THEN
    RAISE EXCEPTION 'Unresolved legacy task mapping blocks cutover';
  END IF;
END $$;

-- Step 2: the old source is registration history, not content ownership.
ALTER TABLE words DROP COLUMN IF EXISTS source_id;

-- Step 3: replace temporary INSERT guards with the final baseline constraints.
ALTER TABLE wordbooks ALTER COLUMN theme_id SET NOT NULL;
ALTER TABLE word_revisions ALTER COLUMN theme_id SET NOT NULL;
ALTER TABLE word_revisions ALTER COLUMN theme_scope_revision_id SET NOT NULL;
ALTER TABLE word_revisions ALTER COLUMN creation_method SET NOT NULL;
ALTER TABLE generation_batch_purposes ALTER COLUMN theme_id SET NOT NULL;
ALTER TABLE generation_batch_purposes ALTER COLUMN theme_scope_revision_id SET NOT NULL;
DROP TRIGGER IF EXISTS wordbooks_require_new_scope ON wordbooks;
DROP TRIGGER IF EXISTS word_revisions_require_new_scope ON word_revisions;
DROP TRIGGER IF EXISTS generation_batch_purposes_require_new_scope ON generation_batch_purposes;
DROP FUNCTION IF EXISTS require_new_content_scope();
