import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import type { ContentActor } from '@/modules/content/service-contracts'
import { createTestContentTheme } from './fixtures/content-theme'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'

if (process.env.CONTEXTA_DATABASE_NAME !== 'contexta_test' || !process.env.CONTEXTA_TEST_SCHEMA) {
  throw new Error('Word list integration tests require the isolated contexta_test configuration')
}
const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) throw new Error('DATABASE_URL is required for word list integration tests')
process.env.BETTER_AUTH_SECRET ??= 'word-list-integration-secret-at-least-32-characters'
const sql = postgres(databaseUrl, { max: 1, prepare: false })

let content: typeof import('@/modules/content/service')
let ttsQuery: typeof import('@/modules/content/tts/admin-query')
let adminUserId = ''
const actor = (): ContentActor => ({ adminUserId, role: 'admin', requestId: 'req_word_list' })

async function insertWord(lemma: string) {
  const id = randomUUID()
  await sql`insert into words(id,lemma,normalized_lemma,created_by_admin_user_id)
    values (${id},${lemma},${lemma.toLowerCase()},${adminUserId})`
  return id
}

async function bindPronunciation({
  wordId,
  accent,
  sourceTextHash,
  bindingVersion = 1,
  status = 'active',
}: {
  wordId: string
  accent: 'american' | 'british'
  sourceTextHash: string
  bindingVersion?: number
  status?: 'active' | 'stale' | 'superseded'
}) {
  const assetId = randomUUID(),
    jobId = randomUUID(),
    itemId = randomUUID(),
    sha256 = `${assetId}${itemId}`.replaceAll('-', '').slice(0, 64)
  const slotKey = accent === 'american' ? 'word.pronunciation.us' : 'word.pronunciation.uk'
  await sql`insert into audio_assets(id,storage_backend,bucket_role,object_key,sha256,mime_type,byte_size,duration_ms,source_type,source_ref_id)
    values (${assetId},'fake','media',${`audio/list/${assetId}.mp3`},${sha256},'audio/mpeg',1,800,'external_import',${itemId})`
  await sql`insert into tts_import_jobs(id,status,storage_backend,bucket_role,object_key,sha256,mime_type,byte_size,requested_by_admin_user_id,available_at)
    values (${jobId},'succeeded','fake','transfer',${`imports/${jobId}.zip`},${'a'.repeat(64)},'application/zip',1,${adminUserId},now())`
  await sql`insert into tts_import_items(id,tts_import_job_id,manifest_item_id,word_id,slot_instance_key,source_text_hash,status)
    values (${itemId},${jobId},${randomUUID()},${wordId},${slotKey},${sourceTextHash},'succeeded')`
  await sql`insert into word_pronunciation_bindings(word_id,accent,source_text_hash,binding_version,audio_asset_id,bound_by_tts_import_item_id,status)
    values (${wordId},${accent},${sourceTextHash},${bindingVersion},${assetId},${itemId},${status})`
  return assetId
}

beforeAll(async () => {
  content = await import('@/modules/content/service')
  ttsQuery = await import('@/modules/content/tts/admin-query')
  const [admin] = await sql<{ id: string }[]>`
    select id from admin_users where role = 'admin' order by created_at limit 1
  `
  if (!admin) throw new Error('The integration database requires a bootstrap administrator')
  adminUserId = admin.id
})

afterAll(async () => {
  await sql.end()
})

describe('word list search', () => {
  it('finds exactly the listed words when several are entered, and substrings for one', async () => {
    const prefix = randomUUID()
    const alpha = await insertWord(`${prefix}-Alpha`)
    const beta = await insertWord(`${prefix}-beta`)
    const alphabet = await insertWord(`${prefix}-alphabet`)
    const several = ` ${prefix.toUpperCase()}-ALPHA，${prefix}-beta ; ${prefix}-missing `

    for (const list of [content.listBaseWords, content.listWords]) {
      const exact = await list({ query: several }, actor())
      expect(new Set(exact.items.map((word) => word.id))).toEqual(new Set([alpha, beta]))
      const substring = await list({ query: `${prefix}-alpha` }, actor())
      expect(new Set(substring.items.map((word) => word.id))).toEqual(new Set([alpha, alphabet]))
      // A trailing separator leaves one entry, which still searches by substring.
      expect((await list({ query: `${prefix}-alpha,` }, actor())).total).toBe(2)
    }
  })
})

describe('word pronunciation audio for list rows', () => {
  it('plays the current US and UK word bindings and omits stale or mismatched audio', async () => {
    const purpose = await ensureTestLearningPurpose(sql)
    const themes = [
      await createTestContentTheme(sql, adminUserId),
      await createTestContentTheme(sql, adminUserId),
    ]
    const lemma = `audio-${randomUUID()}`
    const silentLemma = `silent-${randomUUID()}`
    const wordId = await insertWord(lemma)
    const silentWordId = await insertWord(silentLemma)
    const revisionIds: string[] = []
    for (const theme of themes) {
      const revisionId = randomUUID()
      await sql`insert into word_revisions(id,word_id,purpose_id,theme_id,theme_scope_revision_id,
        revision_number,status,created_by_admin_user_id)
        values (${revisionId},${wordId},${purpose.id},${theme.themeId},${theme.scopeId},1,'approved',${adminUserId})`
      revisionIds.push(revisionId)
    }
    const sourceTextHash = stableGenerationHash(lemma)
    await bindPronunciation({ wordId, accent: 'american', sourceTextHash, status: 'superseded' })
    const latestUs = await bindPronunciation({
      wordId,
      accent: 'american',
      sourceTextHash,
      bindingVersion: 2,
    })
    const uk = await bindPronunciation({ wordId, accent: 'british', sourceTextHash })
    await bindPronunciation({
      wordId: silentWordId,
      accent: 'american',
      sourceTextHash: stableGenerationHash(silentLemma),
      status: 'stale',
    })
    await bindPronunciation({
      wordId: silentWordId,
      accent: 'british',
      sourceTextHash: stableGenerationHash('old lemma'),
    })
    // Give both lines a content standard and a reading so the list can tell what audio they need.
    for (const revisionId of revisionIds) {
      await sql`update word_revisions set content_standard_key = 'test', content_standard_version = '1',
        content_hash = ${'c'.repeat(64)} where id = ${revisionId}`
      await sql`insert into revision_content_modules(id,word_revision_id,module_key,module_type,
        schema_version,position,payload,content_hash)
        values (${randomUUID()},${revisionId},'anchor-reading','anchor-reading','test',1,
          ${sql.json({ contextKey: 'ctx', title: { en: 'Title' }, paragraphs: [{ textEn: 'Text.' }] })},
          ${'d'.repeat(64)})`
    }

    expect(await ttsQuery.listWordPronunciationAudio([wordId, silentWordId], actor())).toEqual({
      [wordId]: [
        {
          slotKey: 'word.pronunciation.us',
          label: '单词美音',
          playbackPath: `/dashboard/audio-assets/${latestUs}/playback`,
        },
        {
          slotKey: 'word.pronunciation.uk',
          label: '单词英音',
          playbackPath: `/dashboard/audio-assets/${uk}/playback`,
        },
      ],
    })
    expect(await ttsQuery.listWordPronunciationAudio([], actor())).toEqual({})

    // Both lines use the code-defined audio slots. Fake speech has no British default.
    const listed = await content.listWords({ query: lemma }, actor())
    const slotsByRevision = new Map(
      listed.items[0]?.purposes.map((row) => [row.revisionId, row.audioSlots]),
    )
    expect(slotsByRevision.size).toBe(2)
    for (const revisionId of revisionIds) {
      expect(slotsByRevision.get(revisionId)).toEqual([
        { slotKey: 'word.pronunciation.us', accent: 'american' },
        { slotKey: 'card.reading', accent: 'american' },
      ])
    }
  })
})
