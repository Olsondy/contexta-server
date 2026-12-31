import { sql } from 'drizzle-orm'
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import type { RecipeTtsCapability } from '@/modules/content/generation/tts-capabilities'
import type { AudioPackageScopeSnapshot } from '@/modules/content/tts/audio-package-scope'
import type { TtsExecutionSnapshot } from '@/modules/content/tts/contracts'
import type { TtsBulkExportScope } from '@/modules/content/tts/export-contracts'
import { adminUsers } from './auth'
import { wordbooks, wordRevisions, words } from './content'
import { generationRuns } from './generation'
import { jobStatus } from './system'
import { ttsProviderVersions, ttsVoiceVersions } from './tts-governance'

export const audioAssets = pgTable(
  'audio_assets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storageBackend: text('storage_backend').notNull(),
    bucketRole: text('bucket_role').notNull(),
    objectKey: text('object_key').notNull(),
    sha256: text('sha256').notNull(),
    mimeType: text('mime_type').notNull(),
    byteSize: integer('byte_size').notNull(),
    durationMs: integer('duration_ms').notNull(),
    sourceType: text('source_type').notNull(),
    sourceRefId: uuid('source_ref_id').notNull(),
    providerCode: text('provider_code'),
    voiceCode: text('voice_code'),
    objectDeletedAt: timestamp('object_deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('audio_assets_storage_object_idx')
      .on(table.storageBackend, table.objectKey)
      .where(sql`${table.objectDeletedAt} is null`),
    uniqueIndex('audio_assets_sha256_mime_idx')
      .on(table.sha256, table.mimeType)
      .where(sql`${table.objectDeletedAt} is null`),
    index('audio_assets_source_idx').on(table.sourceType, table.sourceRefId),
    check('audio_assets_sha256_shape', sql`${table.sha256} ~ '^[a-f0-9]{64}$'`),
    check('audio_assets_byte_size_positive', sql`${table.byteSize} > 0`),
    check('audio_assets_duration_positive', sql`${table.durationMs} > 0`),
    check('audio_assets_bucket_role', sql`${table.bucketRole} in ('media', 'transfer')`),
    check(
      'audio_assets_source_type',
      sql`${table.sourceType} in ('tts_generation', 'external_import')`,
    ),
  ],
)

export const audioPlaybackRateLimits = pgTable(
  'audio_playback_rate_limits',
  {
    scope: text('scope').notNull(),
    subjectDigest: text('subject_digest').notNull(),
    windowStartedAt: timestamp('window_started_at', { withTimezone: true }).notNull(),
    requestCount: integer('request_count').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.scope, table.subjectDigest] }),
    index('audio_playback_rate_limits_updated_idx').on(table.updatedAt),
    check(
      'audio_playback_rate_limits_scope',
      sql`${table.scope} in ('account', 'client_session', 'network')`,
    ),
    check(
      'audio_playback_rate_limits_digest_shape',
      sql`${table.subjectDigest} ~ '^[a-f0-9]{64}$'`,
    ),
    check('audio_playback_rate_limits_count_positive', sql`${table.requestCount} > 0`),
  ],
)

/**
 * One bulk audio operation (a single click), however many jobs it is split into. Jobs of a batch
 * and their retries show as one task in the task center (#273).
 */
export const ttsJobBatches = pgTable(
  'tts_job_batches',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    /** `wordbook`: every member of the wordbook; `selection`: chosen words or members. */
    scope: text('scope').notNull(),
    wordbookId: uuid('wordbook_id').references(() => wordbooks.id),
    mode: text('mode').notNull(),
    /** Kinds of audio a replacement covers; null covers every kind. */
    slotKeys: text('slot_keys').array(),
    revisionCount: integer('revision_count').notNull(),
    requestedByAdminUserId: text('requested_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('tts_job_batches_wordbook_idx').on(table.wordbookId),
    check('tts_job_batches_scope', sql`${table.scope} in ('wordbook', 'selection')`),
    check(
      'tts_job_batches_wordbook_scope',
      sql`${table.scope} = 'selection' or ${table.wordbookId} is not null`,
    ),
    check('tts_job_batches_mode', sql`${table.mode} in ('fill_missing', 'replace')`),
    check(
      'tts_job_batches_slot_keys',
      sql`${table.slotKeys} is null or (${table.mode} = 'replace' and cardinality(${table.slotKeys}) > 0)`,
    ),
    check('tts_job_batches_revision_count_positive', sql`${table.revisionCount} > 0`),
  ],
)

export const ttsJobs = pgTable(
  'tts_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    trigger: text('trigger').notNull(),
    status: jobStatus('status').notNull().default('pending'),
    executionSnapshot: jsonb('execution_snapshot').$type<TtsExecutionSnapshot>(),
    sourceGenerationRunId: uuid('source_generation_run_id').references(() => generationRuns.id),
    rootGenerationRunId: uuid('root_generation_run_id').references(() => generationRuns.id),
    resolvedGenerationRunId: uuid('resolved_generation_run_id').references(() => generationRuns.id),
    targetRevisionId: uuid('target_revision_id').references(() => wordRevisions.id),
    retryOfTtsJobId: uuid('retry_of_tts_job_id').references((): AnyPgColumn => ttsJobs.id),
    batchId: uuid('batch_id').references(() => ttsJobBatches.id),
    failureCode: text('failure_code'),
    requestedByAdminUserId: text('requested_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    lockedBy: text('locked_by'),
    lastError: text('last_error'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('tts_jobs_claim_idx').on(table.status, table.availableAt),
    uniqueIndex('tts_jobs_source_generation_run_idx')
      .on(table.sourceGenerationRunId)
      .where(sql`${table.sourceGenerationRunId} is not null`),
    uniqueIndex('tts_jobs_root_generation_run_idx')
      .on(table.rootGenerationRunId)
      .where(sql`${table.rootGenerationRunId} is not null`),
    index('tts_jobs_retry_of_idx').on(table.retryOfTtsJobId),
    index('tts_jobs_batch_idx').on(table.batchId).where(sql`${table.batchId} is not null`),
    check(
      'tts_jobs_execution_required',
      sql`${table.executionSnapshot} is not null or (${table.status} = 'failed' and ${table.failureCode} is not null and ${table.rootGenerationRunId} is not null)`,
    ),
    check(
      'tts_jobs_recovery_target',
      sql`(${table.resolvedGenerationRunId} is null) = (${table.targetRevisionId} is null)`,
    ),
    check('tts_jobs_trigger', sql`${table.trigger} in ('automatic', 'manual', 'external_import')`),
    check('tts_jobs_attempts_nonnegative', sql`${table.attempts} >= 0`),
    check('tts_jobs_max_attempts_positive', sql`${table.maxAttempts} > 0`),
  ],
)

export const ttsJobItems = pgTable(
  'tts_job_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ttsJobId: uuid('tts_job_id')
      .notNull()
      .references(() => ttsJobs.id),
    wordRevisionId: uuid('word_revision_id').references(() => wordRevisions.id),
    wordId: uuid('word_id').references(() => words.id),
    phonetic: text('phonetic'),
    readingKey: text('reading_key').notNull().default(''),
    position: integer('position').notNull(),
    voiceVersionId: uuid('voice_version_id').references(() => ttsVoiceVersions.id),
    slotKey: text('slot_key').notNull(),
    slotInstanceKey: text('slot_instance_key').notNull(),
    contentRef: text('content_ref'),
    sourceText: text('source_text').notNull(),
    sourceTextHash: text('source_text_hash').notNull(),
    capabilityHash: text('capability_hash').notNull(),
    capabilitySnapshot: jsonb('capability_snapshot').$type<RecipeTtsCapability>().notNull(),
    language: text('language').notNull(),
    accent: text('accent').notNull(),
    bindingMode: text('binding_mode').notNull().default('fill_missing'),
    expectedBindingVersion: integer('expected_binding_version').notNull().default(0),
    status: jobStatus('status').notNull().default('pending'),
    audioAssetId: uuid('audio_asset_id').references(() => audioAssets.id),
    errorCode: text('error_code'),
    errorRetryable: boolean('error_retryable'),
    lastError: text('last_error'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('tts_job_items_job_position_idx').on(table.ttsJobId, table.position),
    uniqueIndex('tts_job_items_job_slot_instance_idx').on(
      table.ttsJobId,
      table.wordRevisionId,
      table.slotInstanceKey,
    ),
    uniqueIndex('tts_job_items_job_word_accent_idx').on(
      table.ttsJobId,
      table.wordId,
      table.accent,
      table.readingKey,
    ),
    uniqueIndex('tts_job_items_active_word_source_idx')
      .on(table.wordId, table.accent, table.readingKey, table.sourceTextHash)
      .where(sql`${table.wordId} is not null and ${table.status} in ('pending', 'running')`),
    check(
      'tts_job_items_target',
      sql`(${table.wordId} is null and ${table.wordRevisionId} is not null)
        or (${table.wordId} is not null and ${table.wordRevisionId} is null
          and ((${table.slotKey} = 'word.pronunciation.us' and ${table.accent} = 'american')
            or (${table.slotKey} = 'word.pronunciation.uk' and ${table.accent} = 'british')))`,
    ),
    index('tts_job_items_revision_idx').on(table.wordRevisionId, table.createdAt),
    uniqueIndex('tts_job_items_active_source_idx')
      .on(table.wordRevisionId, table.slotInstanceKey, table.sourceTextHash)
      .where(sql`${table.status} in ('pending', 'running')`),
    check('tts_job_items_position_positive', sql`${table.position} > 0`),
    check('tts_job_items_source_hash_shape', sql`${table.sourceTextHash} ~ '^[a-f0-9]{64}$'`),
    check('tts_job_items_capability_hash_shape', sql`${table.capabilityHash} ~ '^[a-f0-9]{64}$'`),
    check(
      'tts_job_items_slot_key',
      sql`${table.slotKey} in ('word.pronunciation.us', 'word.pronunciation.uk', 'card.reading', 'question.context')`,
    ),
    check('tts_job_items_language', sql`${table.language} = 'en'`),
    check('tts_job_items_accent', sql`${table.accent} in ('american', 'british')`),
    check('tts_job_items_binding_mode', sql`${table.bindingMode} in ('fill_missing', 'replace')`),
    check(
      'tts_job_items_expected_binding_version_nonnegative',
      sql`${table.expectedBindingVersion} >= 0`,
    ),
  ],
)

export const ttsBulkExportJobs = pgTable(
  'tts_bulk_export_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    schemaVersion: text('schema_version').notNull().default('tts-export-package.v4'),
    status: jobStatus('status').notNull().default('pending'),
    scopeSnapshot: jsonb('scope_snapshot')
      .$type<TtsBulkExportScope | AudioPackageScopeSnapshot>()
      .notNull(),
    revisionCount: integer('revision_count').notNull().default(0),
    itemCount: integer('item_count').notNull().default(0),
    requestedByAdminUserId: text('requested_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    lockedBy: text('locked_by'),
    storageBackend: text('storage_backend'),
    bucketRole: text('bucket_role'),
    objectKey: text('object_key'),
    sha256: text('sha256'),
    mimeType: text('mime_type'),
    byteSize: integer('byte_size'),
    lastError: text('last_error'),
    objectPurgedAt: timestamp('object_purged_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('tts_bulk_export_jobs_claim_idx').on(table.status, table.availableAt),
    check(
      'tts_bulk_export_jobs_schema_version',
      sql`${table.schemaVersion} in ('tts-export-package.v2', 'tts-export-package.v3', 'tts-export-package.v4')`,
    ),
    check(
      'tts_bulk_export_jobs_counts_nonnegative',
      sql`${table.revisionCount} >= 0 and ${table.itemCount} >= 0`,
    ),
    check('tts_bulk_export_jobs_attempts_nonnegative', sql`${table.attempts} >= 0`),
    check('tts_bulk_export_jobs_max_attempts_positive', sql`${table.maxAttempts} > 0`),
    check(
      'tts_bulk_export_jobs_storage_facts_complete',
      sql`(${table.storageBackend} is null and ${table.bucketRole} is null and ${table.objectKey} is null and ${table.sha256} is null and ${table.mimeType} is null and ${table.byteSize} is null) or (${table.storageBackend} is not null and ${table.bucketRole} = 'transfer' and ${table.objectKey} is not null and ${table.sha256} ~ '^[a-f0-9]{64}$' and ${table.mimeType} = 'application/zip' and ${table.byteSize} > 0)`,
    ),
  ],
)

export const ttsBulkExportPackages = pgTable(
  'tts_bulk_export_packages',
  {
    jobId: uuid('job_id')
      .notNull()
      .references(() => ttsBulkExportJobs.id),
    number: integer('number').notNull(),
    storageBackend: text('storage_backend').notNull(),
    objectKey: text('object_key').notNull(),
    sha256: text('sha256').notNull(),
    byteSize: integer('byte_size').notNull(),
    revisionCount: integer('revision_count').notNull(),
    itemCount: integer('item_count').notNull(),
    objectPurgedAt: timestamp('object_purged_at', { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.jobId, table.number] }),
    uniqueIndex('tts_bulk_export_packages_storage_object_idx').on(
      table.storageBackend,
      table.objectKey,
    ),
    check('tts_bulk_export_packages_sha256_shape', sql`${table.sha256} ~ '^[a-f0-9]{64}$'`),
    check(
      'tts_bulk_export_packages_counts',
      sql`${table.number} > 0 and ${table.byteSize} > 0 and ${table.revisionCount} > 0 and ${table.itemCount} between 1 and 10000`,
    ),
  ],
)

export const ttsBulkExportItems = pgTable(
  'tts_bulk_export_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ttsBulkExportJobId: uuid('tts_bulk_export_job_id')
      .notNull()
      .references(() => ttsBulkExportJobs.id),
    wordRevisionId: uuid('word_revision_id')
      .notNull()
      .references(() => wordRevisions.id),
    position: integer('position').notNull(),
    word: text('word').notNull(),
    revisionNumber: integer('revision_number').notNull(),
    contentType: text('content_type').notNull(),
    slotInstanceKey: text('slot_instance_key').notNull(),
    contentRef: text('content_ref'),
    accent: text('accent').notNull(),
    sourceText: text('source_text').notNull(),
    sourceTextHash: text('source_text_hash').notNull(),
    capabilitySource: text('capability_source').notNull(),
    phonetic: text('phonetic'),
    audioFile: text('audio_file').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('tts_bulk_export_items_job_position_idx').on(
      table.ttsBulkExportJobId,
      table.position,
    ),
    uniqueIndex('tts_bulk_export_items_job_audio_file_idx').on(
      table.ttsBulkExportJobId,
      table.audioFile,
    ),
    index('tts_bulk_export_items_revision_idx').on(table.wordRevisionId),
    check('tts_bulk_export_items_position_positive', sql`${table.position} > 0`),
    check(
      'tts_bulk_export_items_content_type',
      sql`${table.contentType} in ('word.pronunciation.us', 'word.pronunciation.uk', 'card.reading', 'question.context')`,
    ),
    check(
      'tts_bulk_export_items_source_hash_shape',
      sql`${table.sourceTextHash} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      'tts_bulk_export_items_capability_source',
      sql`${table.capabilitySource} in ('approved_scheme', 'active_agent_fallback')`,
    ),
    check('tts_bulk_export_items_revision_number_positive', sql`${table.revisionNumber} > 0`),
    check('tts_bulk_export_items_accent', sql`${table.accent} in ('american', 'british')`),
    check(
      'tts_bulk_export_items_audio_file_shape',
      sql`${table.audioFile} ~ '^audio/[a-z0-9]+(-[a-z0-9]+)*/(pron/(us|uk)(-[a-f0-9]{64})?|v[1-9][0-9]*(-[1-9][0-9]*)?/(pron/(us|uk)|reading/reading-[1-9][0-9]*|questions/question-[1-9][0-9]*))\\.mp3$'`,
    ),
  ],
)

export const ttsImportJobs = pgTable(
  'tts_import_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    status: jobStatus('status').notNull().default('pending'),
    storageBackend: text('storage_backend').notNull(),
    bucketRole: text('bucket_role').notNull().default('transfer'),
    objectKey: text('object_key').notNull(),
    sha256: text('sha256'),
    uploadId: text('upload_id'),
    uploadFingerprint: text('upload_fingerprint'),
    receivedBytes: integer('received_bytes').notNull().default(0),
    mimeType: text('mime_type').notNull().default('application/zip'),
    byteSize: integer('byte_size').notNull(),
    requestedByAdminUserId: text('requested_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    availableAt: timestamp('available_at', { withTimezone: true }).notNull(),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    lockedBy: text('locked_by'),
    itemCount: integer('item_count').notNull().default(0),
    succeededCount: integer('succeeded_count').notNull().default(0),
    rejectedCount: integer('rejected_count').notNull().default(0),
    failedCount: integer('failed_count').notNull().default(0),
    lastError: text('last_error'),
    objectPurgedAt: timestamp('object_purged_at', { withTimezone: true }),
    uploadCompletedAt: timestamp('upload_completed_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('tts_import_jobs_storage_object_idx').on(table.storageBackend, table.objectKey),
    index('tts_import_jobs_claim_idx').on(table.status, table.availableAt),
    check('tts_import_jobs_bucket_role', sql`${table.bucketRole} = 'transfer'`),
    check('tts_import_jobs_sha256_shape', sql`${table.sha256} ~ '^[a-f0-9]{64}$'`),
    index('tts_import_jobs_resume_idx')
      .on(table.requestedByAdminUserId, table.uploadFingerprint, table.byteSize)
      .where(
        sql`${table.status} = 'pending' and ${table.uploadCompletedAt} is null and ${table.objectPurgedAt} is null`,
      ),
    check(
      'tts_import_jobs_multipart_facts',
      sql`(${table.uploadId} is null and ${table.uploadFingerprint} is null and ${table.sha256} is not null) or (${table.uploadId} is not null and coalesce(${table.uploadFingerprint} ~ '^[a-f0-9]{64}$', false))`,
    ),
    check(
      'tts_import_jobs_received_bytes',
      sql`${table.receivedBytes} between 0 and ${table.byteSize}`,
    ),
    check('tts_import_jobs_mime_type', sql`${table.mimeType} = 'application/zip'`),
    check('tts_import_jobs_byte_size', sql`${table.byteSize} between 1 and 2000000000`),
    check('tts_import_jobs_attempts_nonnegative', sql`${table.attempts} >= 0`),
    check('tts_import_jobs_max_attempts_positive', sql`${table.maxAttempts} > 0`),
    check(
      'tts_import_jobs_counts_nonnegative',
      sql`${table.itemCount} >= 0 and ${table.succeededCount} >= 0 and ${table.rejectedCount} >= 0 and ${table.failedCount} >= 0`,
    ),
  ],
)

export const ttsImportItems = pgTable(
  'tts_import_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ttsImportJobId: uuid('tts_import_job_id')
      .notNull()
      .references(() => ttsImportJobs.id),
    manifestItemId: uuid('manifest_item_id').notNull(),
    wordRevisionId: uuid('word_revision_id').references(() => wordRevisions.id),
    wordId: uuid('word_id').references(() => words.id),
    phonetic: text('phonetic'),
    readingKey: text('reading_key').notNull().default(''),
    slotInstanceKey: text('slot_instance_key').notNull(),
    sourceTextHash: text('source_text_hash').notNull(),
    status: jobStatus('status').notNull(),
    outcome: text('outcome'),
    resultCode: text('result_code'),
    mediaObjectKey: text('media_object_key'),
    mediaSha256: text('media_sha256'),
    audioAssetId: uuid('audio_asset_id').references(() => audioAssets.id),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('tts_import_items_job_manifest_item_idx').on(
      table.ttsImportJobId,
      table.manifestItemId,
    ),
    index('tts_import_items_revision_idx').on(table.wordRevisionId, table.createdAt),
    check('tts_import_items_source_hash_shape', sql`${table.sourceTextHash} ~ '^[a-f0-9]{64}$'`),
    check(
      'tts_import_items_outcome_state',
      sql`(${table.status} = 'running' and ${table.outcome} is null) or (${table.status} = 'succeeded' and ${table.outcome} = 'succeeded') or (${table.status} = 'failed' and ${table.outcome} in ('rejected', 'failed'))`,
    ),
    check(
      'tts_import_items_media_facts_complete',
      sql`(${table.mediaObjectKey} is null and ${table.mediaSha256} is null) or (${table.mediaObjectKey} is not null and ${table.mediaSha256} ~ '^[a-f0-9]{64}$')`,
    ),
  ],
)

export const ttsProviderCalls = pgTable(
  'tts_provider_calls',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ttsJobId: uuid('tts_job_id')
      .notNull()
      .references(() => ttsJobs.id, { onDelete: 'cascade' }),
    ttsJobItemId: uuid('tts_job_item_id')
      .notNull()
      .references(() => ttsJobItems.id, { onDelete: 'cascade' }),
    providerVersionId: uuid('provider_version_id').references(() => ttsProviderVersions.id),
    voiceVersionId: uuid('voice_version_id').references(() => ttsVoiceVersions.id),
    attempt: integer('attempt').notNull(),
    status: text('status').notNull().default('running'),
    adapterKey: text('adapter_key').notNull(),
    providerCode: text('provider_code').notNull(),
    voiceCode: text('voice_code').notNull(),
    supplierVoiceId: text('supplier_voice_id'),
    synthesisModel: text('synthesis_model'),
    sourceTextHash: text('source_text_hash').notNull(),
    supplierRequestId: text('supplier_request_id'),
    inputCharacters: integer('input_characters'),
    inputBytes: integer('input_bytes'),
    providerReportedTextBytes: integer('provider_reported_text_bytes'),
    latencyMs: integer('latency_ms'),
    errorCategory: text('error_category'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    errorRetryable: boolean('error_retryable'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('tts_provider_calls_item_attempt_idx').on(table.ttsJobItemId, table.attempt),
    index('tts_provider_calls_job_started_idx').on(table.ttsJobId, table.startedAt),
    index('tts_provider_calls_provider_started_idx').on(
      table.providerCode,
      table.status,
      table.startedAt,
    ),
    check('tts_provider_calls_attempt_positive', sql`${table.attempt} > 0`),
    check(
      'tts_provider_calls_status',
      sql`${table.status} in ('running', 'succeeded', 'failed', 'unknown', 'cancelled')`,
    ),
    check('tts_provider_calls_source_hash_shape', sql`${table.sourceTextHash} ~ '^[a-f0-9]{64}$'`),
    check(
      'tts_provider_calls_usage_nonnegative',
      sql`(${table.inputCharacters} is null or ${table.inputCharacters} >= 0)
        and (${table.inputBytes} is null or ${table.inputBytes} >= 0)
        and (${table.providerReportedTextBytes} is null or ${table.providerReportedTextBytes} >= 0)`,
    ),
    check(
      'tts_provider_calls_latency_nonnegative',
      sql`${table.latencyMs} is null or ${table.latencyMs} >= 0`,
    ),
  ],
)

export const revisionAudioBindings = pgTable(
  'revision_audio_bindings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    wordRevisionId: uuid('word_revision_id')
      .notNull()
      .references(() => wordRevisions.id),
    slotKey: text('slot_key').notNull(),
    slotInstanceKey: text('slot_instance_key').notNull(),
    contentRef: text('content_ref'),
    sourceTextHash: text('source_text_hash').notNull(),
    bindingVersion: integer('binding_version').notNull().default(1),
    status: text('status').notNull().default('active'),
    audioAssetId: uuid('audio_asset_id')
      .notNull()
      .references(() => audioAssets.id),
    boundByTtsJobItemId: uuid('bound_by_tts_job_item_id').references(() => ttsJobItems.id),
    boundByTtsImportItemId: uuid('bound_by_tts_import_item_id').references(() => ttsImportItems.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('revision_audio_bindings_revision_slot_version_idx').on(
      table.wordRevisionId,
      table.slotInstanceKey,
      table.bindingVersion,
    ),
    uniqueIndex('revision_audio_bindings_current_slot_idx')
      .on(table.wordRevisionId, table.slotInstanceKey)
      .where(sql`${table.status} in ('active', 'stale')`),
    index('revision_audio_bindings_asset_idx').on(table.audioAssetId),
    check(
      'revision_audio_bindings_slot_key',
      sql`${table.slotKey} in ('word.pronunciation.us', 'word.pronunciation.uk', 'card.reading', 'question.context')`,
    ),
    check(
      'revision_audio_bindings_source_hash_shape',
      sql`${table.sourceTextHash} ~ '^[a-f0-9]{64}$'`,
    ),
    check('revision_audio_bindings_version_positive', sql`${table.bindingVersion} > 0`),
    check(
      'revision_audio_bindings_single_source',
      sql`(${table.boundByTtsJobItemId} is not null)::int + (${table.boundByTtsImportItemId} is not null)::int = 1`,
    ),
    check(
      'revision_audio_bindings_status',
      sql`${table.status} in ('active', 'stale', 'superseded')`,
    ),
  ],
)

export const wordPronunciationBindings = pgTable(
  'word_pronunciation_bindings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    wordId: uuid('word_id')
      .notNull()
      .references(() => words.id),
    accent: text('accent', { enum: ['american', 'british'] }).notNull(),
    phonetic: text('phonetic'),
    readingKey: text('reading_key').notNull().default(''),
    sourceTextHash: text('source_text_hash').notNull(),
    bindingVersion: integer('binding_version').notNull().default(1),
    status: text('status').notNull().default('active'),
    audioAssetId: uuid('audio_asset_id')
      .notNull()
      .references(() => audioAssets.id),
    boundByTtsJobItemId: uuid('bound_by_tts_job_item_id').references(() => ttsJobItems.id),
    boundByTtsImportItemId: uuid('bound_by_tts_import_item_id').references(() => ttsImportItems.id),
    backfilledFromRevisionBindingId: uuid('backfilled_from_revision_binding_id').references(
      () => revisionAudioBindings.id,
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('word_pronunciation_bindings_version_idx').on(
      table.wordId,
      table.accent,
      table.readingKey,
      table.bindingVersion,
    ),
    uniqueIndex('word_pronunciation_bindings_current_idx')
      .on(table.wordId, table.accent, table.readingKey)
      .where(sql`${table.status} in ('active', 'stale')`),
    index('word_pronunciation_bindings_asset_idx').on(table.audioAssetId),
    check('word_pronunciation_bindings_accent', sql`${table.accent} in ('american', 'british')`),
    check(
      'word_pronunciation_bindings_hash_shape',
      sql`${table.sourceTextHash} ~ '^[a-f0-9]{64}$'`,
    ),
    check('word_pronunciation_bindings_version_positive', sql`${table.bindingVersion} > 0`),
    check(
      'word_pronunciation_bindings_status',
      sql`${table.status} in ('active', 'stale', 'superseded')`,
    ),
    check(
      'word_pronunciation_bindings_single_source',
      sql`num_nonnulls(${table.boundByTtsJobItemId}, ${table.boundByTtsImportItemId}, ${table.backfilledFromRevisionBindingId}) = 1`,
    ),
  ],
)
