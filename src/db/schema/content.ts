import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { adminUsers } from '@/db/schema/auth'
import type { ContentModule } from '@/modules/content/generation/content-modules/registry'
import type {
  ExerciseOutput,
  GeneratedQuestion,
  LexicalOutput,
} from '@/modules/content/generation/contracts'
import type { ReleaseContentSnapshot } from '@/modules/content/release/contracts'
import { generationEnvironment } from './generation-governance'

export const revisionStatus = pgEnum('revision_status', ['draft', 'in_review', 'approved'])
export const contentSourceKind = pgEnum('content_source_kind', [
  'manual',
  'licensed',
  'public_domain',
])
export const partOfSpeech = pgEnum('part_of_speech', [
  'noun',
  'verb',
  'adjective',
  'adverb',
  'preposition',
  'conjunction',
  'pronoun',
  'interjection',
  'other',
])
export const questionType = pgEnum('question_type', ['single_choice', 'true_false'])
export const questionFocus = pgEnum('question_focus', [
  'reading_comprehension',
  'vocabulary_in_context',
])
export const revisionContextKind = pgEnum('revision_context_kind', [
  'anchor_reading',
  'transfer',
  'question',
])
export const wordbookReleaseStatus = pgEnum('wordbook_release_status', [
  'draft',
  'active',
  'inactive',
])
export const releaseRevocationReason = pgEnum('release_revocation_reason', [
  'copyright',
  'safety',
  'compliance',
  'content_integrity',
])

export const contentSources = pgTable(
  'content_sources',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    kind: contentSourceKind('kind').notNull(),
    referenceUrl: text('reference_url'),
    licenseNote: text('license_note').notNull(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('content_sources_name_idx').on(table.name)],
)

export const contentThemes = pgTable(
  'content_themes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    normalizedName: text('normalized_name').notNull(),
    description: text('description'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('content_themes_normalized_name_idx').on(table.normalizedName)],
)

/** Append-only scene definitions. The greatest revision number is the current scope. */
export const contentThemeScopeRevisions = pgTable(
  'content_theme_scope_revisions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    themeId: uuid('theme_id')
      .notNull()
      .references(() => contentThemes.id),
    revisionNumber: integer('revision_number').notNull(),
    scenes: jsonb('scenes').$type<string[]>().notNull(),
    description: text('description'),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('content_theme_scopes_theme_number_idx').on(table.themeId, table.revisionNumber),
    uniqueIndex('content_theme_scopes_theme_id_idx').on(table.themeId, table.id),
    check('content_theme_scopes_positive_number', sql`${table.revisionNumber} > 0`),
    check(
      'content_theme_scopes_nonempty_scenes',
      sql`case when jsonb_typeof(${table.scenes}) = 'array' then jsonb_array_length(${table.scenes}) > 0 else false end`,
    ),
  ],
)

export const words = pgTable(
  'words',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    lemma: text('lemma').notNull(),
    normalizedLemma: text('normalized_lemma').notNull(),
    registrationMethod: text('registration_method', { enum: ['manual', 'agent'] })
      .notNull()
      .default('manual'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('words_normalized_lemma_idx').on(table.normalizedLemma),
    check(
      'words_registration_method_check',
      sql`${table.registrationMethod} in ('manual', 'agent')`,
    ),
  ],
)

export const learningPurposes = pgTable(
  'learning_purposes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    normalizedName: text('normalized_name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('learning_purposes_code_idx').on(table.code),
    uniqueIndex('learning_purposes_normalized_name_idx').on(table.normalizedName),
  ],
)

export const wordbooks = pgTable(
  'wordbooks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    titleEn: text('title_en'),
    purposeId: uuid('purpose_id')
      .notNull()
      .references(() => learningPurposes.id),
    themeId: uuid('theme_id')
      .notNull()
      .references(() => contentThemes.id),
    description: text('description'),
    coverPresetKey: text('cover_preset_key').notNull(),
    /** Paid wordbooks need an entitlement beyond the trial words (ADR 0104 §1). */
    accessTier: text('access_tier', { enum: ['free', 'paid'] })
      .notNull()
      .default('free'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('wordbooks_code_idx').on(table.code),
    uniqueIndex('wordbooks_id_purpose_theme_idx').on(table.id, table.purposeId, table.themeId),
    index('wordbooks_purpose_theme_idx').on(table.purposeId, table.themeId),
    index('wordbooks_purpose_archived_idx').on(table.purposeId, table.archivedAt),
    check('wordbooks_access_tier', sql`${table.accessTier} in ('free', 'paid')`),
  ],
)

export const wordbookWords = pgTable(
  'wordbook_words',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    wordbookId: uuid('wordbook_id')
      .notNull()
      .references(() => wordbooks.id),
    wordId: uuid('word_id')
      .notNull()
      .references(() => words.id),
    position: integer('position').notNull(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('wordbook_words_book_word_idx').on(table.wordbookId, table.wordId),
    uniqueIndex('wordbook_words_book_position_idx').on(table.wordbookId, table.position),
    index('wordbook_words_word_idx').on(table.wordId),
    index('wordbook_words_book_archived_position_idx').on(
      table.wordbookId,
      table.archivedAt,
      table.position,
    ),
    check('wordbook_words_positive_position', sql`${table.position} > 0`),
  ],
)

export const wordRevisions = pgTable(
  'word_revisions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    wordId: uuid('word_id')
      .notNull()
      .references(() => words.id),
    purposeId: uuid('purpose_id')
      .notNull()
      .references(() => learningPurposes.id),
    themeId: uuid('theme_id')
      .notNull()
      .references(() => contentThemes.id),
    themeScopeRevisionId: uuid('theme_scope_revision_id').notNull(),
    creationMethod: text('creation_method', { enum: ['manual', 'agent', 'import'] })
      .notNull()
      .default('manual'),
    revisionNumber: integer('revision_number').notNull(),
    status: revisionStatus('status').notNull().default('draft'),
    note: text('note'),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    submittedByAdminUserId: text('submitted_by_admin_user_id').references(() => adminUsers.id),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    approvedByAdminUserId: text('approved_by_admin_user_id').references(() => adminUsers.id),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    generationRunId: uuid('generation_run_id'),
    approvedGenerationSchemeId: uuid('approved_generation_scheme_id'),
    contentStandardKey: text('content_standard_key'),
    contentStandardVersion: text('content_standard_version'),
    contentHash: text('content_hash'),
    sourceRevisionId: uuid('source_revision_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Revision numbers restart for each content scope (word, purpose, theme).
    uniqueIndex('word_revisions_content_scope_idx').on(
      table.wordId,
      table.purposeId,
      table.themeId,
      table.revisionNumber,
    ),
    foreignKey({
      name: 'word_revisions_theme_scope_fk',
      columns: [table.themeId, table.themeScopeRevisionId],
      foreignColumns: [contentThemeScopeRevisions.themeId, contentThemeScopeRevisions.id],
    }),
    check(
      'word_revisions_creation_method_check',
      sql`${table.creationMethod} in ('manual', 'agent', 'import')`,
    ),
    uniqueIndex('word_revisions_generation_run_idx').on(table.generationRunId),
    index('word_revisions_status_created_idx').on(table.status, table.createdAt),
    check('word_revisions_positive_revision_number', sql`${table.revisionNumber} > 0`),
  ],
)

/**
 * Canonical, schema-validated content facts for a Revision. The narrower tables below are
 * query/edit projections and may evolve independently from the module registry.
 */
export const revisionContentModules = pgTable(
  'revision_content_modules',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    wordRevisionId: uuid('word_revision_id')
      .notNull()
      .references(() => wordRevisions.id, { onDelete: 'cascade' }),
    moduleKey: text('module_key').notNull(),
    moduleType: text('module_type').notNull(),
    schemaVersion: text('schema_version').notNull(),
    position: integer('position').notNull(),
    payload: jsonb('payload').$type<ContentModule['payload']>().notNull(),
    contentHash: text('content_hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('revision_content_modules_revision_key_idx').on(
      table.wordRevisionId,
      table.moduleKey,
    ),
    uniqueIndex('revision_content_modules_revision_position_idx').on(
      table.wordRevisionId,
      table.position,
    ),
    index('revision_content_modules_type_version_idx').on(table.moduleType, table.schemaVersion),
    check('revision_content_modules_positive_position', sql`${table.position} > 0`),
    check('revision_content_modules_key_not_blank', sql`length(trim(${table.moduleKey})) > 0`),
    check('revision_content_modules_type_not_blank', sql`length(trim(${table.moduleType})) > 0`),
    check(
      'revision_content_modules_version_not_blank',
      sql`length(trim(${table.schemaVersion})) > 0`,
    ),
  ],
)

export const wordSenses = pgTable(
  'word_senses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    publicId: uuid('public_id').defaultRandom().notNull(),
    wordRevisionId: uuid('word_revision_id')
      .notNull()
      .references(() => wordRevisions.id, { onDelete: 'cascade' }),
    senseKey: text('sense_key'),
    position: integer('position').notNull(),
    partOfSpeech: partOfSpeech('part_of_speech').notNull(),
    definitionZh: text('definition_zh').notNull(),
    definitionEn: text('definition_en'),
    usageNote: text('usage_note'),
  },
  (table) => [
    index('word_senses_public_id_idx').on(table.publicId),
    uniqueIndex('word_senses_revision_position_idx').on(table.wordRevisionId, table.position),
    uniqueIndex('word_senses_revision_key_idx')
      .on(table.wordRevisionId, table.senseKey)
      .where(sql`${table.senseKey} is not null`),
    check('word_senses_positive_position', sql`${table.position} > 0`),
  ],
)

export const wordExamples = pgTable(
  'word_examples',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    wordSenseId: uuid('word_sense_id')
      .notNull()
      .references(() => wordSenses.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    sentence: text('sentence').notNull(),
    translationZh: text('translation_zh').notNull(),
    targetText: text('target_text'),
  },
  (table) => [
    uniqueIndex('word_examples_sense_position_idx').on(table.wordSenseId, table.position),
    check('word_examples_positive_position', sql`${table.position} > 0`),
  ],
)

export const wordRevisionGeneratedContents = pgTable('word_revision_generated_contents', {
  wordRevisionId: uuid('word_revision_id')
    .primaryKey()
    .references(() => wordRevisions.id, { onDelete: 'cascade' }),
  pronunciationText: jsonb('pronunciation_text')
    .$type<LexicalOutput['pronunciationText']>()
    .notNull(),
  relatedWords: jsonb('related_words').$type<LexicalOutput['relatedWords']>().notNull(),
  originalityStatement: text('originality_statement').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const wordRevisionContexts = pgTable(
  'word_revision_contexts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    wordRevisionId: uuid('word_revision_id')
      .notNull()
      .references(() => wordRevisions.id, { onDelete: 'cascade' }),
    contextKey: text('context_key').notNull(),
    kind: revisionContextKind('kind').notNull(),
    position: integer('position').notNull(),
    title: text('title'),
    titleZh: text('title_zh'),
    paragraphs: jsonb('paragraphs').$type<string[]>(),
    text: text('text'),
    translationZh: text('translation_zh').notNull(),
    wordCount: integer('word_count'),
    targetOccurrences:
      jsonb('target_occurrences').$type<ExerciseOutput['anchorReading']['targetOccurrences']>(),
    senseKey: text('sense_key'),
    targetText: text('target_text'),
    originalityStatement: text('originality_statement'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('word_revision_contexts_revision_key_idx').on(
      table.wordRevisionId,
      table.contextKey,
    ),
    uniqueIndex('word_revision_contexts_revision_position_idx').on(
      table.wordRevisionId,
      table.position,
    ),
    check('word_revision_contexts_positive_position', sql`${table.position} > 0`),
    check(
      'word_revision_contexts_shape',
      sql`(
        ${table.kind} = 'anchor_reading'
        and ${table.title} is not null
        and ${table.paragraphs} is not null
        and ${table.wordCount} > 0
        and ${table.targetOccurrences} is not null
        and ${table.originalityStatement} is not null
      ) or (
        ${table.kind} = 'transfer'
        and ${table.text} is not null
        and ${table.senseKey} is not null
        and ${table.targetText} is not null
      ) or (
        ${table.kind} = 'question'
        and ${table.text} is not null
        and ${table.targetText} is not null
      )`,
    ),
  ],
)

export const questionRevisions = pgTable(
  'question_revisions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    wordRevisionId: uuid('word_revision_id')
      .notNull()
      .references(() => wordRevisions.id, { onDelete: 'cascade' }),
    revisionNumber: integer('revision_number').notNull(),
    questionKey: text('question_key'),
    position: integer('position'),
    type: questionType('type').notNull().default('single_choice'),
    focus: questionFocus('focus'),
    contextId: uuid('context_id').references(() => wordRevisionContexts.id),
    contextRef: text('context_ref'),
    status: revisionStatus('status').notNull().default('draft'),
    prompt: text('prompt').notNull(),
    promptZh: text('prompt_zh'),
    explanation: text('explanation').notNull(),
    answerKey: text('answer_key'),
    answerBoolean: boolean('answer_boolean'),
    explanationAnswerKey: text('explanation_answer_key'),
    explanationAnswerBoolean: boolean('explanation_answer_boolean'),
    evidenceQuote: text('evidence_quote'),
    evidenceExplanationZh: text('evidence_explanation_zh'),
    senseKey: text('sense_key'),
    learningSupport: jsonb('learning_support').$type<GeneratedQuestion['learningSupport']>(),
    distractorComparison: jsonb('distractor_comparison').$type<{
      correctOptionKey: string
      distractorOptionKey: string
      overviewZh: string
      correctPointZh: string
      distractorPointZh: string
      conclusionZh: string
    }>(),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    submittedByAdminUserId: text('submitted_by_admin_user_id').references(() => adminUsers.id),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    approvedByAdminUserId: text('approved_by_admin_user_id').references(() => adminUsers.id),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('question_revisions_word_revision_idx').on(
      table.wordRevisionId,
      table.revisionNumber,
    ),
    uniqueIndex('question_revisions_word_question_key_idx')
      .on(table.wordRevisionId, table.questionKey)
      .where(sql`${table.questionKey} is not null`),
    uniqueIndex('question_revisions_word_position_idx')
      .on(table.wordRevisionId, table.position)
      .where(sql`${table.position} is not null`),
    uniqueIndex('question_revisions_context_idx')
      .on(table.contextId)
      .where(sql`${table.contextId} is not null and ${table.promptZh} is not null`),
    index('question_revisions_status_created_idx').on(table.status, table.createdAt),
    check('question_revisions_positive_revision_number', sql`${table.revisionNumber} > 0`),
    check(
      'question_revisions_positive_position',
      sql`${table.position} is null or ${table.position} > 0`,
    ),
    check(
      'question_revisions_answer_shape',
      sql`${table.questionKey} is null or (
        (${table.type} = 'single_choice' and ${table.answerKey} is not null and ${table.answerBoolean} is null and ${table.explanationAnswerKey} = ${table.answerKey})
        or
        (${table.type} = 'true_false' and ${table.answerKey} is null and ${table.answerBoolean} is not null and ${table.explanationAnswerBoolean} = ${table.answerBoolean})
      )`,
    ),
  ],
)

export const questionOptions = pgTable(
  'question_options',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    questionRevisionId: uuid('question_revision_id')
      .notNull()
      .references(() => questionRevisions.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    optionKey: text('option_key'),
    text: text('text').notNull(),
    translationZh: text('translation_zh'),
    isCorrect: boolean('is_correct').notNull().default(false),
    analysisRole: text('analysis_role'),
    analysisZh: text('analysis_zh'),
  },
  (table) => [
    uniqueIndex('question_options_question_position_idx').on(
      table.questionRevisionId,
      table.position,
    ),
    uniqueIndex('question_options_question_key_idx')
      .on(table.questionRevisionId, table.optionKey)
      .where(sql`${table.optionKey} is not null`),
    check('question_options_positive_position', sql`${table.position} > 0`),
  ],
)

export const wordbookReleases = pgTable(
  'wordbook_releases',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    wordbookId: uuid('wordbook_id')
      .notNull()
      .references(() => wordbooks.id),
    environment: generationEnvironment('environment').notNull(),
    version: integer('version').notNull(),
    status: wordbookReleaseStatus('status').notNull().default('draft'),
    releaseNotes: text('release_notes'),
    discardedAt: timestamp('discarded_at', { withTimezone: true }),
    discardReason: text('discard_reason'),
    activatedAt: timestamp('activated_at', { withTimezone: true }),
    deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    activatedByAdminUserId: text('activated_by_admin_user_id').references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('wordbook_releases_book_environment_version_idx').on(
      table.wordbookId,
      table.environment,
      table.version,
    ),
    uniqueIndex('wordbook_releases_open_draft_idx')
      .on(table.wordbookId, table.environment)
      .where(sql`${table.status} = 'draft' and ${table.discardedAt} is null`),
    uniqueIndex('wordbook_releases_active_idx')
      .on(table.wordbookId, table.environment)
      .where(sql`${table.status} = 'active'`),
    index('wordbook_releases_book_environment_idx').on(table.wordbookId, table.environment),
    check('wordbook_releases_positive_version', sql`${table.version} > 0`),
    check(
      'wordbook_releases_discard_shape',
      sql`(${table.discardedAt} is null and ${table.discardReason} is null) or (${table.status} = 'draft' and ${table.discardedAt} is not null and length(trim(${table.discardReason})) > 0)`,
    ),
  ],
)

export const wordbookReleaseItems = pgTable(
  'wordbook_release_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    releaseId: uuid('release_id')
      .notNull()
      .references(() => wordbookReleases.id, { onDelete: 'cascade' }),
    wordId: uuid('word_id')
      .notNull()
      .references(() => words.id),
    wordRevisionId: uuid('word_revision_id')
      .notNull()
      .references(() => wordRevisions.id),
    position: integer('position').notNull(),
    snapshotSchemaVersion: text('snapshot_schema_version'),
    snapshotHash: text('snapshot_hash'),
    contentSnapshot: jsonb('content_snapshot').$type<ReleaseContentSnapshot>(),
    frozenAt: timestamp('frozen_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('wordbook_release_items_release_word_idx').on(table.releaseId, table.wordId),
    uniqueIndex('wordbook_release_items_release_position_idx').on(table.releaseId, table.position),
    index('wordbook_release_items_revision_idx').on(table.wordRevisionId),
    index('wordbook_release_items_snapshot_gin_idx').using('gin', table.contentSnapshot),
    check('wordbook_release_items_positive_position', sql`${table.position} > 0`),
    check(
      'wordbook_release_items_snapshot_shape',
      sql`(${table.contentSnapshot} is null and ${table.snapshotSchemaVersion} is null and ${table.snapshotHash} is null and ${table.frozenAt} is null) or (${table.contentSnapshot} is not null and ${table.snapshotSchemaVersion} in ('release-content-snapshot.v1', 'release-content-snapshot.v2', 'release-content-snapshot.v3') and ${table.snapshotHash} is not null and ${table.frozenAt} is not null)`,
    ),
  ],
)

export const releaseActivationCommands = pgTable(
  'release_activation_commands',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    idempotencyKey: text('idempotency_key').notNull(),
    releaseId: uuid('release_id')
      .notNull()
      .references(() => wordbookReleases.id),
    expectedActiveReleaseId: uuid('expected_active_release_id'),
    resultingActiveReleaseId: uuid('resulting_active_release_id')
      .notNull()
      .references(() => wordbookReleases.id),
    requestedByAdminUserId: text('requested_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('release_activation_commands_idempotency_idx').on(table.idempotencyKey)],
)

export const releaseRevocations = pgTable(
  'release_revocations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    releaseId: uuid('release_id')
      .notNull()
      .references(() => wordbookReleases.id),
    reasonCategory: releaseRevocationReason('reason_category').notNull(),
    explanation: text('explanation').notNull(),
    confirmedWordbookName: text('confirmed_wordbook_name').notNull(),
    revokedByAdminUserId: text('revoked_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    revokedAt: timestamp('revoked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('release_revocations_release_idx').on(table.releaseId)],
)
