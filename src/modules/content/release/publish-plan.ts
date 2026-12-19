import type {
  TtsAccentRequirement,
  TtsAudioSlot,
} from '@/modules/content/generation/tts-capabilities'
import type { LearningPriorityLevel } from '@/modules/content/learning-priority/domain'
import type { TtsDeliveryReadiness } from '@/modules/content/tts/delivery-readiness'
import { deliveryAudioBindingHash, isOptionalAudioGap } from './audio-delivery'

/** Why a wordbook member cannot enter the next release yet. */
export type PublishBlocker =
  | 'no_revision'
  | 'word_archived'
  | 'not_approved'
  | 'review_not_ready'
  | 'audio_invalid'
  | 'mock_content'

export type MemberAudioStatus = 'ready' | 'missing' | 'stale' | 'invalid' | 'not_required'

export type PublishPlanChange = 'add' | 'update' | 'keep' | 'remove' | 'none'

export type PublishPlanEntry = {
  wordId: string
  lemma: string
  /** How publishing now would change the published release for this word. */
  change: PublishPlanChange
  /** Why the latest revision cannot be published yet; empty when it can. */
  blockers: PublishBlocker[]
  /**
   * The latest revision cannot be published yet, so the next release keeps the published one
   * unchanged (`change` is `keep`) until a replacement passes review.
   */
  keepsPublished: boolean
  inWordbook: boolean
  revisionStatus: 'draft' | 'in_review' | 'approved' | null
  latestRevisionId: string | null
  latestRevisionNumber: number | null
  publishedRevisionNumber: number | null
  audio: MemberAudioStatus
  /** Audio slots that are missing, stale or broken for the latest revision. */
  audioGaps: number
  /** Accents the gap slots are frozen to; filling the gaps needs a voice for each. */
  audioGapAccents: TtsAccentRequirement[]
  /** Kinds of audio the latest revision's content needs, whatever their state. */
  audioSlots: TtsAudioSlot[]
  /** Actual audio bindings changed, even when the text revision stayed the same. */
  audioChanged: boolean
  /** The scope's learning priority differs from the published value (ADR 0096). */
  priorityChanged: boolean
}

export type PublishPlan = {
  entries: PublishPlanEntry[]
  /** Words of the next release, in wordbook member order. */
  publishWordIds: string[]
  counts: {
    members: number
    add: number
    update: number
    keep: number
    remove: number
    inReview: number
    /** Members with audio gaps, whatever their review status. */
    audioGaps: number
    /** Approved members whose bound audio failed integrity checks. */
    audioBlocked: number
    /** Published members whose learning priority changed since that release. */
    priorityChanged: number
    /** Published members kept as they are because their latest revision cannot be published. */
    keptPublished: number
  }
  hasChanges: boolean
}

type PlanInput = {
  publishedItems: ReadonlyArray<{
    wordId: string
    lemma: string
    revisionId: string
    revisionNumber: number
    audioBindingHash: string
    learningPriority: LearningPriorityLevel | null
  }>
  members: ReadonlyArray<{ wordId: string; lemma: string; position: number; active: boolean }>
  latestByWord: ReadonlyMap<
    string,
    {
      revisionId: string
      revisionNumber: number
      status: 'draft' | 'in_review' | 'approved'
      wordArchived: boolean
    }
  >
  reviewReadyRevisionIds: ReadonlySet<string>
  audioByRevision: ReadonlyMap<string, TtsDeliveryReadiness>
  mockRevisionIds: ReadonlySet<string>
  /** Current value for the wordbook's purpose and theme; absent means unset. */
  currentPriorityByWord: ReadonlyMap<string, LearningPriorityLevel>
}

export function summarizeMemberAudio(delivery: TtsDeliveryReadiness | undefined): {
  audio: MemberAudioStatus
  audioGaps: number
  audioGapAccents: TtsAccentRequirement[]
} {
  if (!delivery || delivery.items.length === 0) {
    return { audio: 'not_required', audioGaps: 0, audioGapAccents: [] }
  }
  const gaps = delivery.items.filter((item) => item.reason)
  if (gaps.length === 0) return { audio: 'ready', audioGaps: 0, audioGapAccents: [] }
  const audio = gaps.some((item) => !isOptionalAudioGap(item.reason))
    ? 'invalid'
    : gaps.some((item) => item.reason === 'audio_missing')
      ? 'missing'
      : 'stale'
  return {
    audio,
    audioGaps: gaps.length,
    audioGapAccents: [...new Set(gaps.map((item) => item.accent))],
  }
}

export function memberAudioSlots(delivery: TtsDeliveryReadiness | undefined): TtsAudioSlot[] {
  const slots = new Map<string, TtsAudioSlot>()
  for (const item of delivery?.items ?? []) {
    slots.set(`${item.slotKey}:${item.accent}`, { slotKey: item.slotKey, accent: item.accent })
  }
  return [...slots.values()]
}

/**
 * Publishing a wordbook takes every member whose latest content is approved and deliverable; nobody
 * picks words (ADR 0056). A published word whose latest content cannot be published yet keeps its
 * published content until the replacement passes review (ADR 0112). Only a word that left the
 * wordbook or was archived leaves the release, and the publisher must confirm that.
 */
/** Shared by the full release plan and its lightweight overview change summary. */
export function classifyPublishChange(input: {
  active: boolean
  wordArchived: boolean
  eligible: boolean
  beforeRevisionId: string | null
  latestRevisionId: string | null
  audioChanged: boolean
  priorityChanged?: boolean
}): PublishPlanChange {
  if (!input.active || input.wordArchived) return input.beforeRevisionId ? 'remove' : 'none'
  if (!input.eligible) return input.beforeRevisionId ? 'keep' : 'none'
  if (!input.beforeRevisionId) return 'add'
  return input.beforeRevisionId !== input.latestRevisionId ||
    input.audioChanged ||
    input.priorityChanged
    ? 'update'
    : 'keep'
}

export function classifyPublishPlan(input: PlanInput): PublishPlan {
  const published = new Map(input.publishedItems.map((item) => [item.wordId, item]))
  const entries: PublishPlanEntry[] = []
  const activeMembers = input.members
    .filter((member) => member.active)
    .sort((left, right) => left.position - right.position)
  for (const member of activeMembers) {
    const latest = input.latestByWord.get(member.wordId)
    const delivery = latest ? input.audioByRevision.get(latest.revisionId) : undefined
    const { audio, audioGaps, audioGapAccents } = summarizeMemberAudio(delivery)
    const blockers: PublishBlocker[] = []
    if (!latest) blockers.push('no_revision')
    else {
      if (latest.wordArchived) blockers.push('word_archived')
      if (latest.status !== 'approved') blockers.push('not_approved')
      else {
        if (!input.reviewReadyRevisionIds.has(latest.revisionId)) blockers.push('review_not_ready')
        if (audio === 'invalid') blockers.push('audio_invalid')
        if (input.mockRevisionIds.has(latest.revisionId)) blockers.push('mock_content')
      }
    }
    const before = published.get(member.wordId)
    const audioChanged = Boolean(
      before &&
        latest &&
        before.audioBindingHash !==
          deliveryAudioBindingHash(latest.revisionId, input.audioByRevision.get(latest.revisionId)),
    )
    const priorityChanged = Boolean(
      before &&
        before.learningPriority !== (input.currentPriorityByWord.get(member.wordId) ?? null),
    )
    const change = classifyPublishChange({
      active: true,
      wordArchived: Boolean(latest?.wordArchived),
      eligible: blockers.length === 0,
      beforeRevisionId: before?.revisionId ?? null,
      latestRevisionId: latest?.revisionId ?? null,
      audioChanged,
      priorityChanged,
    })
    const keepsPublished = change === 'keep' && blockers.length > 0
    entries.push({
      wordId: member.wordId,
      lemma: member.lemma,
      change,
      blockers,
      keepsPublished,
      inWordbook: true,
      revisionStatus: latest?.status ?? null,
      latestRevisionId: latest?.revisionId ?? null,
      latestRevisionNumber: latest?.revisionNumber ?? null,
      publishedRevisionNumber: before?.revisionNumber ?? null,
      audio,
      audioGaps,
      audioGapAccents,
      audioSlots: memberAudioSlots(delivery),
      // A kept member stays exactly as published; changes wait for the replacement revision.
      audioChanged: keepsPublished ? false : audioChanged,
      priorityChanged: keepsPublished ? false : priorityChanged,
    })
  }
  const activeIds = new Set(activeMembers.map((member) => member.wordId))
  for (const item of input.publishedItems) {
    if (activeIds.has(item.wordId)) continue
    const latest = input.latestByWord.get(item.wordId)
    entries.push({
      wordId: item.wordId,
      lemma: item.lemma,
      change: 'remove',
      blockers: [],
      keepsPublished: false,
      inWordbook: false,
      revisionStatus: latest?.status ?? null,
      latestRevisionId: latest?.revisionId ?? null,
      latestRevisionNumber: latest?.revisionNumber ?? null,
      publishedRevisionNumber: item.revisionNumber,
      audio: 'not_required',
      audioGaps: 0,
      audioGapAccents: [],
      audioSlots: [],
      audioChanged: false,
      priorityChanged: false,
    })
  }
  const count = (change: PublishPlanChange) =>
    entries.filter((entry) => entry.change === change).length
  const members = entries.filter((entry) => entry.inWordbook)
  const counts = {
    members: members.length,
    add: count('add'),
    update: count('update'),
    keep: count('keep'),
    remove: count('remove'),
    inReview: members.filter((entry) => entry.revisionStatus === 'in_review').length,
    audioGaps: members.filter((entry) => entry.audioGaps > 0).length,
    audioBlocked: members.filter((entry) => entry.blockers.includes('audio_invalid')).length,
    priorityChanged: members.filter((entry) => entry.priorityChanged && entry.change === 'update')
      .length,
    keptPublished: members.filter((entry) => entry.keepsPublished).length,
  }
  return {
    entries,
    publishWordIds: entries
      .filter((entry) => ['add', 'update', 'keep'].includes(entry.change))
      .map((entry) => entry.wordId),
    counts,
    hasChanges: counts.add + counts.update + counts.remove > 0,
  }
}
