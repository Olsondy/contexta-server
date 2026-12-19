import { z } from 'zod'

const idSchema = z.uuid()
const localizedTextSchema = z.strictObject({ en: z.string(), zh: z.string() })
const snapshotContextSchema = z.strictObject({
  text: localizedTextSchema,
  targetText: z.string(),
})
const snapshotContextV2Schema = snapshotContextSchema.extend({
  audioAssetId: idSchema.nullable(),
})

const snapshotQuestionBase = {
  questionId: idSchema,
  position: z.number().int().positive(),
  focus: z.enum(['reading_comprehension', 'vocabulary_in_context']),
  context: snapshotContextSchema,
  prompt: localizedTextSchema,
  explanationZh: z.string(),
  evidence: z.strictObject({ quote: z.string(), explanationZh: z.string() }),
  senseId: idSchema.nullable(),
} as const

const releaseSnapshotSingleChoiceQuestionSchema = z.strictObject({
  ...snapshotQuestionBase,
  type: z.literal('single_choice'),
  options: z
    .array(
      z.strictObject({
        optionId: idSchema,
        position: z.number().int().positive(),
        text: localizedTextSchema,
        analysisZh: z.string(),
      }),
    )
    .length(4),
  answerOptionId: idSchema,
  distractorComparison: z.strictObject({
    correctOptionId: idSchema,
    distractorOptionId: idSchema,
    overviewZh: z.string(),
    correctPointZh: z.string(),
    distractorPointZh: z.string(),
    conclusionZh: z.string(),
  }),
})
const releaseSnapshotTrueFalseQuestionSchema = z.strictObject({
  ...snapshotQuestionBase,
  type: z.literal('true_false'),
  answer: z.boolean(),
})

export const releaseSnapshotQuestionSchema = z.discriminatedUnion('type', [
  releaseSnapshotSingleChoiceQuestionSchema,
  releaseSnapshotTrueFalseQuestionSchema,
])

export const releaseSnapshotQuestionV2Schema = z.discriminatedUnion('type', [
  releaseSnapshotSingleChoiceQuestionSchema.extend({ context: snapshotContextV2Schema }),
  releaseSnapshotTrueFalseQuestionSchema.extend({ context: snapshotContextV2Schema }),
])

export const releaseContentSnapshotV1Schema = z.strictObject({
  schemaVersion: z.literal('release-content-snapshot.v1'),
  word: z.strictObject({ wordId: idSchema, lemma: z.string() }),
  revision: z.strictObject({
    revisionId: idSchema,
    contentHash: z.string().regex(/^[a-f0-9]{64}$/i),
  }),
  learningPriority: z.enum(['high', 'medium', 'low']).nullable(),
  card: z.strictObject({
    pronunciation: z.strictObject({
      general: z.string(),
      british: z.string().nullable(),
      american: z.string().nullable(),
    }),
    senses: z.array(
      z.strictObject({
        senseId: idSchema,
        position: z.number().int().positive(),
        partOfSpeech: z.string(),
        definitionZh: z.string(),
        definitionEn: z.string().nullable(),
        usageNoteZh: z.string().nullable(),
        examples: z.array(
          z.strictObject({
            position: z.number().int().positive(),
            sentence: z.string(),
            translationZh: z.string(),
            targetText: z.string().nullable(),
          }),
        ),
      }),
    ),
    reading: z.strictObject({
      title: localizedTextSchema,
      paragraphs: z.array(
        z.strictObject({
          position: z.number().int().positive(),
          textEn: z.string(),
          translationZh: z.string(),
        }),
      ),
      targetOccurrences: z.array(
        z.strictObject({ paragraph: z.number().int().positive(), text: z.string() }),
      ),
    }),
  }),
  questions: z.array(releaseSnapshotQuestionSchema),
})

export const releaseContentSnapshotV2Schema = releaseContentSnapshotV1Schema.extend({
  schemaVersion: z.literal('release-content-snapshot.v2'),
  card: releaseContentSnapshotV1Schema.shape.card.extend({
    pronunciation: releaseContentSnapshotV1Schema.shape.card.shape.pronunciation.extend({
      britishAudioAssetId: idSchema.nullable(),
      americanAudioAssetId: idSchema.nullable(),
    }),
    reading: releaseContentSnapshotV1Schema.shape.card.shape.reading.extend({
      audioAssetId: idSchema.nullable(),
    }),
  }),
  questions: z.array(releaseSnapshotQuestionV2Schema),
})

export const relatedVocabularyRelationSchema = z.enum([
  'synonym',
  'antonym',
  'derivative',
  'collocation',
  'confusable',
])

/**
 * ADR 0096: related vocabulary is frozen from the Revision (term, relation, note only; the
 * historical sense binding is not delivered), and learning priority comes from the wordbook's
 * purpose and theme instead of the Revision.
 */
export const releaseContentSnapshotV3Schema = releaseContentSnapshotV2Schema.extend({
  schemaVersion: z.literal('release-content-snapshot.v3'),
  learningPriorityAssessmentId: idSchema.nullable(),
  relatedVocabulary: z.array(
    z.strictObject({
      term: z.string().min(1),
      relation: relatedVocabularyRelationSchema,
      noteZh: z.string(),
    }),
  ),
})

export const releaseContentSnapshotSchema = z.discriminatedUnion('schemaVersion', [
  releaseContentSnapshotV1Schema,
  releaseContentSnapshotV2Schema,
  releaseContentSnapshotV3Schema,
])

export const releaseContentSnapshotSchemaVersions = [
  'release-content-snapshot.v1',
  'release-content-snapshot.v2',
  'release-content-snapshot.v3',
] as const
/** Snapshot versions that carry frozen audio references (v2 and later). */
export const audioReleaseSnapshotSchemaVersions = [
  'release-content-snapshot.v2',
  'release-content-snapshot.v3',
] as const

export type ReleaseContentSnapshotV1 = z.infer<typeof releaseContentSnapshotV1Schema>
export type ReleaseContentSnapshotV2 = z.infer<typeof releaseContentSnapshotV2Schema>
export type ReleaseContentSnapshotV3 = z.infer<typeof releaseContentSnapshotV3Schema>
export type ReleaseContentSnapshot = z.infer<typeof releaseContentSnapshotSchema>
export type AudioReleaseContentSnapshot = ReleaseContentSnapshotV2 | ReleaseContentSnapshotV3

export function snapshotHasAudio(
  snapshot: ReleaseContentSnapshot,
): snapshot is AudioReleaseContentSnapshot {
  return snapshot.schemaVersion !== 'release-content-snapshot.v1'
}
export type ReleaseSnapshotQuestion = ReleaseContentSnapshot['questions'][number]

export function releaseSnapshotAudioAssetIds(snapshot: ReleaseContentSnapshot): string[] {
  if (snapshot.schemaVersion === 'release-content-snapshot.v1') return []
  return [
    snapshot.card.pronunciation.britishAudioAssetId,
    snapshot.card.pronunciation.americanAudioAssetId,
    snapshot.card.reading.audioAssetId,
    ...snapshot.questions.map((question) => question.context.audioAssetId),
  ].filter((assetId): assetId is string => assetId !== null)
}

export type ReleaseItemIdentity = {
  wordId: string
  revisionId: string
  position: number
}

export function diffReleaseItems(
  current: readonly ReleaseItemIdentity[],
  candidate: readonly ReleaseItemIdentity[],
) {
  const currentByWord = new Map(current.map((item) => [item.wordId, item]))
  const candidateByWord = new Map(candidate.map((item) => [item.wordId, item]))
  return {
    added: candidate.filter((item) => !currentByWord.has(item.wordId)).map((item) => item.wordId),
    removed: current.filter((item) => !candidateByWord.has(item.wordId)).map((item) => item.wordId),
    revisionChanged: candidate
      .flatMap((item) => {
        const before = currentByWord.get(item.wordId)
        return before && before.revisionId !== item.revisionId
          ? [{ wordId: item.wordId, from: before.revisionId, to: item.revisionId }]
          : []
      })
      .sort((left, right) => left.wordId.localeCompare(right.wordId)),
    orderChanged: candidate
      .flatMap((item) => {
        const before = currentByWord.get(item.wordId)
        return before && before.position !== item.position
          ? [{ wordId: item.wordId, from: before.position, to: item.position }]
          : []
      })
      .sort((left, right) => left.wordId.localeCompare(right.wordId)),
  }
}

/** How a word relates to the current public release when a new release is prepared. */
export type ReleaseBaselineStatus =
  | 'keep'
  | 'replace'
  | 'remove'
  | 'blocked'
  | 'available'
  | 'unprepared'

export type ReleaseBaselineMember = {
  wordId: string
  lemma: string
  status: ReleaseBaselineStatus
  publicPosition: number | null
  publicRevisionNumber: number | null
  latestRevisionNumber: number | null
}

export type ReleaseBaseline = {
  activeReleaseId: string | null
  counts: { planned: number; approved: number; public: number; candidate: number }
  members: ReleaseBaselineMember[]
  /** Default candidate: the whole public release in its order, minus members that must leave. */
  candidateWordIds: string[]
}

type BaselineInput = {
  activeReleaseId: string | null
  publicItems: ReadonlyArray<{
    wordId: string
    lemma: string
    position: number
    revisionId: string
    revisionNumber: number
  }>
  members: ReadonlyArray<{ wordId: string; lemma: string; position: number; active: boolean }>
  latestByWord: ReadonlyMap<
    string,
    { revisionId: string; revisionNumber: number; approved: boolean; wordArchived: boolean }
  >
}

/**
 * Starts a new release from the whole public release (ADR 0051): public members stay unless they
 * left the wordbook or cannot be published, a newer approved revision replaces the public one, and
 * prepared members that are not public yet are only offered, never added implicitly.
 */
export function classifyReleaseBaseline(input: BaselineInput): ReleaseBaseline {
  const activeMembers = new Map(
    input.members.filter((member) => member.active).map((member) => [member.wordId, member]),
  )
  const publishable = (wordId: string) => {
    const latest = input.latestByWord.get(wordId)
    return Boolean(latest?.approved && !latest.wordArchived)
  }
  const publicIds = new Set(input.publicItems.map((item) => item.wordId))
  const publicMembers = [...input.publicItems]
    .sort((left, right) => left.position - right.position)
    .map((item): ReleaseBaselineMember => {
      const latest = input.latestByWord.get(item.wordId)
      const status: ReleaseBaselineStatus =
        !activeMembers.has(item.wordId) || latest?.wordArchived
          ? 'remove'
          : !publishable(item.wordId)
            ? 'blocked'
            : latest?.revisionId !== item.revisionId
              ? 'replace'
              : 'keep'
      return {
        wordId: item.wordId,
        lemma: item.lemma,
        status,
        publicPosition: item.position,
        publicRevisionNumber: item.revisionNumber,
        latestRevisionNumber: latest?.revisionNumber ?? null,
      }
    })
  const otherMembers = [...activeMembers.values()]
    .filter((member) => !publicIds.has(member.wordId))
    .sort((left, right) => left.position - right.position)
    .map(
      (member): ReleaseBaselineMember => ({
        wordId: member.wordId,
        lemma: member.lemma,
        status: publishable(member.wordId) ? 'available' : 'unprepared',
        publicPosition: null,
        publicRevisionNumber: null,
        latestRevisionNumber: input.latestByWord.get(member.wordId)?.revisionNumber ?? null,
      }),
    )
  const members = [...publicMembers, ...otherMembers]
  const candidateWordIds = publicMembers
    .filter((member) => member.status === 'keep' || member.status === 'replace')
    .map((member) => member.wordId)
  return {
    activeReleaseId: input.activeReleaseId,
    counts: {
      planned: activeMembers.size,
      approved: [...activeMembers.keys()].filter(publishable).length,
      public: input.publicItems.length,
      candidate: candidateWordIds.length,
    },
    members,
    candidateWordIds,
  }
}

/**
 * A release that takes members out of the public set needs the publisher to confirm exactly those
 * members; a stale or partial confirmation is rejected rather than reinterpreted.
 */
export function releaseRemovalConfirmation(
  removedWordIds: readonly string[],
  confirmedWordIds: readonly string[],
): 'confirmed' | 'missing' | 'mismatch' {
  const removed = [...new Set(removedWordIds)].sort()
  const confirmed = [...new Set(confirmedWordIds)].sort()
  if (removed.length === 0) return confirmed.length === 0 ? 'confirmed' : 'mismatch'
  if (confirmed.length === 0) return 'missing'
  return removed.length === confirmed.length &&
    removed.every((wordId, index) => wordId === confirmed[index])
    ? 'confirmed'
    : 'mismatch'
}
