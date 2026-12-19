import { z } from 'zod'
import type { ContentScope } from '@/modules/content/content-scope-presentation'
import {
  type RecipeTtsCapability,
  ttsAccentRequirementSchema,
  ttsContentSlotKeySchema,
} from '@/modules/content/generation/tts-capabilities'
import type { RevisionStatus } from '@/modules/content/revision-state'

const identifierSchema = z.string().trim().min(1).max(120)
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/)

const legacyTtsExecutionSnapshotSchema = z.strictObject({
  schemaVersion: z.literal('tts-execution-snapshot.v1'),
  provider: z.strictObject({
    adapterKey: identifierSchema,
    providerCode: identifierSchema,
    voiceCode: identifierSchema,
  }),
  storage: z.strictObject({ adapterKey: identifierSchema }),
})

const governedTtsExecutionSnapshotSchema = z.strictObject({
  schemaVersion: z.literal('tts-execution-snapshot.v2'),
  provider: z.strictObject({
    adapterKey: identifierSchema,
    providerCode: identifierSchema,
    providerVersionId: z.uuid(),
  }),
  voices: z.array(
    z.strictObject({
      accent: ttsAccentRequirementSchema,
      voiceCode: identifierSchema,
      voiceVersionId: z.uuid(),
      supplierVoiceId: identifierSchema,
    }),
  ),
  storage: z.strictObject({ adapterKey: identifierSchema }),
})

const frozenVoiceSchema = z.strictObject({
  voiceCode: identifierSchema,
  voiceVersionId: z.uuid(),
  displayName: z.string().optional(),
  supplierVoiceId: identifierSchema.nullable(),
  synthesisModel: identifierSchema.nullable(),
  mode: z.enum(['direct', 'reference']),
  reference: z
    .strictObject({
      assetId: z.uuid(),
      sha256: sha256Schema,
      text: z.string().min(1).max(500).optional(),
    })
    .nullable(),
})
const validFrozenVoice = (voice: z.infer<typeof frozenVoiceSchema>) =>
  voice.mode === 'reference'
    ? Boolean(voice.reference && voice.synthesisModel)
    : voice.reference === null

const referenceTtsExecutionSnapshotSchema = governedTtsExecutionSnapshotSchema.extend({
  schemaVersion: z.literal('tts-execution-snapshot.v3'),
  provider: governedTtsExecutionSnapshotSchema.shape.provider.extend({
    displayName: z.string().optional(),
  }),
  voices: z.array(
    frozenVoiceSchema.extend({ accent: ttsAccentRequirementSchema }).refine(validFrozenVoice),
  ),
})

const identityTtsExecutionSnapshotSchema = referenceTtsExecutionSnapshotSchema.extend({
  schemaVersion: z.literal('tts-execution-snapshot.v4'),
  voices: z.array(frozenVoiceSchema.refine(validFrozenVoice)),
})

export const ttsExecutionSnapshotSchema = z.discriminatedUnion('schemaVersion', [
  legacyTtsExecutionSnapshotSchema,
  governedTtsExecutionSnapshotSchema,
  referenceTtsExecutionSnapshotSchema,
  identityTtsExecutionSnapshotSchema,
])

export type TtsExecutionSnapshot = z.infer<typeof ttsExecutionSnapshotSchema>

/**
 * What a new audio task would use, for confirmation dialogs (ADR 0118).
 * `voices` holds the usable configured voice name per accent.
 */
export type ActiveTtsExecutionPreview =
  | { mode: 'fake' }
  | { mode: 'unavailable' }
  | {
      mode: 'service'
      providerName: string
      /** False when the service gives identical audio for the same text and voice. */
      takeAware: boolean
      voices: Partial<Record<'american' | 'british', string>>
    }

export const defaultFakeTtsExecutionSnapshot: TtsExecutionSnapshot = {
  schemaVersion: 'tts-execution-snapshot.v1',
  provider: {
    adapterKey: 'fake',
    providerCode: 'contexta-fake-tts',
    voiceCode: 'contexta-fake-en-v1',
  },
  storage: { adapterKey: 'fake' },
}

export const ttsSourceInputSchema = z.strictObject({
  slotKey: ttsContentSlotKeySchema,
  slotInstanceKey: z.string().trim().min(1).max(240),
  contentRef: z.string().trim().min(1).max(200).nullable(),
  sourceText: z.string().trim().min(1).max(20_000),
  sourceTextHash: sha256Schema,
  language: z.literal('en'),
  accent: ttsAccentRequirementSchema,
})

export type TtsSourceInput = z.infer<typeof ttsSourceInputSchema>

export type RevisionTtsPlan = {
  revisionId: string
  capability: RecipeTtsCapability
  capabilityHash: string
  inputs: TtsSourceInput[]
}

export type TtsJobStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled'

export type TtsJobSummary = {
  id: string
  trigger: 'automatic' | 'manual' | 'external_import'
  status: TtsJobStatus
  waitingForProvider?: boolean
  failureReason?: string | null
  failureResolved?: boolean
  retryBlockedReason?: string | null
  recoveredRevisionId?: string | null
  retriedByJobId?: string | null
  /** The failed job this one retries, if it is a retry. */
  retryOfJobId?: string | null
  /** Whether the job replaces existing audio rather than filling missing audio. */
  replacing?: boolean
  /** The bulk operation the job belongs to (#273). */
  batchId?: string | null
  execution?: TtsExecutionSnapshot | null
  providerCode: string
  providerName?: string | null
  voiceCode: string
  itemCount: number
  succeededCount: number
  failedCount: number
  pendingCount?: number
  runningCount?: number
  cancelledCount?: number
  failureCodes: string[]
  providerCallCount: number
  failedProviderCallCount: number
  inputCharacters: number
  averageLatencyMs: number | null
  latestSupplierRequestId: string | null
  createdAt: Date
  startedAt?: Date | null
  completedAt: Date | null
}

export type TtsJobWord = {
  wordId: string
  lemma: string
  revisionId: string | null
  revisionNumber?: number | null
  revisionStatus?: RevisionStatus | null
  purposeName: string
  themeName: string
}

/** Lightweight execution history; no per-item payloads or technical snapshots. */
export type TtsJobAttemptSummary = Pick<
  TtsJobSummary,
  | 'id'
  | 'providerCode'
  | 'providerName'
  | 'status'
  | 'itemCount'
  | 'succeededCount'
  | 'failedCount'
  | 'pendingCount'
  | 'runningCount'
  | 'cancelledCount'
  | 'startedAt'
  | 'completedAt'
  | 'createdAt'
> & {
  trigger?: TtsJobSummary['trigger']
  retryOfJobId?: string | null
  replacing?: boolean
  /** Names of the audio items this execution covered, in their order. */
  itemLabels?: string[]
}

/** A recent audio task with the content versions its items belong to. */
/** A bulk audio operation (#273): where its words came from and what it asked for. */
export type TtsJobBatchSummary = {
  id: string
  scope: 'wordbook' | 'selection'
  wordbookId: string | null
  wordbookName: string | null
  mode: 'fill_missing' | 'replace'
  /** Kinds a replacement covers; null covers every kind. */
  slotKeys: z.infer<typeof ttsContentSlotKeySchema>[] | null
  requestedByName: string
  /** Every purpose and theme pair the batch's content versions belong to (ADR 0113). */
  scopes: ContentScope[]
  /** Retries made from this batch; the jobs it was split into are not counted. */
  retryCount: number
  /** The word executed last, which the batch row's latest activity and elapsed time describe. */
  lastWord: TtsJobListItem | null
  /** Per word: a word is done when all its audio is, and failed when any of it failed. */
  wordCounts: {
    total: number
    succeeded: number
    failed: number
    pending: number
    running: number
    cancelled: number
  }
}

export type TtsJobListItem = TtsJobSummary & {
  batch?: TtsJobBatchSummary
  /** The first audio still failing and why; none once every failure is made good. */
  currentFailure?: { label: string; message: string | null } | null
  /** The first few content versions in lemma order; `wordCount` counts every distinct version. */
  words: TtsJobWord[]
  wordCount: number
  /** For automatic audio: the scheme whose content generation it followed. */
  schemeName?: string
  taskKey?: string
  taskWordId?: string | null
  taskRevisionId?: string | null
  latestAttemptId?: string
  attemptCount?: number
  attempts?: TtsJobAttemptSummary[]
  retryJobIds?: string[]
  updatedAt?: Date
  activityDay?: 'today' | 'yesterday' | 'recent' | 'earlier'
}

/** One audio item of a job, with where it belongs and how it ended. */
export type TtsJobItemDetail = TtsJobWord & {
  id: string
  label: string
  slotInstanceKey?: string
  status: TtsJobStatus
  error: string | null
  startedAt?: Date | null
  completedAt: Date | null
}

export type TtsJobDetail = {
  job: TtsJobListItem
  items: TtsJobItemDetail[]
  attempts?: TtsJobDetail[]
}

export type RevisionAudioItem = {
  accent: z.infer<typeof ttsAccentRequirementSchema>
  slotKey: z.infer<typeof ttsContentSlotKeySchema>
  slotInstanceKey: string
  contentRef: string | null
  label: string
  sourceText: string
  status: 'missing' | 'stale' | 'pending' | 'running' | 'succeeded' | 'failed' | 'unavailable'
  audioAssetId: string | null
  playbackPath: string | null
  error: string | null
}

/** A word's current pronunciation recording, shared by every content scope of that word. */
export type WordPronunciationAudio = {
  slotKey: 'word.pronunciation.us' | 'word.pronunciation.uk'
  label: string
  playbackPath: string
}

export type RevisionTtsState = {
  configured: boolean
  autoGenerateByDefault: boolean
  items: RevisionAudioItem[]
  latestJob: TtsJobSummary | null
}
