import { unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import {
  assignTtsExportAudioFiles,
  buildTtsExportManifestJson,
  buildTtsExportZip,
  parseTtsExportManifestJson,
  type TtsExportManifestRow,
  ttsBulkExportScopeSchema,
  ttsBulkExportScopeSnapshotSchema,
} from '@/modules/content/tts/export-contracts'

const signingSecret = 'tts-export-contract-test-secret-at-least-32-characters'

const rows: TtsExportManifestRow[] = [
  {
    itemId: '11111111-1111-4111-8111-111111111111',
    revisionId: '22222222-2222-4222-8222-222222222222',
    word: 'plan',
    revisionNumber: 3,
    contentType: 'word.pronunciation.us',
    slotInstanceKey: 'word.pronunciation.us',
    language: 'en',
    accent: 'american',
    contentRef: null,
    sourceTextHash: 'a'.repeat(64),
    text: 'plan',
    audioFile: 'audio/plan/v3/pron/us.mp3',
  },
  {
    itemId: '33333333-3333-4333-8333-333333333333',
    revisionId: '22222222-2222-4222-8222-222222222222',
    word: 'plan',
    revisionNumber: 3,
    contentType: 'question.context',
    slotInstanceKey: 'question.context:q-1',
    language: 'en',
    accent: 'british',
    contentRef: 'q-1',
    sourceTextHash: 'b'.repeat(64),
    text: 'A plan, "quoted"\nsecond line',
    audioFile: 'audio/plan/v3/questions/question-1.mp3',
  },
]

describe('fixed TTS export package', () => {
  it('reads historical job snapshots without retaining the retired source filter', () => {
    const snapshot = {
      kind: 'word_filter',
      sourceId: '11111111-1111-4111-8111-111111111111',
      purposeId: '22222222-2222-4222-8222-222222222222',
      themeId: '33333333-3333-4333-8333-333333333333',
      query: 'plan',
      archived: 'active',
    }
    const { sourceId, ...scope } = snapshot
    expect(ttsBulkExportScopeSnapshotSchema.parse(snapshot)).toEqual(scope)
    expect(snapshot.sourceId).toBe(sourceId)
    expect(ttsBulkExportScopeSchema.safeParse(snapshot).success).toBe(false)
    expect(ttsBulkExportScopeSchema.parse(scope)).toEqual(scope)
  })

  it('still rejects invalid or unknown snapshot fields', () => {
    expect(
      ttsBulkExportScopeSnapshotSchema.safeParse({ kind: 'word_filter', themeId: 'invalid' })
        .success,
    ).toBe(false)
    expect(
      ttsBulkExportScopeSnapshotSchema.safeParse({ kind: 'word_filter', unexpected: true }).success,
    ).toBe(false)
  })

  it('builds a deterministic ZIP containing only the manifest and empty audio directory', () => {
    const first = buildTtsExportZip(rows, signingSecret)
    const second = buildTtsExportZip(rows, signingSecret)
    expect(first).toEqual(second)

    const files = unzipSync(first)
    expect(Object.keys(files).sort()).toEqual(['audio/', 'manifest.json', 'manifest.sig'])
    expect(files['audio/']).toHaveLength(0)
    expect(Buffer.from(files['manifest.json'] ?? new Uint8Array()).toString('utf8')).toBe(
      buildTtsExportManifestJson(rows),
    )
  })

  it('groups audio slots by content version and states each slot accent', () => {
    const json = buildTtsExportManifestJson(rows)
    expect(JSON.parse(json)).toMatchObject({
      schemaVersion: 'tts-export-package.v2',
      entries: [
        {
          revisionId: '22222222-2222-4222-8222-222222222222',
          word: 'plan',
          revisionNumber: 3,
          directory: 'audio/plan/v3',
          items: [
            { accent: 'american', contentRef: null, audioFile: 'audio/plan/v3/pron/us.mp3' },
            { accent: 'british', contentRef: 'q-1' },
          ],
        },
      ],
    })
    expect(parseTtsExportManifestJson(json)).toEqual(rows)
    expect(json).not.toContain('providerCode')
    expect(json).not.toContain('voiceCode')
  })

  it('lays audio out by word, content version and slot type', () => {
    const slot = (
      word: string,
      revisionId: string,
      revisionNumber: number,
      contentType: TtsExportManifestRow['contentType'],
    ) => ({ word, revisionId, revisionNumber, contentType })
    const files = assignTtsExportAudioFiles([
      slot('plan', 'r1', 3, 'word.pronunciation.us'),
      slot('plan', 'r1', 3, 'word.pronunciation.uk'),
      slot('plan', 'r1', 3, 'card.reading'),
      slot('plan', 'r1', 3, 'question.context'),
      slot('plan', 'r1', 3, 'question.context'),
      // Another content version of the same word shares the word folder.
      slot('plan', 'r2', 4, 'question.context'),
      // Another purpose or theme restarts numbering, so its v3 gets its own folder.
      slot('plan', 'r6', 3, 'word.pronunciation.us'),
      // Different words that reduce to one folder name are kept apart.
      slot('Plan!', 'r3', 1, 'word.pronunciation.us'),
      slot('a lot of', 'r4', 1, 'word.pronunciation.us'),
      slot('词', 'r5', 1, 'word.pronunciation.us'),
    ]).map((item) => item.audioFile)
    expect(files).toEqual([
      'audio/plan/v3/pron/us.mp3',
      'audio/plan/v3/pron/uk.mp3',
      'audio/plan/v3/reading/reading-1.mp3',
      'audio/plan/v3/questions/question-1.mp3',
      'audio/plan/v3/questions/question-2.mp3',
      'audio/plan/v4/questions/question-1.mp3',
      'audio/plan/v3-2/pron/us.mp3',
      'audio/plan-2/v1/pron/us.mp3',
      'audio/a-lot-of/v1/pron/us.mp3',
      'audio/word/v1/pron/us.mp3',
    ])
  })
})
