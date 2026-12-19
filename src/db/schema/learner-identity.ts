import { sql } from 'drizzle-orm'
import {
  type AnyPgColumn,
  check,
  foreignKey,
  index,
  inet,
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
import { shareChallenges } from '@/db/schema/share-challenges'
import { learnerAvatarPresetIds } from '@/modules/learner-identity/profile'

export const learnerAccountStatus = pgEnum('learner_account_status', [
  'active',
  'suspended',
  'closure_pending',
  'closed',
])

export const learnerExternalIdentityProvider = pgEnum('learner_external_identity_provider', [
  'wechat',
  'qq',
  'phone',
])

export const learnerClientChannel = pgEnum('learner_client_channel', ['wechat', 'qq'])

export const learnerClientRuntime = pgEnum('learner_client_runtime', ['device', 'devtools'])

export const learnerClientPlatform = pgEnum('learner_client_platform', [
  'ios',
  'android',
  'windows',
  'macos',
  'linux',
  'unknown',
])

export const learnerOAuthPurpose = pgEnum('learner_oauth_purpose', ['login', 'account_closure'])

export const learnerOAuthTransactionStatus = pgEnum('learner_oauth_transaction_status', [
  'pending',
  'processing',
  'completed',
])

export const learnerActionTokenPurpose = pgEnum('learner_action_token_purpose', [
  'closure_reauth',
  'closure_cancel',
])

export const learnerIdentityEventActor = pgEnum('learner_identity_event_actor', [
  'learner',
  'admin',
  'system',
])

export const learnerClosurePriorStatus = pgEnum('learner_closure_prior_status', [
  'active',
  'suspended',
])

export const learnerClosureRequestStatus = pgEnum('learner_closure_request_status', [
  'pending',
  'finalizing',
  'cancelled',
  'completed',
])

export const learnerAccounts = pgTable(
  'learner_accounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    status: learnerAccountStatus('status').notNull().default('active'),
    goalOnboarding: text('goal_onboarding')
      .$type<'exempt' | 'required'>()
      .notNull()
      .default('exempt'),
    securityVersion: integer('security_version').notNull().default(1),
    lastAuthenticatedAt: timestamp('last_authenticated_at', { withTimezone: true }),
    suspendedAt: timestamp('suspended_at', { withTimezone: true }),
    closurePendingAt: timestamp('closure_pending_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    /** First-touch WeChat launch scene, written once at creation (ADR 0103). */
    acquisitionScene: integer('acquisition_scene'),
    /** First-touch channel id from the launch query, written once at creation (ADR 0103). */
    acquisitionChannel: text('acquisition_channel'),
    /** First-touch single-question challenge that brought the account, written once (ADR 0103). */
    acquisitionShareChallengeId: uuid('acquisition_share_challenge_id').references(
      (): AnyPgColumn => shareChallenges.id,
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('learner_accounts_status_created_idx').on(table.status, table.createdAt),
    index('learner_accounts_created_idx').on(table.createdAt),
    index('learner_accounts_acquisition_share_challenge_idx')
      .on(table.acquisitionShareChallengeId)
      .where(sql`${table.acquisitionShareChallengeId} is not null`),
    check('learner_accounts_security_version_positive', sql`${table.securityVersion} > 0`),
    check(
      'learner_accounts_acquisition_scene_range',
      sql`${table.acquisitionScene} is null or ${table.acquisitionScene} between 1 and 99999`,
    ),
    check(
      'learner_accounts_acquisition_channel_shape',
      sql`${table.acquisitionChannel} is null or ${table.acquisitionChannel} ~ '^[a-z0-9-]{1,32}$'`,
    ),
  ],
)

export const learnerCustomAvatars = pgTable(
  'learner_custom_avatars',
  {
    id: uuid('id').primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id, { onDelete: 'cascade' }),
    objectKey: text('object_key').notNull(),
    storageBackend: text('storage_backend').notNull(),
    sha256: text('sha256').notNull(),
    byteSize: integer('byte_size').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
    objectDeletedAt: timestamp('object_deleted_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('learner_custom_avatars_account_id_id_idx').on(table.accountId, table.id),
    uniqueIndex('learner_custom_avatars_object_key_idx').on(table.objectKey),
    index('learner_custom_avatars_account_created_idx').on(table.accountId, table.createdAt),
    index('learner_custom_avatars_purge_idx')
      .on(table.supersededAt)
      .where(sql`${table.supersededAt} is not null and ${table.objectDeletedAt} is null`),
    check('learner_custom_avatars_sha256_check', sql`${table.sha256} ~ '^[a-f0-9]{64}$'`),
    check('learner_custom_avatars_byte_size_check', sql`${table.byteSize} > 0`),
    check(
      'learner_custom_avatars_deleted_after_superseded',
      sql`${table.objectDeletedAt} is null or ${table.supersededAt} is not null`,
    ),
  ],
)

export const learnerProfiles = pgTable(
  'learner_profiles',
  {
    accountId: uuid('account_id')
      .primaryKey()
      .references(() => learnerAccounts.id, { onDelete: 'cascade' }),
    nickname: text('nickname').notNull(),
    avatarPresetId: text('avatar_preset_id').notNull(),
    // The uploaded avatar shown instead of the preset (ADR 0076); null shows the preset.
    customAvatarId: uuid('custom_avatar_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'learner_profiles_custom_avatar_fk',
      columns: [table.accountId, table.customAvatarId],
      foreignColumns: [learnerCustomAvatars.accountId, learnerCustomAvatars.id],
    }),
    check('learner_profiles_nickname_not_blank', sql`length(trim(${table.nickname})) > 0`),
    check(
      'learner_profiles_avatar_preset_id_check',
      sql`${table.avatarPresetId} in (${sql.join(
        learnerAvatarPresetIds.map((id) => sql.raw(`'${id}'`)),
        sql`, `,
      )})`,
    ),
  ],
)

export const learnerExternalIdentities = pgTable(
  'learner_external_identities',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id, { onDelete: 'cascade' }),
    provider: learnerExternalIdentityProvider('provider').notNull(),
    providerAppId: text('provider_app_id').notNull(),
    providerSubjectDigest: text('provider_subject_digest').notNull(),
    protectedSubject: text('protected_subject'),
    subjectHint: text('subject_hint'),
    activeAt: timestamp('active_at', { withTimezone: true }).notNull().defaultNow(),
    inactiveAt: timestamp('inactive_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('learner_external_identities_active_subject_idx')
      .on(table.provider, table.providerAppId, table.providerSubjectDigest)
      .where(sql`${table.inactiveAt} is null`),
    index('learner_external_identities_account_active_idx').on(table.accountId, table.inactiveAt),
    check(
      'learner_external_identities_app_id_not_blank',
      sql`length(trim(${table.providerAppId})) > 0`,
    ),
    check(
      'learner_external_identities_digest_not_blank',
      sql`length(trim(${table.providerSubjectDigest})) > 0`,
    ),
    check(
      'learner_external_identities_phone_shape',
      sql`(
        ${table.provider} = 'phone'
        and ${table.protectedSubject} is not null
        and ${table.subjectHint} is not null
      ) or (
        ${table.provider} <> 'phone'
        and ${table.protectedSubject} is null
        and ${table.subjectHint} is null
      )`,
    ),
  ],
)

export const learnerClientSessions = pgTable(
  'learner_client_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id, { onDelete: 'cascade' }),
    channel: learnerClientChannel('channel').notNull(),
    clientInstanceId: text('client_instance_id'),
    clientRuntime: learnerClientRuntime('client_runtime'),
    clientPlatform: learnerClientPlatform('client_platform'),
    clientVersion: text('client_version'),
    networkCountry: text('network_country'),
    networkProvince: text('network_province'),
    networkCity: text('network_city'),
    familyId: uuid('family_id').defaultRandom().notNull(),
    securityVersion: integer('security_version').notNull(),
    currentRefreshTokenDigest: text('current_refresh_token_digest'),
    refreshRotation: integer('refresh_rotation').notNull().default(0),
    refreshIdleExpiresAt: timestamp('refresh_idle_expires_at', { withTimezone: true }),
    refreshAbsoluteExpiresAt: timestamp('refresh_absolute_expires_at', { withTimezone: true }),
    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokeReasonCode: text('revoke_reason_code'),
  },
  (table) => [
    uniqueIndex('learner_client_sessions_family_idx').on(table.familyId),
    uniqueIndex('learner_client_sessions_current_refresh_idx')
      .on(table.currentRefreshTokenDigest)
      .where(sql`${table.currentRefreshTokenDigest} is not null`),
    index('learner_client_sessions_account_active_idx').on(table.accountId, table.revokedAt),
    uniqueIndex('learner_client_sessions_active_instance_idx')
      .on(table.accountId, table.channel, table.clientInstanceId)
      .where(sql`${table.clientInstanceId} is not null and ${table.revokedAt} is null`),
    check('learner_client_sessions_security_version_positive', sql`${table.securityVersion} > 0`),
    check(
      'learner_client_sessions_refresh_rotation_nonnegative',
      sql`${table.refreshRotation} >= 0`,
    ),
    check(
      'learner_client_sessions_refresh_shape',
      sql`(
        ${table.channel} = 'wechat'
        and ${table.currentRefreshTokenDigest} is null
        and ${table.refreshIdleExpiresAt} is null
        and ${table.refreshAbsoluteExpiresAt} is null
      ) or (
        ${table.channel} = 'qq'
        and ${table.currentRefreshTokenDigest} is not null
        and ${table.refreshIdleExpiresAt} is not null
        and ${table.refreshAbsoluteExpiresAt} is not null
      )`,
    ),
    check(
      'learner_client_sessions_client_shape',
      sql`(
        ${table.clientInstanceId} is null
        and ${table.clientRuntime} is null
        and ${table.clientPlatform} is null
        and ${table.clientVersion} is null
      ) or (
        ${table.clientInstanceId} is not null
        and ${table.clientRuntime} is not null
        and ${table.clientPlatform} is not null
        and ${table.clientVersion} is not null
        and length(trim(${table.clientVersion})) > 0
      )`,
    ),
  ],
)

export const learnerAccessTokens = pgTable(
  'learner_access_tokens',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => learnerClientSessions.id, { onDelete: 'cascade' }),
    tokenDigest: text('token_digest').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('learner_access_tokens_digest_idx').on(table.tokenDigest),
    index('learner_access_tokens_session_expiry_idx').on(table.sessionId, table.expiresAt),
  ],
)

export const learnerRefreshTokenHistory = pgTable(
  'learner_refresh_token_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => learnerClientSessions.id, { onDelete: 'cascade' }),
    tokenDigest: text('token_digest').notNull(),
    replacementRotation: integer('replacement_rotation').notNull(),
    replacedAt: timestamp('replaced_at', { withTimezone: true }).notNull(),
    graceExpiresAt: timestamp('grace_expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('learner_refresh_token_history_digest_idx').on(table.tokenDigest),
    index('learner_refresh_token_history_session_idx').on(table.sessionId, table.replacedAt),
    check(
      'learner_refresh_token_history_replacement_rotation_positive',
      sql`${table.replacementRotation} > 0`,
    ),
  ],
)

export const learnerOAuthTransactions = pgTable(
  'learner_oauth_transactions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    purpose: learnerOAuthPurpose('purpose').notNull(),
    accountId: uuid('account_id').references(() => learnerAccounts.id, { onDelete: 'cascade' }),
    stateDigest: text('state_digest').notNull(),
    codeChallenge: text('code_challenge').notNull(),
    callbackContext: text('callback_context').notNull(),
    status: learnerOAuthTransactionStatus('status').notNull().default('pending'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('learner_oauth_transactions_state_idx').on(table.stateDigest),
    index('learner_oauth_transactions_expiry_status_idx').on(table.expiresAt, table.status),
    check(
      'learner_oauth_transactions_challenge_shape',
      sql`${table.codeChallenge} ~ '^[A-Za-z0-9_-]{43}$'`,
    ),
    check(
      'learner_oauth_transactions_closure_account_check',
      sql`${table.purpose} = 'login' or ${table.accountId} is not null`,
    ),
  ],
)

export const learnerHandoffCodes = pgTable(
  'learner_handoff_codes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    transactionId: uuid('transaction_id')
      .notNull()
      .references(() => learnerOAuthTransactions.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id, { onDelete: 'cascade' }),
    purpose: learnerOAuthPurpose('purpose').notNull(),
    codeDigest: text('code_digest').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('learner_handoff_codes_transaction_idx').on(table.transactionId),
    uniqueIndex('learner_handoff_codes_digest_idx').on(table.codeDigest),
    index('learner_handoff_codes_expiry_idx').on(table.expiresAt),
  ],
)

export const learnerActionTokens = pgTable(
  'learner_action_tokens',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id, { onDelete: 'cascade' }),
    purpose: learnerActionTokenPurpose('purpose').notNull(),
    closureRequestId: uuid('closure_request_id').references(() => learnerClosureRequests.id, {
      onDelete: 'cascade',
    }),
    channel: learnerClientChannel('channel'),
    tokenDigest: text('token_digest').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('learner_action_tokens_digest_idx').on(table.tokenDigest),
    index('learner_action_tokens_account_purpose_idx').on(table.accountId, table.purpose),
    check(
      'learner_action_tokens_purpose_shape',
      sql`(
        ${table.purpose} = 'closure_reauth'
        and ${table.closureRequestId} is null
        and ${table.channel} is null
      ) or (
        ${table.purpose} = 'closure_cancel'
        and ${table.closureRequestId} is not null
        and ${table.channel} is not null
      )`,
    ),
  ],
)

export const learnerClosureRequests = pgTable(
  'learner_closure_requests',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id),
    priorStatus: learnerClosurePriorStatus('prior_status').notNull(),
    status: learnerClosureRequestStatus('status').notNull().default('pending'),
    scheduledFor: timestamp('scheduled_for', { withTimezone: true }).notNull(),
    finalizationAvailableAt: timestamp('finalization_available_at', {
      withTimezone: true,
    }).notNull(),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    finalizingAt: timestamp('finalizing_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    attempts: integer('attempts').notNull().default(0),
    lastFailureCode: text('last_failure_code'),
  },
  (table) => [
    uniqueIndex('learner_closure_requests_pending_account_idx')
      .on(table.accountId)
      .where(sql`${table.status} in ('pending', 'finalizing')`),
    index('learner_closure_requests_due_idx').on(table.status, table.finalizationAvailableAt),
    check('learner_closure_requests_attempts_nonnegative', sql`${table.attempts} >= 0`),
  ],
)

export const learnerClosureParticipantStates = pgTable(
  'learner_closure_participant_states',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    closureRequestId: uuid('closure_request_id')
      .notNull()
      .references(() => learnerClosureRequests.id, { onDelete: 'cascade' }),
    participantKey: text('participant_key').notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    attempts: integer('attempts').notNull().default(0),
    lastFailureCode: text('last_failure_code'),
  },
  (table) => [
    uniqueIndex('learner_closure_participants_request_key_idx').on(
      table.closureRequestId,
      table.participantKey,
    ),
    check(
      'learner_closure_participants_key_not_blank',
      sql`length(trim(${table.participantKey})) > 0`,
    ),
    check('learner_closure_participants_attempts_nonnegative', sql`${table.attempts} >= 0`),
  ],
)

export const learnerAnonymousClosureFacts = pgTable('learner_anonymous_closure_facts', {
  tombstoneAccountId: uuid('tombstone_account_id')
    .primaryKey()
    .references(() => learnerAccounts.id),
  closureRequestId: uuid('closure_request_id')
    .notNull()
    .unique()
    .references(() => learnerClosureRequests.id),
  closedAt: timestamp('closed_at', { withTimezone: true }).notNull(),
})

export const learnerIdempotencyKeys = pgTable(
  'learner_idempotency_keys',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id, { onDelete: 'cascade' }),
    operation: text('operation').notNull(),
    keyDigest: text('key_digest').notNull(),
    requestDigest: text('request_digest').notNull(),
    response: jsonb('response').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('learner_idempotency_keys_account_operation_key_idx').on(
      table.accountId,
      table.operation,
      table.keyDigest,
    ),
    index('learner_idempotency_keys_expiry_idx').on(table.expiresAt),
  ],
)

export const learnerIdentityEvents = pgTable(
  'learner_identity_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id').references(() => learnerAccounts.id, { onDelete: 'set null' }),
    actor: learnerIdentityEventActor('actor').notNull(),
    actorAdminUserId: text('actor_admin_user_id').references(() => adminUsers.id),
    action: text('action').notNull(),
    sessionId: uuid('session_id').references(() => learnerClientSessions.id, {
      onDelete: 'set null',
    }),
    internalReason: text('internal_reason'),
    requestId: text('request_id'),
    ipAddress: inet('ip_address'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    retainUntil: timestamp('retain_until', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('learner_identity_events_account_occurred_idx').on(table.accountId, table.occurredAt),
    index('learner_identity_events_retention_idx').on(table.retainUntil),
    check('learner_identity_events_action_not_blank', sql`length(trim(${table.action})) > 0`),
    check(
      'learner_identity_events_actor_shape',
      sql`(
        ${table.actor} = 'admin' and ${table.actorAdminUserId} is not null
      ) or (
        ${table.actor} <> 'admin' and ${table.actorAdminUserId} is null
      )`,
    ),
  ],
)
