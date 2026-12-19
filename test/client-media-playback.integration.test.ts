import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDeterministicFakeWav } from '@/lib/fakes/deterministic-audio'
import { createMediaPlaybackService } from '@/modules/client-api/media-playback-service'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import type { ReleaseContentSnapshotV3 } from '@/modules/content/release/contracts'
import {
  FakeObjectStorageProvider,
  resetFakeObjectStorage,
  sha256Bytes,
} from '@/modules/object-storage'
import { createTestContentTheme } from './fixtures/content-theme'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'

function requireEnvironment(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for Client media playback integration tests`)
  return value
}

const host = requireEnvironment('CONTEXTA_DATABASE_HOST')
const port = requireEnvironment('CONTEXTA_DATABASE_PORT')
const database = requireEnvironment('CONTEXTA_DATABASE_NAME')
const appRole = requireEnvironment('CONTEXTA_APP_ROLE')
const appPassword = requireEnvironment('CONTEXTA_APP_PASSWORD')
const migratorRole = requireEnvironment('CONTEXTA_MIGRATOR_ROLE')
const migratorPassword = requireEnvironment('CONTEXTA_MIGRATOR_PASSWORD')

if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
  throw new Error('Client media playback integration tests require local PostgreSQL')
}

function connectionUrl(role: string, password: string): string {
  const url = new URL('postgres://localhost')
  url.username = role
  url.password = password
  url.hostname = host
  url.port = port
  url.pathname = database
  url.searchParams.set('search_path', process.env.CONTEXTA_TEST_SCHEMA ?? 'public')
  return url.toString()
}

const appUrl = connectionUrl(appRole, appPassword)
const migratorUrl = connectionUrl(migratorRole, migratorPassword)
process.env.DATABASE_URL = appUrl
process.env.BETTER_AUTH_SECRET ??= 'client-media-playback-integration-secret'

const appSql = postgres(appUrl, { max: 3, prepare: false })
const migratorSql = postgres(migratorUrl, { max: 1, prepare: false })
const storage = new FakeObjectStorageProvider()
const testStartedAt = new Date()
const fixture = {
  adminId: '',
  sourceId: '',
  themeId: '',
  scopeId: '',
  wordbookId: '',
  wordId: '',
  revisionId: '',
  releaseId: '',
  releaseItemId: '',
  accountId: '',
  otherAccountId: '',
  trainingSessionId: '',
  audioAssetId: randomUUID(),
  objectKey: '',
  snapshot: null as ReleaseContentSnapshotV3 | null,
}

type PlaybackRepositoryModule = typeof import('@/modules/client-api/media-playback-repository')
let playbackRepositoryModule: PlaybackRepositoryModule

/** Newly activated items are v3 (ADR 0096); playback must accept every audio-bearing version. */
function snapshot(): ReleaseContentSnapshotV3 {
  const questionId = randomUUID()
  return {
    schemaVersion: 'release-content-snapshot.v3',
    word: { wordId: fixture.wordId, lemma: 'playback-integration' },
    revision: { revisionId: fixture.revisionId, contentHash: 'a'.repeat(64) },
    learningPriority: 'high',
    learningPriorityAssessmentId: null,
    relatedVocabulary: [],
    card: {
      pronunciation: {
        general: '/test/',
        british: '/test/',
        american: '/test/',
        britishAudioAssetId: fixture.audioAssetId,
        americanAudioAssetId: null,
      },
      senses: [
        {
          senseId: randomUUID(),
          position: 1,
          partOfSpeech: 'noun',
          definitionZh: '播放测试',
          definitionEn: null,
          usageNoteZh: null,
          examples: [],
        },
      ],
      reading: {
        title: { en: 'Playback', zh: '播放' },
        paragraphs: [{ position: 1, textEn: 'Playback integration.', translationZh: '播放集成。' }],
        targetOccurrences: [{ paragraph: 1, text: 'Playback' }],
        audioAssetId: null,
      },
    },
    questions: [
      {
        questionId,
        position: 1,
        focus: 'vocabulary_in_context',
        context: {
          text: { en: 'Playback integration.', zh: '播放集成。' },
          targetText: 'Playback',
          audioAssetId: null,
        },
        prompt: { en: 'Is it playable?', zh: '可以播放吗？' },
        explanationZh: '用于测试。',
        evidence: { quote: 'Playback', explanationZh: '直接证据。' },
        senseId: null,
        type: 'true_false',
        answer: true,
      },
    ],
  }
}

beforeAll(async () => {
  playbackRepositoryModule = await import('@/modules/client-api/media-playback-repository')
  resetFakeObjectStorage()
  const [admin] = await appSql<Array<{ id: string }>>`
    select id from admin_users where role = 'admin' order by created_at limit 1
  `
  if (!admin) throw new Error('Client media playback tests require an administrator')
  fixture.adminId = admin.id
  const suffix = randomUUID()
  const [source] = await appSql<Array<{ id: string }>>`
    insert into content_sources (name, kind, license_note, created_by_admin_user_id)
    values (${`Client media ${suffix}`}, 'manual', '集成测试原创来源', ${admin.id})
    returning id
  `
  if (!source) throw new Error('Failed to create Client media source')
  Object.assign(fixture, await createTestContentTheme(appSql, admin.id))
  const purpose = await ensureTestLearningPurpose(appSql)
  const [wordbook] = await appSql<Array<{ id: string }>>`
    insert into wordbooks (
      code, name, title_en, purpose_id, theme_id, cover_preset_key, created_by_admin_user_id
    ) values (
      ${`client-media-${suffix}`}, 'Client Media 词本', 'Client Media Wordbook',
      ${purpose.id}, ${fixture.themeId}, 'arch-book', ${admin.id}
    ) returning id
  `
  if (!source || !wordbook) throw new Error('Failed to create Client media scope')
  fixture.sourceId = source.id
  fixture.wordbookId = wordbook.id
  const [word] = await appSql<Array<{ id: string }>>`
    insert into words (lemma, normalized_lemma, created_by_admin_user_id)
    values (${`playback-${suffix}`}, ${`playback-${suffix}`}, ${admin.id})
    returning id
  `
  if (!word) throw new Error('Failed to create Client media Word')
  fixture.wordId = word.id
  const [revision] = await appSql<Array<{ id: string }>>`
    insert into word_revisions (
      word_id, purpose_id, theme_id, theme_scope_revision_id, creation_method, revision_number, status, content_hash, created_by_admin_user_id,
      approved_by_admin_user_id, approved_at
    ) values (
      ${word.id}, ${purpose.id}, ${fixture.themeId}, ${fixture.scopeId}, 'manual', 1, 'approved', ${'a'.repeat(64)}, ${admin.id}, ${admin.id}, now()
    )
    returning id
  `
  if (!revision) throw new Error('Failed to create Client media Revision')
  fixture.revisionId = revision.id
  await appSql`
    insert into wordbook_words (wordbook_id, word_id, position, created_by_admin_user_id)
    values (${wordbook.id}, ${word.id}, 1, ${admin.id})
  `

  const bytes = createDeterministicFakeWav(suffix)
  fixture.objectKey = `tts/fake/${sha256Bytes(bytes)}.wav`
  const stored = await storage.putImmutable({
    bucketRole: 'media',
    objectKey: fixture.objectKey,
    bytes,
    mimeType: 'audio/wav',
  })
  await appSql`
    insert into audio_assets (
      id, storage_backend, bucket_role, object_key, sha256, mime_type, byte_size,
      duration_ms, source_type, source_ref_id
    ) values (
      ${fixture.audioAssetId}, ${stored.storageBackend}, ${stored.bucketRole}, ${stored.objectKey},
      ${stored.sha256}, ${stored.mimeType}, ${stored.byteSize}, 240, 'external_import', ${randomUUID()}
    )
  `
  const [release] = await appSql<Array<{ id: string }>>`
    insert into wordbook_releases (
      wordbook_id, environment, version, status, release_notes,
      activated_at, created_by_admin_user_id, activated_by_admin_user_id
    ) values (
      ${wordbook.id}, 'local', 1, 'active', 'Client media integration',
      now(), ${admin.id}, ${admin.id}
    ) returning id
  `
  if (!release) throw new Error('Failed to create Client media Release')
  fixture.releaseId = release.id
  fixture.snapshot = snapshot()
  const [releaseItem] = await appSql<Array<{ id: string }>>`
    insert into wordbook_release_items (
      release_id, word_id, word_revision_id, position, snapshot_schema_version,
      snapshot_hash, content_snapshot, frozen_at
    ) values (
      ${release.id}, ${word.id}, ${revision.id}, 1, ${fixture.snapshot.schemaVersion},
      ${stableGenerationHash(fixture.snapshot)}, ${appSql.json(fixture.snapshot)}, now()
    ) returning id
  `
  if (!releaseItem) throw new Error('Failed to create Client media Release Item')
  fixture.releaseItemId = releaseItem.id
  const [account, otherAccount] = await Promise.all([
    appSql<Array<{ id: string }>>`insert into learner_accounts default values returning id`,
    appSql<Array<{ id: string }>>`insert into learner_accounts default values returning id`,
  ])
  if (!account[0] || !otherAccount[0]) throw new Error('Failed to create media learner accounts')
  fixture.accountId = account[0].id
  fixture.otherAccountId = otherAccount[0].id
  const [trainingSession] = await appSql<Array<{ id: string }>>`
    insert into learning_training_sessions (
      account_id, environment, wordbook_id, word_id, release_id, release_item_id,
      word_revision_id, snapshot_schema_version, snapshot_hash, content_snapshot,
      purpose, question_count, status
    ) values (
      ${fixture.accountId}, 'local', ${wordbook.id}, ${word.id}, ${release.id}, ${releaseItem.id},
      ${revision.id}, ${fixture.snapshot.schemaVersion}, ${stableGenerationHash(fixture.snapshot)},
      ${appSql.json(fixture.snapshot)}, 'practice', 1, 'in_progress'
    ) returning id
  `
  if (!trainingSession) throw new Error('Failed to create frozen Training Session')
  fixture.trainingSessionId = trainingSession.id
})

afterAll(async () => {
  await migratorSql`delete from audio_playback_rate_limits where updated_at >= ${testStartedAt}`
  if (fixture.trainingSessionId) {
    await migratorSql`delete from learning_training_sessions where id = ${fixture.trainingSessionId}`
  }
  if (fixture.releaseId) {
    await migratorSql`delete from release_revocations where release_id = ${fixture.releaseId}`
    await migratorSql`delete from wordbook_release_items where release_id = ${fixture.releaseId}`
    await migratorSql`delete from wordbook_releases where id = ${fixture.releaseId}`
  }
  if (fixture.wordbookId) {
    await migratorSql`delete from wordbook_words where wordbook_id = ${fixture.wordbookId}`
    await migratorSql`delete from wordbooks where id = ${fixture.wordbookId}`
  }
  if (fixture.revisionId) {
    await migratorSql`delete from word_revisions where id = ${fixture.revisionId}`
  }
  if (fixture.wordId) await migratorSql`delete from words where id = ${fixture.wordId}`
  if (fixture.sourceId)
    if (fixture.audioAssetId) {
      // Owned theme history is removed by the isolated schema teardown.
      await migratorSql`delete from audio_assets where id = ${fixture.audioAssetId}`
    }
  for (const accountId of [fixture.accountId, fixture.otherAccountId].filter(Boolean)) {
    await migratorSql`delete from learner_accounts where id = ${accountId}`
  }
  await appSql.end()
  await migratorSql.end()
  const databaseClient = await import('@/db/client')
  await databaseClient.sql.end()
  resetFakeObjectStorage()
})

describe('Client media playback PostgreSQL seams', () => {
  it('authorizes an Active Release and then only the owning valid frozen Session', async () => {
    const repository = playbackRepositoryModule.createDrizzleAudioPlaybackRepository()
    await expect(
      repository.authorize({
        accountId: fixture.otherAccountId,
        environment: 'local',
        audioAssetId: fixture.audioAssetId,
      }),
    ).resolves.toMatchObject({ status: 'authorized', source: 'active_release' })

    await appSql`
      update wordbook_releases
      set status = 'inactive', deactivated_at = now(), updated_at = now()
      where id = ${fixture.releaseId}
    `
    await expect(
      repository.authorize({
        accountId: fixture.accountId,
        environment: 'local',
        audioAssetId: fixture.audioAssetId,
      }),
    ).resolves.toMatchObject({ status: 'authorized', source: 'training_session' })
    await expect(
      repository.authorize({
        accountId: fixture.otherAccountId,
        environment: 'local',
        audioAssetId: fixture.audioAssetId,
      }),
    ).resolves.toEqual({ status: 'unavailable' })

    await appSql`
      update learning_training_sessions
      set status = 'completed', completed_at = now(), updated_at = now()
      where id = ${fixture.trainingSessionId}
    `
    await expect(
      repository.authorize({
        accountId: fixture.accountId,
        environment: 'local',
        audioAssetId: fixture.audioAssetId,
      }),
    ).resolves.toEqual({ status: 'unavailable' })

    await appSql`
      insert into release_revocations (
        release_id, reason_category, explanation, confirmed_wordbook_name,
        revoked_by_admin_user_id, revoked_at
      ) values (
        ${fixture.releaseId}, 'content_integrity', 'Client media integration revocation.',
        'Client Media 词本', ${fixture.adminId}, now()
      )
    `
    await appSql`
      update learning_training_sessions
      set status = 'revoked', completed_at = null, revoked_at = now(), updated_at = now()
      where id = ${fixture.trainingSessionId}
    `
    await expect(
      repository.authorize({
        accountId: fixture.accountId,
        environment: 'local',
        audioAssetId: fixture.audioAssetId,
      }),
    ).resolves.toEqual({ status: 'revoked' })
  })

  it('persists three-dimensional rate counters and only redacted denial references', async () => {
    await migratorSql`delete from release_revocations where release_id = ${fixture.releaseId}`
    await appSql`
      update learning_training_sessions
      set status = 'in_progress', completed_at = null, revoked_at = null, updated_at = now()
      where id = ${fixture.trainingSessionId}
    `
    const repository = playbackRepositoryModule.createDrizzleAudioPlaybackRepository()
    const mediaPlayback = createMediaPlaybackService({
      environment: 'local',
      rateLimitDigestKey: 'integration-media-rate-limit-key',
      repository,
      storage,
      rateLimits: { account: 1, client_session: 10, network: 10 },
    })
    const input = {
      accountId: fixture.accountId,
      clientSessionId: randomUUID(),
      networkSource: `test-network-${randomUUID()}`,
      audioAssetId: fixture.audioAssetId,
    }

    await expect(mediaPlayback.issueAudioPlayback(input)).resolves.toMatchObject({
      audioAssetId: fixture.audioAssetId,
      playbackUrl: expect.stringContaining('object-storage.invalid'),
    })
    await expect(mediaPlayback.issueAudioPlayback(input)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    })

    const counters = await appSql<Array<{ scope: string; requestCount: number }>>`
      select scope, request_count as "requestCount"
      from audio_playback_rate_limits
      where updated_at >= ${testStartedAt}
      order by scope
    `
    expect(counters).toEqual([
      { scope: 'account', requestCount: 2 },
      { scope: 'client_session', requestCount: 2 },
      { scope: 'network', requestCount: 2 },
    ])
    const [event] = await appSql<Array<{ metadata: Record<string, unknown> }>>`
      select metadata from audit_logs
      where action = 'client.audio_playback.rate_limited' and created_at >= ${testStartedAt}
      order by created_at desc limit 1
    `
    expect(event?.metadata).toMatchObject({ reason: 'account' })
    const serialized = JSON.stringify(event?.metadata)
    expect(serialized).not.toContain(input.accountId)
    expect(serialized).not.toContain(input.clientSessionId)
    expect(serialized).not.toContain(input.networkSource)
    expect(serialized).not.toContain(input.audioAssetId)
  })
})
