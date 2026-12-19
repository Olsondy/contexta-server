import { describe, expect, it } from 'vitest'
import { deliveryAudioBindingHash } from '@/modules/content/release/audio-delivery'
import { classifyPublishPlan, summarizeMemberAudio } from '@/modules/content/release/publish-plan'
import type { TtsDeliveryReadiness } from '@/modules/content/tts/delivery-readiness'

type Status = 'draft' | 'in_review' | 'approved'

const audio = (...reasons: Array<TtsDeliveryReadiness['items'][number]['reason']>) => ({
  ready: reasons.every((reason) => reason === null),
  reasons: reasons.flatMap((reason) => (reason ? [reason] : [])),
  items: reasons.map((reason, index) => ({
    slotKey: 'card.reading' as const,
    slotInstanceKey: `slot-${index}`,
    accent: 'american' as const,
    contentRef: null,
    sourceTextHash: 'hash',
    audioAssetId: reason === null ? `asset-${index}` : null,
    reason,
  })),
})

function plan(input: {
  members: Array<{
    id: string
    revision?: number
    status?: Status
    active?: boolean
    audio?: TtsDeliveryReadiness
    reviewReady?: boolean
    mock?: boolean
    archived?: boolean
    priority?: 'high' | 'medium' | 'low'
  }>
  published?: Array<{
    id: string
    revision: number
    audio?: TtsDeliveryReadiness
    priority?: 'high' | 'medium' | 'low'
  }>
}) {
  const withRevision = input.members.filter((member) => member.status)
  return classifyPublishPlan({
    publishedItems: (input.published ?? []).map((item) => ({
      wordId: item.id,
      lemma: item.id,
      revisionId: `${item.id}@${item.revision}`,
      revisionNumber: item.revision,
      audioBindingHash: deliveryAudioBindingHash(`${item.id}@${item.revision}`, item.audio),
      learningPriority: item.priority ?? null,
    })),
    members: input.members.map((member, index) => ({
      wordId: member.id,
      lemma: member.id,
      position: index + 1,
      active: member.active ?? true,
    })),
    latestByWord: new Map(
      withRevision.map((member) => [
        member.id,
        {
          revisionId: `${member.id}@${member.revision ?? 1}`,
          revisionNumber: member.revision ?? 1,
          status: member.status as Status,
          wordArchived: member.archived ?? false,
        },
      ]),
    ),
    reviewReadyRevisionIds: new Set(
      withRevision
        .filter((member) => member.reviewReady !== false)
        .map((member) => `${member.id}@${member.revision ?? 1}`),
    ),
    audioByRevision: new Map(
      withRevision.flatMap((member) =>
        member.audio ? [[`${member.id}@${member.revision ?? 1}`, member.audio] as const] : [],
      ),
    ),
    mockRevisionIds: new Set(
      withRevision
        .filter((member) => member.mock)
        .map((member) => `${member.id}@${member.revision ?? 1}`),
    ),
    currentPriorityByWord: new Map(
      input.members.flatMap((member) =>
        member.priority ? [[member.id, member.priority] as const] : [],
      ),
    ),
  })
}

const changes = (result: ReturnType<typeof plan>) =>
  Object.fromEntries(result.entries.map((entry) => [entry.wordId, entry.change]))

describe('wordbook publish plan', () => {
  it('takes every ready member on a first release, in wordbook order', () => {
    const result = plan({
      members: [
        { id: 'b', status: 'approved' },
        { id: 'a', status: 'approved', audio: audio(null, null) },
        { id: 'c', status: 'in_review' },
        { id: 'd', status: 'draft' },
        { id: 'e' },
      ],
    })
    expect(result.publishWordIds).toEqual(['b', 'a'])
    expect(changes(result)).toEqual({ b: 'add', a: 'add', c: 'none', d: 'none', e: 'none' })
    expect(result.counts).toMatchObject({ members: 5, add: 2, inReview: 1, remove: 0 })
    expect(result.hasChanges).toBe(true)
    expect(result.entries.find((entry) => entry.wordId === 'e')?.blockers).toEqual(['no_revision'])
  })

  it('reports nothing to publish when the release already matches the wordbook', () => {
    const result = plan({
      members: [{ id: 'a', status: 'approved' }],
      published: [{ id: 'a', revision: 1 }],
    })
    expect(changes(result)).toEqual({ a: 'keep' })
    expect(result.hasChanges).toBe(false)
  })

  it('adds new members, updates newer approved content and drops removed members', () => {
    const result = plan({
      members: [
        { id: 'keep', status: 'approved' },
        { id: 'update', status: 'approved', revision: 2 },
        { id: 'gone', status: 'approved', active: false },
        { id: 'new', status: 'approved' },
      ],
      published: [
        { id: 'keep', revision: 1 },
        { id: 'update', revision: 1 },
        { id: 'gone', revision: 1 },
      ],
    })
    expect(changes(result)).toEqual({ keep: 'keep', update: 'update', new: 'add', gone: 'remove' })
    expect(result.publishWordIds).toEqual(['keep', 'update', 'new'])
    expect(result.counts).toMatchObject({ members: 3, add: 1, update: 1, keep: 1, remove: 1 })
    expect(result.entries.find((entry) => entry.wordId === 'gone')).toMatchObject({
      inWordbook: false,
      blockers: [],
    })
  })

  it('publishes missing and stale audio, but holds back bound audio integrity failures', () => {
    const result = plan({
      members: [
        { id: 'missing', status: 'approved', audio: audio('audio_missing', null, 'audio_missing') },
        { id: 'stale', status: 'approved', audio: audio('audio_stale') },
        { id: 'broken', status: 'approved', audio: audio('audio_object_missing') },
        { id: 'draft', status: 'draft', audio: audio('audio_missing') },
      ],
    })
    expect(result.publishWordIds).toEqual(['missing', 'stale'])
    expect(result.entries.map((entry) => [entry.audio, entry.audioGaps])).toEqual([
      ['missing', 2],
      ['stale', 1],
      ['invalid', 1],
      ['missing', 1],
    ])
    expect(result.entries.map((entry) => entry.blockers)).toEqual([
      [],
      [],
      ['audio_invalid'],
      ['not_approved'],
    ])
    expect(result.counts).toMatchObject({ audioGaps: 4, audioBlocked: 1 })
    expect(result.hasChanges).toBe(true)
  })

  it('keeps an already published member when its optional audio is still missing', () => {
    const result = plan({
      members: [{ id: 'a', status: 'approved', audio: audio('audio_missing', 'audio_stale') }],
      published: [{ id: 'a', revision: 1 }],
    })
    expect(result.entries[0]).toMatchObject({ change: 'keep', blockers: [], audioChanged: false })
    expect(result.publishWordIds).toEqual(['a'])
    expect(result.hasChanges).toBe(false)
  })

  it('recognizes audio additions, replacements and removals on the same text revision', () => {
    const existing = audio(null)
    const replacement = {
      ...existing,
      items: existing.items.map((item) => ({ ...item, audioAssetId: 'replacement' })),
    }
    const result = plan({
      members: [
        { id: 'added', status: 'approved', audio: existing },
        { id: 'replaced', status: 'approved', audio: replacement },
        { id: 'removed', status: 'approved', audio: audio('audio_stale') },
        { id: 'kept', status: 'approved', audio: existing },
      ],
      published: [
        { id: 'added', revision: 1 },
        { id: 'replaced', revision: 1, audio: existing },
        { id: 'removed', revision: 1, audio: existing },
        { id: 'kept', revision: 1, audio: existing },
      ],
    })
    expect(changes(result)).toEqual({
      added: 'update',
      replaced: 'update',
      removed: 'update',
      kept: 'keep',
    })
    expect(result.counts).toMatchObject({ update: 3, keep: 1, remove: 0 })
    expect(result.entries.map((entry) => entry.audioChanged)).toEqual([true, true, true, false])
    expect(result.hasChanges).toBe(true)
  })

  it('reports an integrity failure even when other slots are missing or stale', () => {
    const result = plan({
      members: [
        {
          id: 'a',
          status: 'approved',
          audio: audio('audio_missing', 'audio_asset_invalid', 'audio_stale'),
        },
      ],
    })
    expect(result.entries[0]).toMatchObject({ audio: 'invalid', blockers: ['audio_invalid'] })
    expect(result.counts.audioBlocked).toBe(1)
  })

  it('keeps the published content while the newest revision cannot be published yet', () => {
    const result = plan({
      members: [
        { id: 'regenerating', status: 'draft', revision: 2 },
        { id: 'reviewing', status: 'in_review', revision: 3, priority: 'high' },
        { id: 'unchecked', status: 'approved', reviewReady: false },
        { id: 'mock', status: 'approved', mock: true },
        { id: 'ready', status: 'approved' },
      ],
      published: [
        { id: 'regenerating', revision: 1 },
        { id: 'reviewing', revision: 2 },
        { id: 'unchecked', revision: 1 },
      ],
    })
    expect(changes(result)).toEqual({
      regenerating: 'keep',
      reviewing: 'keep',
      unchecked: 'keep',
      mock: 'none',
      ready: 'add',
    })
    expect(result.entries.map((entry) => [entry.keepsPublished, entry.blockers])).toEqual([
      [true, ['not_approved']],
      [true, ['not_approved']],
      [true, ['review_not_ready']],
      [false, ['mock_content']],
      [false, []],
    ])
    // A kept member waits for its replacement: no priority or audio update rides along.
    expect(result.entries[1]).toMatchObject({ priorityChanged: false, audioChanged: false })
    expect(result.publishWordIds).toEqual(['regenerating', 'reviewing', 'unchecked', 'ready'])
    expect(result.counts).toMatchObject({ keep: 3, keptPublished: 3, remove: 0, add: 1 })
  })

  it('removes a published word only when it left the wordbook or was archived', () => {
    const result = plan({
      members: [
        { id: 'archived', status: 'approved', archived: true },
        { id: 'left', status: 'draft', revision: 2, active: false },
      ],
      published: [
        { id: 'archived', revision: 1 },
        { id: 'left', revision: 1 },
      ],
    })
    expect(changes(result)).toEqual({ archived: 'remove', left: 'remove' })
    expect(result.entries.every((entry) => !entry.keepsPublished)).toBe(true)
    expect(result.publishWordIds).toEqual([])
    expect(result.hasChanges).toBe(true)
  })

  it('treats content without audio requirements as deliverable', () => {
    expect(summarizeMemberAudio(undefined)).toEqual({
      audio: 'not_required',
      audioGaps: 0,
      audioGapAccents: [],
    })
    expect(summarizeMemberAudio(audio())).toEqual({
      audio: 'not_required',
      audioGaps: 0,
      audioGapAccents: [],
    })
    expect(summarizeMemberAudio(audio(null))).toEqual({
      audio: 'ready',
      audioGaps: 0,
      audioGapAccents: [],
    })
  })
})

describe('learning priority changes (ADR 0096)', () => {
  it('republishes a kept revision whose scope priority changed', () => {
    const result = plan({
      members: [
        { id: 'a', status: 'approved', priority: 'high' },
        { id: 'b', status: 'approved', priority: 'low' },
        { id: 'c', status: 'approved' },
      ],
      published: [
        { id: 'a', revision: 1 },
        { id: 'b', revision: 1, priority: 'low' },
        { id: 'c', revision: 1, priority: 'medium' },
      ],
    })
    expect(changes(result)).toEqual({ a: 'update', b: 'keep', c: 'update' })
    expect(
      result.entries.filter((entry) => entry.priorityChanged).map((entry) => entry.wordId),
    ).toEqual(['a', 'c'])
    expect(result.counts.priorityChanged).toBe(2)
    expect(result.hasChanges).toBe(true)
  })

  it('does not report a priority change for newly added words', () => {
    const result = plan({ members: [{ id: 'a', status: 'approved', priority: 'high' }] })
    expect(changes(result)).toEqual({ a: 'add' })
    expect(result.entries[0]?.priorityChanged).toBe(false)
  })
})
