import { sql } from 'drizzle-orm'
import {
  type AnyPgColumn,
  bigint,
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
import type { AgentResolvedConfiguration } from '@/modules/content/generation/agent-configuration-resolver'
import type { ApprovedGenerationScheme } from '@/modules/content/generation/approved-scheme'
import type { ContentPackageV2 } from '@/modules/content/generation/content-package-v2'
import type {
  GeneratedContentOutput,
  GenerationInput,
} from '@/modules/content/generation/contracts'
import type { ExplicitSchemeTurnModelSelection } from '@/modules/content/generation/scheme-turn-model-contracts'
import type { BatchAudioSelection } from '@/modules/content/tts/batch-audio-selection'
import type { TtsExecutionSnapshot } from '@/modules/content/tts/contracts'
import { adminUsers } from './auth'
import {
  contentThemeScopeRevisions,
  contentThemes,
  learningPurposes,
  wordbooks,
  wordRevisions,
  words,
} from './content'
import {
  generationModelVersions,
  generationPriceCatalogVersions,
  generationPromptBundleVersions,
  generationProviderCallSourceType,
  generationProviderVersions,
  generationRoutingPolicyVersions,
} from './generation-governance'

export const generationRunStatus = pgEnum('generation_run_status', [
  'pending',
  'running',
  'succeeded',
  'failed',
  'cancelled',
])
export const generationStageName = pgEnum('generation_stage_name', ['content'])
export const generationStageStatus = pgEnum('generation_stage_status', [
  'pending',
  'running',
  'succeeded',
  'failed',
  'skipped',
])
export const generationProviderCallStatus = pgEnum('generation_provider_call_status', [
  'running',
  'succeeded',
  'failed',
  'unknown',
  'cancelled',
])
export const generationCostSource = pgEnum('generation_cost_source', [
  'provider_reported',
  'estimated',
  'unknown',
])
export const agentConversationMode = pgEnum('agent_conversation_mode', ['content_operations'])
export const agentObjectiveStatus = pgEnum('agent_objective_status', [
  'understanding',
  'clarifying',
  'awaiting_confirmation',
  'paused',
  'completed',
  'rejected',
  'failed',
])
export const agentOutcomeType = pgEnum('agent_outcome_type', [
  'direct_answer',
  'approved_scheme',
  'action_proposal',
  'guidance',
])
export const agentMessageRole = pgEnum('agent_message_role', ['user', 'assistant', 'tool'])
export const agentMessageKind = pgEnum('agent_message_kind', [
  'text',
  'activity',
  'clarification',
  'proposal_reference',
])
export const agentMessageStatus = pgEnum('agent_message_status', ['completed', 'interrupted'])
export const agentTurnTraceStatus = pgEnum('agent_turn_trace_status', [
  'running',
  'completed',
  'failed',
  'interrupted',
  'trace_incomplete',
])
export const agentTurnTraceCompleteness = pgEnum('agent_turn_trace_completeness', [
  'complete',
  'truncated',
  'purged',
])
export const agentTurnTraceStepKind = pgEnum('agent_turn_trace_step_kind', [
  'assistant_generation',
  'tool_call',
  'tool_result',
  'repair',
  'assistant_final',
  'failure',
  'interruption',
])
export const agentTurnTraceStepStatus = pgEnum('agent_turn_trace_step_status', [
  'running',
  'completed',
  'failed',
  'interrupted',
])
export const agentTurnTracePayloadState = pgEnum('agent_turn_trace_payload_state', [
  'available',
  'truncated',
  'purged',
])
export const agentFactState = pgEnum('agent_fact_state', [
  'suggestion',
  'confirmed',
  'rejected',
  'superseded',
])
export const agentProposalKind = pgEnum('agent_proposal_kind', ['scheme_draft', 'clarification'])
export const agentProposalStatus = pgEnum('agent_proposal_status', [
  'pending',
  'applied',
  'rejected',
  'expired',
  'conflicted',
])
export const generationBatchStatus = pgEnum('generation_batch_status', [
  'pending',
  'running',
  'succeeded',
  'partially_succeeded',
  'failed',
  'cancelled',
])
export const agentConversations = pgTable(
  'agent_conversations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    mode: agentConversationMode('mode').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    title: text('title'),
    agentConfiguration: jsonb('agent_configuration').$type<AgentResolvedConfiguration>().notNull(),
    agentConfigurationHash: text('agent_configuration_hash').notNull(),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('agent_conversations_mode_target_idx').on(table.mode, table.targetType, table.targetId),
    index('agent_conversations_actor_updated_idx').on(table.createdByAdminUserId, table.updatedAt),
    index('agent_conversations_configuration_idx').on(
      table.agentConfigurationHash,
      table.createdAt,
    ),
    check(
      'agent_conversations_target_pair',
      sql`(${table.targetType} is null and ${table.targetId} is null) or (${table.targetType} is not null and ${table.targetId} is not null)`,
    ),
  ],
)

export const agentConversationObjectives = pgTable(
  'agent_conversation_objectives',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => agentConversations.id),
    sequence: integer('sequence').notNull(),
    intentKey: text('intent_key'),
    recipeKey: text('recipe_key'),
    status: agentObjectiveStatus('status').notNull().default('understanding'),
    outcomeType: agentOutcomeType('outcome_type'),
    outcomeRef: text('outcome_ref'),
    /** Resolved configuration frozen when the Objective began; null on older Objectives. */
    agentConfiguration: jsonb('agent_configuration'),
    agentConfigurationHash: text('agent_configuration_hash'),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    pausedAt: timestamp('paused_at', { withTimezone: true }),
    pausedFromStatus: text('paused_from_status'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('agent_objectives_conversation_sequence_idx').on(
      table.conversationId,
      table.sequence,
    ),
    index('agent_objectives_conversation_status_idx').on(table.conversationId, table.status),
    uniqueIndex('agent_objectives_one_foreground_idx')
      .on(table.conversationId)
      .where(sql`${table.status} in ('understanding', 'clarifying', 'awaiting_confirmation')`),
    check('agent_objectives_positive_sequence', sql`${table.sequence} > 0`),
    check(
      'agent_objectives_configuration_pair',
      sql`(${table.agentConfiguration} is null) = (${table.agentConfigurationHash} is null)`,
    ),
    check(
      'agent_objectives_outcome_pair',
      sql`(${table.outcomeType} is null and ${table.outcomeRef} is null) or ${table.outcomeType} is not null`,
    ),
    check(
      'agent_objectives_paused_shape',
      sql`(${table.status} = 'paused' and ${table.pausedAt} is not null and ${table.pausedFromStatus} in ('understanding', 'clarifying', 'awaiting_confirmation')) or (${table.status} <> 'paused' and ${table.pausedAt} is null and ${table.pausedFromStatus} is null)`,
    ),
  ],
)

export const agentMessages = pgTable(
  'agent_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => agentConversations.id),
    objectiveId: uuid('objective_id')
      .notNull()
      .references(() => agentConversationObjectives.id),
    sequence: integer('sequence').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    role: agentMessageRole('role').notNull(),
    kind: agentMessageKind('kind').notNull().default('text'),
    status: agentMessageStatus('status').notNull().default('completed'),
    content: text('content'),
    structuredContent: jsonb('structured_content').$type<Record<string, unknown>>(),
    providerVersionId: uuid('provider_version_id').references(() => generationProviderVersions.id),
    modelVersionId: uuid('model_version_id').references(() => generationModelVersions.id),
    modelSelection: jsonb('model_selection').$type<ExplicitSchemeTurnModelSelection>(),
    modelSelectionHash: text('model_selection_hash'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('agent_messages_conversation_sequence_idx').on(
      table.conversationId,
      table.sequence,
    ),
    uniqueIndex('agent_messages_conversation_idempotency_idx').on(
      table.conversationId,
      table.idempotencyKey,
    ),
    check('agent_messages_positive_sequence', sql`${table.sequence} > 0`),
    check(
      'agent_messages_content_shape',
      sql`${table.content} is not null or ${table.structuredContent} is not null`,
    ),
    check(
      'agent_messages_model_selection_shape',
      sql`(${table.providerVersionId} is null and ${table.modelVersionId} is null and ${table.modelSelection} is null and ${table.modelSelectionHash} is null) or (${table.providerVersionId} is not null and ${table.modelVersionId} is not null and ${table.modelSelection} is not null and ${table.modelSelectionHash} is not null)`,
    ),
  ],
)

export const agentConversationFacts = pgTable(
  'agent_conversation_facts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => agentConversations.id),
    objectiveId: uuid('objective_id')
      .notNull()
      .references(() => agentConversationObjectives.id),
    factId: text('fact_id').notNull(),
    /** Empty for scheme-level Facts; the normalized purpose name for purpose-level Facts. */
    scopeKey: text('scope_key').notNull().default(''),
    revision: integer('revision').notNull(),
    state: agentFactState('state').notNull(),
    value: jsonb('value').$type<unknown>().notNull(),
    valueHash: text('value_hash').notNull(),
    sourceMessageId: uuid('source_message_id')
      .notNull()
      .references(() => agentMessages.id),
    confidenceBasisPoints: integer('confidence_basis_points'),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('agent_conversation_facts_revision_idx').on(
      table.conversationId,
      table.factId,
      table.scopeKey,
      table.revision,
    ),
    uniqueIndex('agent_conversation_facts_current_confirmed_idx')
      .on(table.objectiveId, table.factId, table.scopeKey)
      .where(sql`${table.state} = 'confirmed'`),
    index('agent_conversation_facts_conversation_created_idx').on(
      table.conversationId,
      table.createdAt,
    ),
    check('agent_conversation_facts_positive_revision', sql`${table.revision} > 0`),
    check(
      'agent_conversation_facts_confidence_range',
      sql`${table.confidenceBasisPoints} is null or ${table.confidenceBasisPoints} between 0 and 10000`,
    ),
    check(
      'agent_conversation_facts_superseded_shape',
      sql`(${table.state} = 'superseded' and ${table.supersededAt} is not null) or (${table.state} <> 'superseded' and ${table.supersededAt} is null)`,
    ),
  ],
)

export const agentProposals = pgTable(
  'agent_proposals',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => agentConversations.id),
    objectiveId: uuid('objective_id')
      .notNull()
      .references(() => agentConversationObjectives.id),
    kind: agentProposalKind('kind').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    schemaVersion: text('schema_version').notNull(),
    inputSummary: jsonb('input_summary').$type<Record<string, unknown>>().notNull(),
    body: jsonb('body').$type<Record<string, unknown>>().notNull(),
    contentHash: text('content_hash').notNull(),
    expectedTargetVersion: text('expected_target_version'),
    status: agentProposalStatus('status').notNull().default('pending'),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    resolvedByAdminUserId: text('resolved_by_admin_user_id').references(() => adminUsers.id),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('agent_proposals_conversation_created_idx').on(table.conversationId, table.createdAt),
    index('agent_proposals_target_status_idx').on(table.targetType, table.targetId, table.status),
  ],
)

export const approvedGenerationSchemes = pgTable(
  'approved_generation_schemes',
  {
    id: uuid('id').primaryKey(),
    schemaVersion: text('schema_version').notNull(),
    intentKey: text('intent_key').notNull(),
    title: text('title').notNull(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => agentConversations.id),
    objectiveId: uuid('objective_id')
      .notNull()
      .references(() => agentConversationObjectives.id),
    proposalId: uuid('proposal_id')
      .notNull()
      .references(() => agentProposals.id),
    approvalId: uuid('approval_id').notNull(),
    configuration: jsonb('configuration').$type<ApprovedGenerationScheme>().notNull(),
    confirmedFactsHash: text('confirmed_facts_hash').notNull(),
    compilerInputHash: text('compiler_input_hash').notNull(),
    schemeHash: text('scheme_hash').notNull(),
    approvedByAdminUserId: text('approved_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    approvedAt: timestamp('approved_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('approved_generation_schemes_proposal_idx').on(table.proposalId),
    uniqueIndex('approved_generation_schemes_approval_idx').on(table.approvalId),
    uniqueIndex('approved_generation_schemes_hash_idx').on(table.schemeHash),
    index('approved_generation_schemes_conversation_created_idx').on(
      table.conversationId,
      table.createdAt,
    ),
  ],
)

export const generationSelectionSnapshots = pgTable(
  'generation_selection_snapshots',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    schemaVersion: text('schema_version').notNull().default('generation-selection.v1'),
    query: jsonb('query').$type<Record<string, unknown>>().notNull(),
    selectionHash: text('selection_hash').notNull(),
    wordCount: integer('word_count').notNull(),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('generation_selection_snapshots_actor_created_idx').on(
      table.createdByAdminUserId,
      table.createdAt,
    ),
    check('generation_selection_snapshots_nonnegative_count', sql`${table.wordCount} >= 0`),
  ],
)

export const generationSelectionSnapshotWords = pgTable(
  'generation_selection_snapshot_words',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    selectionSnapshotId: uuid('selection_snapshot_id')
      .notNull()
      .references(() => generationSelectionSnapshots.id, { onDelete: 'cascade' }),
    wordId: uuid('word_id')
      .notNull()
      .references(() => words.id),
    position: integer('position').notNull(),
  },
  (table) => [
    uniqueIndex('generation_selection_snapshot_words_member_idx').on(
      table.selectionSnapshotId,
      table.wordId,
    ),
    uniqueIndex('generation_selection_snapshot_words_position_idx').on(
      table.selectionSnapshotId,
      table.position,
    ),
    check('generation_selection_snapshot_words_positive_position', sql`${table.position} > 0`),
  ],
)

export const generationBatches = pgTable(
  'generation_batches',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    approvedGenerationSchemeId: uuid('approved_generation_scheme_id')
      .notNull()
      .references(() => approvedGenerationSchemes.id),
    selectionSnapshotId: uuid('selection_snapshot_id')
      .notNull()
      .references(() => generationSelectionSnapshots.id),
    proposalId: uuid('proposal_id')
      .notNull()
      .references(() => agentProposals.id),
    idempotencyKey: text('idempotency_key').notNull(),
    schemeHash: text('scheme_hash').notNull(),
    skipRules: jsonb('skip_rules').$type<Record<string, unknown>>().notNull().default({}),
    preflight: jsonb('preflight').$type<Record<string, unknown>>().notNull(),
    estimate: jsonb('estimate').$type<Record<string, unknown>>().notNull(),
    modelSelection: jsonb('model_selection').$type<Record<string, unknown>>().notNull(),
    modelSelectionHash: text('model_selection_hash').notNull(),
    autoTtsEnabled: boolean('auto_tts_enabled').notNull().default(false),
    audioSelection: jsonb('audio_selection').$type<BatchAudioSelection>(),
    ttsExecutionSnapshot: jsonb('tts_execution_snapshot').$type<TtsExecutionSnapshot>(),
    ttsExecutionHash: text('tts_execution_hash'),
    status: generationBatchStatus('status').notNull().default('pending'),
    requestedByAdminUserId: text('requested_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('generation_batches_idempotency_idx').on(table.idempotencyKey),
    uniqueIndex('generation_batches_proposal_idx').on(table.proposalId),
    index('generation_batches_status_created_idx').on(table.status, table.createdAt),
    index('generation_batches_approved_scheme_idx').on(table.approvedGenerationSchemeId),
    check(
      'generation_batches_tts_execution_shape',
      sql`(${table.ttsExecutionSnapshot} is null and ${table.ttsExecutionHash} is null) or (${table.ttsExecutionSnapshot} is not null and ${table.ttsExecutionHash} is not null)`,
    ),
  ],
)

export const generationBatchPurposes = pgTable(
  'generation_batch_purposes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    generationBatchId: uuid('generation_batch_id')
      .notNull()
      .references(() => generationBatches.id),
    purposeId: uuid('purpose_id')
      .notNull()
      .references(() => learningPurposes.id),
    wordbookId: uuid('wordbook_id')
      .notNull()
      .references(() => wordbooks.id),
    themeId: uuid('theme_id')
      .notNull()
      .references(() => contentThemes.id),
    themeScopeRevisionId: uuid('theme_scope_revision_id').notNull(),
    /** The exact words this purpose froze; the batch snapshot is the union of all purposes. */
    selectionSnapshotId: uuid('selection_snapshot_id')
      .notNull()
      .references(() => generationSelectionSnapshots.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('generation_batch_purposes_batch_purpose_idx').on(
      table.generationBatchId,
      table.purposeId,
    ),
    foreignKey({
      name: 'generation_batch_purposes_theme_scope_fk',
      columns: [table.themeId, table.themeScopeRevisionId],
      foreignColumns: [contentThemeScopeRevisions.themeId, contentThemeScopeRevisions.id],
    }),
    foreignKey({
      name: 'generation_batch_purposes_wordbook_scope_fk',
      columns: [table.wordbookId, table.purposeId, table.themeId],
      foreignColumns: [wordbooks.id, wordbooks.purposeId, wordbooks.themeId],
    }),
    uniqueIndex('generation_batch_purposes_batch_wordbook_idx').on(
      table.generationBatchId,
      table.wordbookId,
    ),
  ],
)

export const generationRuns = pgTable(
  'generation_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    wordId: uuid('word_id')
      .notNull()
      .references(() => words.id),
    generationBatchId: uuid('generation_batch_id').references(() => generationBatches.id),
    batchPurposeId: uuid('batch_purpose_id')
      .notNull()
      .references(() => generationBatchPurposes.id),
    originGenerationBatchId: uuid('origin_generation_batch_id').references(
      () => generationBatches.id,
    ),
    retryOfGenerationRunId: uuid('retry_of_generation_run_id').references(
      (): AnyPgColumn => generationRuns.id,
    ),
    approvedGenerationSchemeId: uuid('approved_generation_scheme_id')
      .notNull()
      .references(() => approvedGenerationSchemes.id),
    schemeHash: text('scheme_hash').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    regenerationKey: text('regeneration_key').notNull(),
    status: generationRunStatus('status').notNull().default('pending'),
    inputSchemaVersion: text('input_schema_version').notNull(),
    inputHash: text('input_hash').notNull(),
    inputSnapshot: jsonb('input_snapshot').$type<GenerationInput>().notNull(),
    systemPolicyVersion: text('system_policy_version').notNull(),
    promptBundleVersionId: text('prompt_bundle_version_id').notNull(),
    routingPolicyVersionId: text('routing_policy_version_id').notNull(),
    operatorNote: text('operator_note'),
    operatorNoteHash: text('operator_note_hash'),
    wordRevisionId: uuid('word_revision_id').references(() => wordRevisions.id),
    requestedByAdminUserId: text('requested_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    failedStage: generationStageName('failed_stage'),
    lastError: jsonb('last_error').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('generation_runs_idempotency_idx').on(table.idempotencyKey),
    uniqueIndex('generation_runs_batch_purpose_word_idx')
      .on(table.batchPurposeId, table.wordId)
      .where(sql`${table.retryOfGenerationRunId} is null`),
    uniqueIndex('generation_runs_active_batch_purpose_word_idx')
      .on(table.batchPurposeId, table.wordId)
      .where(sql`${table.status} in ('pending', 'running')`),
    uniqueIndex('generation_runs_word_revision_idx').on(table.wordRevisionId),
    index('generation_runs_status_created_idx').on(table.status, table.createdAt),
    index('generation_runs_approved_scheme_idx').on(table.approvedGenerationSchemeId),
    index('generation_runs_origin_batch_idx').on(table.originGenerationBatchId),
    index('generation_runs_retry_of_idx').on(table.retryOfGenerationRunId),
    check(
      'generation_runs_input_schema',
      sql`${table.inputSchemaVersion} in ('generation-input.v1', 'generation-input.v2')`,
    ),
  ],
)

export const generationRunStages = pgTable(
  'generation_run_stages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    generationRunId: uuid('generation_run_id')
      .notNull()
      .references(() => generationRuns.id, { onDelete: 'cascade' }),
    stage: generationStageName('stage').notNull(),
    status: generationStageStatus('status').notNull().default('pending'),
    repairCount: integer('repair_count').notNull().default(0),
    outputSchemaVersion: text('output_schema_version'),
    outputHash: text('output_hash'),
    output: jsonb('output').$type<GeneratedContentOutput>(),
    lastError: jsonb('last_error').$type<Record<string, unknown>>(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('generation_run_stages_run_stage_idx').on(table.generationRunId, table.stage),
    index('generation_run_stages_status_idx').on(table.status, table.updatedAt),
    check('generation_run_stages_repair_count_range', sql`${table.repairCount} between 0 and 1`),
  ],
)

export const generationProviderCalls = pgTable(
  'generation_provider_calls',
  {
    id: uuid('id').primaryKey(),
    sourceType: generationProviderCallSourceType('source_type').notNull().default('generation_run'),
    // Historical B2 calls predate the unified source identity. New writers always set this;
    // legacy rows continue to resolve their business source through generationRunId.
    sourceId: text('source_id'),
    generationRunId: uuid('generation_run_id').references(() => generationRuns.id, {
      onDelete: 'cascade',
    }),
    conversationId: uuid('conversation_id').references(() => agentConversations.id, {
      onDelete: 'cascade',
    }),
    turnId: text('turn_id'),
    stage: generationStageName('stage'),
    operation: text('operation').notNull(),
    callKind: text('call_kind').notNull().default('initial'),
    attempt: integer('attempt').notNull().default(1),
    parentCallId: uuid('parent_call_id'),
    retryOfCallId: uuid('retry_of_call_id'),
    fallbackOfCallId: uuid('fallback_of_call_id'),
    status: generationProviderCallStatus('status').notNull().default('running'),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    providerVersionId: uuid('provider_version_id').references(() => generationProviderVersions.id),
    modelVersionId: uuid('model_version_id').references(() => generationModelVersions.id),
    routingPolicyVersionId: uuid('routing_policy_version_id').references(
      () => generationRoutingPolicyVersions.id,
    ),
    governedPromptBundleVersionId: uuid('governed_prompt_bundle_version_id').references(
      () => generationPromptBundleVersions.id,
    ),
    priceCatalogVersionId: uuid('price_catalog_version_id').references(
      () => generationPriceCatalogVersions.id,
    ),
    supplierRequestId: text('supplier_request_id'),
    systemPolicyVersion: text('system_policy_version').notNull(),
    promptVersionId: text('prompt_version_id').notNull(),
    promptBundleVersionId: text('prompt_bundle_version_id').notNull(),
    renderedPromptHash: text('rendered_prompt_hash').notNull(),
    expectedSchemaVersion: text('expected_schema_version').notNull(),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    cacheTokens: integer('cache_tokens'),
    cacheReadTokens: integer('cache_read_tokens'),
    cacheWriteTokens: integer('cache_write_tokens'),
    // Part of output_tokens; null when the supplier did not report it.
    reasoningTokens: integer('reasoning_tokens'),
    costMicros: bigint('cost_micros', { mode: 'number' }),
    costCurrency: text('cost_currency'),
    costSource: generationCostSource('cost_source').notNull().default('unknown'),
    latencyMs: integer('latency_ms'),
    // Milliseconds from the call start; null when not reached or not measured.
    responseHeadersMs: integer('response_headers_ms'),
    firstContentMs: integer('first_content_ms'),
    finishReason: text('finish_reason'),
    errorCategory: text('error_category'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    errorRetryable: boolean('error_retryable'),
    metadata: jsonb('metadata')
      .$type<Record<string, string | number | boolean | null>>()
      .notNull()
      .default({}),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    index('generation_provider_calls_run_started_idx').on(table.generationRunId, table.startedAt),
    index('generation_provider_calls_conversation_turn_idx').on(
      table.conversationId,
      table.turnId,
      table.startedAt,
    ),
    index('generation_provider_calls_source_started_idx').on(
      table.sourceType,
      table.sourceId,
      table.startedAt,
    ),
    index('generation_provider_calls_usage_idx').on(
      table.provider,
      table.model,
      table.status,
      table.startedAt,
    ),
    check('generation_provider_calls_positive_attempt', sql`${table.attempt} > 0`),
    check(
      'generation_provider_calls_first_response_timing',
      sql`(${table.responseHeadersMs} is null or ${table.responseHeadersMs} >= 0) and (${table.firstContentMs} is null or ${table.firstContentMs} >= 0)`,
    ),
    check(
      'generation_provider_calls_source_shape',
      sql`(${table.sourceType} = 'generation_run' and ${table.generationRunId} is not null) or (${table.sourceType} = 'scheme_turn' and ${table.conversationId} is not null and ${table.turnId} is not null)`,
    ),
  ],
)

/** Kept only for calls whose candidate failed validation or needed a local syntax repair. */
export const generationProviderCallDiagnostics = pgTable('generation_provider_call_diagnostics', {
  callId: uuid('call_id')
    .primaryKey()
    .references(() => generationProviderCalls.id, { onDelete: 'cascade' }),
  responseText: text('response_text'),
  validationErrors: jsonb('validation_errors')
    .$type<Array<{ code: string; path: string; message: string; repairable: boolean }>>()
    .notNull()
    .default([]),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const agentConversationTurnTraces = pgTable(
  'agent_conversation_turn_traces',
  {
    id: uuid('id').primaryKey(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => agentConversations.id),
    objectiveId: uuid('objective_id')
      .notNull()
      .references(() => agentConversationObjectives.id),
    userMessageId: uuid('user_message_id')
      .notNull()
      .references(() => agentMessages.id),
    assistantMessageId: uuid('assistant_message_id').references(() => agentMessages.id),
    sequence: integer('sequence').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    status: agentTurnTraceStatus('status').notNull().default('running'),
    completeness: agentTurnTraceCompleteness('completeness').notNull().default('complete'),
    contextSummary: text('context_summary').notNull(),
    contextSnapshot: jsonb('context_snapshot').$type<unknown>().notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('agent_turn_traces_conversation_sequence_idx').on(
      table.conversationId,
      table.sequence,
    ),
    uniqueIndex('agent_turn_traces_conversation_idempotency_idx').on(
      table.conversationId,
      table.idempotencyKey,
    ),
    uniqueIndex('agent_turn_traces_user_message_idx').on(table.userMessageId),
    index('agent_turn_traces_retention_idx').on(
      table.completeness,
      table.completedAt,
      table.conversationId,
    ),
    check('agent_turn_traces_positive_sequence', sql`${table.sequence} > 0`),
  ],
)

export const agentConversationTraceSteps = pgTable(
  'agent_conversation_trace_steps',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    turnTraceId: uuid('turn_trace_id')
      .notNull()
      .references(() => agentConversationTurnTraces.id, { onDelete: 'cascade' }),
    sequence: integer('sequence').notNull(),
    kind: agentTurnTraceStepKind('kind').notNull(),
    status: agentTurnTraceStepStatus('status').notNull().default('running'),
    callKey: text('call_key'),
    providerCallId: uuid('provider_call_id').references(() => generationProviderCalls.id),
    title: text('title').notNull(),
    summary: text('summary').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('agent_trace_steps_turn_sequence_idx').on(table.turnTraceId, table.sequence),
    uniqueIndex('agent_trace_steps_turn_call_key_idx')
      .on(table.turnTraceId, table.callKey)
      .where(sql`${table.callKey} is not null`),
    uniqueIndex('agent_trace_steps_provider_call_idx')
      .on(table.providerCallId)
      .where(sql`${table.providerCallId} is not null`),
    check('agent_trace_steps_positive_sequence', sql`${table.sequence} > 0`),
  ],
)

export const agentConversationTracePayloads = pgTable(
  'agent_conversation_trace_payloads',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    stepId: uuid('step_id')
      .notNull()
      .references(() => agentConversationTraceSteps.id, { onDelete: 'cascade' }),
    state: agentTurnTracePayloadState('state').notNull().default('available'),
    requestSnapshot: jsonb('request_snapshot').$type<unknown>(),
    responseSnapshot: jsonb('response_snapshot').$type<unknown>(),
    requestHash: text('request_hash'),
    responseHash: text('response_hash'),
    requestOriginalBytes: integer('request_original_bytes'),
    requestStoredBytes: integer('request_stored_bytes'),
    responseOriginalBytes: integer('response_original_bytes'),
    responseStoredBytes: integer('response_stored_bytes'),
    redactions: jsonb('redactions').$type<string[]>().notNull().default([]),
    purgedAt: timestamp('purged_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('agent_trace_payloads_step_idx').on(table.stepId),
    index('agent_trace_payloads_state_updated_idx').on(table.state, table.updatedAt),
    check(
      'agent_trace_payloads_state_shape',
      sql`(${table.state} = 'purged' and ${table.purgedAt} is not null and ${table.requestSnapshot} is null and ${table.responseSnapshot} is null) or (${table.state} <> 'purged' and ${table.purgedAt} is null)`,
    ),
  ],
)

export const generatedContentPackages = pgTable(
  'generated_content_packages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    generationRunId: uuid('generation_run_id')
      .notNull()
      .references(() => generationRuns.id),
    wordRevisionId: uuid('word_revision_id')
      .notNull()
      .references(() => wordRevisions.id, { onDelete: 'cascade' }),
    schemaVersion: text('schema_version').notNull(),
    contentHash: text('content_hash').notNull(),
    content: jsonb('content').$type<ContentPackageV2>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('generated_content_packages_run_idx').on(table.generationRunId),
    uniqueIndex('generated_content_packages_revision_idx').on(table.wordRevisionId),
  ],
)
