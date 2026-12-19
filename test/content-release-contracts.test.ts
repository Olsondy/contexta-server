import { describe, expect, it } from 'vitest'
import {
  diffReleaseItems,
  releaseContentSnapshotV1Schema,
  releaseContentSnapshotV2Schema,
} from '@/modules/content/release/contracts'
import {
  getWordbookCoverPreset,
  wordbookCoverPresetKeySchema,
  wordbookCoverPresets,
} from '@/modules/content/wordbook-cover-presets'

describe('content release contracts', () => {
  it('only resolves registered, server-owned cover assets', () => {
    expect(wordbookCoverPresets.length).toBeGreaterThanOrEqual(6)
    expect(getWordbookCoverPreset('arch-book').url).toMatch(/^\/wordbook-covers\//)
    expect(() => wordbookCoverPresetKeySchema.parse('https://example.com/cover.png')).toThrow()
  })

  it('keeps release snapshots free of transport and generation governance fields', () => {
    const parsed = releaseContentSnapshotV1Schema.parse({
      schemaVersion: 'release-content-snapshot.v1',
      word: { wordId: crypto.randomUUID(), lemma: 'ubiquitous' },
      revision: { revisionId: crypto.randomUUID(), contentHash: 'a'.repeat(64) },
      learningPriority: 'high',
      card: {
        pronunciation: { general: '/juːˈbɪkwɪtəs/', british: null, american: null },
        senses: [],
        reading: {
          title: { en: 'Everywhere', zh: '无处不在' },
          paragraphs: [
            {
              position: 1,
              textEn: 'Ubiquitous tools shape daily study.',
              translationZh: '工具影响学习。',
            },
          ],
          targetOccurrences: [{ paragraph: 1, text: 'Ubiquitous' }],
        },
      },
      questions: [],
    })
    expect(parsed).not.toHaveProperty('requestId')
    expect(parsed).not.toHaveProperty('provider')
    expect(parsed.learningPriority).not.toHaveProperty('reasonZh')
  })

  it('requires nullable audio references at every v2 delivery position', () => {
    const assetId = crypto.randomUUID()
    const parsed = releaseContentSnapshotV2Schema.parse({
      schemaVersion: 'release-content-snapshot.v2',
      word: { wordId: crypto.randomUUID(), lemma: 'ubiquitous' },
      revision: { revisionId: crypto.randomUUID(), contentHash: 'a'.repeat(64) },
      learningPriority: 'high',
      card: {
        pronunciation: {
          general: '/u/',
          british: '/uk/',
          american: '/us/',
          britishAudioAssetId: assetId,
          americanAudioAssetId: assetId,
        },
        senses: [],
        reading: {
          title: { en: 'Everywhere', zh: '无处不在' },
          paragraphs: [
            { position: 1, textEn: 'Ubiquitous tools.', translationZh: '工具无处不在。' },
          ],
          targetOccurrences: [{ paragraph: 1, text: 'Ubiquitous' }],
          audioAssetId: assetId,
        },
      },
      questions: [
        {
          questionId: crypto.randomUUID(),
          position: 1,
          focus: 'reading_comprehension',
          context: {
            text: { en: 'Ubiquitous tools.', zh: '工具无处不在。' },
            targetText: 'Ubiquitous',
            audioAssetId: assetId,
          },
          prompt: { en: 'True?', zh: '正确吗？' },
          explanationZh: '正确。',
          evidence: { quote: 'Ubiquitous', explanationZh: '原文证据。' },
          senseId: null,
          type: 'true_false',
          answer: true,
        },
      ],
    })
    expect(parsed.card.reading.audioAssetId).toBe(assetId)
    expect(parsed.questions[0]?.context.audioAssetId).toBe(assetId)
  })

  it('reports additions, removals, revision changes and order changes', () => {
    const diff = diffReleaseItems(
      [
        { wordId: 'a', revisionId: 'r1', position: 1 },
        { wordId: 'b', revisionId: 'r2', position: 2 },
        { wordId: 'c', revisionId: 'r3', position: 3 },
      ],
      [
        { wordId: 'b', revisionId: 'r2-next', position: 1 },
        { wordId: 'a', revisionId: 'r1', position: 2 },
        { wordId: 'd', revisionId: 'r4', position: 3 },
      ],
    )
    expect(diff.added).toEqual(['d'])
    expect(diff.removed).toEqual(['c'])
    expect(diff.revisionChanged).toEqual([{ wordId: 'b', from: 'r2', to: 'r2-next' }])
    expect(diff.orderChanged).toEqual([
      { wordId: 'a', from: 1, to: 2 },
      { wordId: 'b', from: 2, to: 1 },
    ])
  })
})
