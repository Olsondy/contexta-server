import { and, asc, eq, inArray } from 'drizzle-orm'
import { db } from '@/db/client'
import {
  questionOptions,
  questionRevisions,
  revisionContentModules,
  wordExamples,
  wordRevisionContexts,
  wordRevisionGeneratedContents,
  wordRevisions,
  wordSenses,
  words,
} from '@/db/schema'
import type { DbHandle } from '@/modules/audit/service'
import { relatedVocabularyModuleV1Schema } from '@/modules/content/generation/content-modules/related-vocabulary-v1'
import {
  stableOptionPublicId,
  stableQuestionPublicId,
} from '@/modules/content/generation/stable-content-ids'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import { currentLearningPriority } from '@/modules/content/learning-priority/service'
import {
  type ReleaseContentSnapshotV1,
  type ReleaseContentSnapshotV2,
  type ReleaseContentSnapshotV3,
  releaseContentSnapshotV1Schema,
  releaseContentSnapshotV2Schema,
  releaseContentSnapshotV3Schema,
} from '@/modules/content/release/contracts'
import type {
  TtsDeliveryItem,
  TtsDeliveryReadiness,
} from '@/modules/content/tts/delivery-readiness'
import { isOptionalAudioGap, releaseAudioBlockingReasons } from './audio-delivery'

function readingTranslations(value: string, count: number): string[] {
  const parts = value
    .split(/\n\s*\n/u)
    .map((item) => item.trim())
    .filter(Boolean)
  return Array.from({ length: count }, (_, index) => parts[index] ?? value)
}

type AnchorReadingRow = Pick<
  typeof wordRevisionContexts.$inferSelect,
  'title' | 'titleZh' | 'paragraphs' | 'translationZh' | 'targetOccurrences'
>

/**
 * The card reading a Release freezes from a Revision's anchor reading, or null when the anchor
 * is incomplete. Shared with the card reading fingerprint so admin counts match learners'.
 */
export function cardReadingFromAnchor(
  anchor: AnchorReadingRow,
): ReleaseContentSnapshotV1['card']['reading'] | null {
  if (!anchor.title || !anchor.titleZh || !anchor.paragraphs || !anchor.targetOccurrences) {
    return null
  }
  const translations = readingTranslations(anchor.translationZh, anchor.paragraphs.length)
  return {
    title: { en: anchor.title, zh: anchor.titleZh },
    paragraphs: anchor.paragraphs.map((paragraph, index) => ({
      position: index + 1,
      textEn: paragraph,
      translationZh: translations[index] ?? anchor.translationZh,
    })),
    targetOccurrences: anchor.targetOccurrences,
  }
}

type ContentSnapshot = { snapshot: ReleaseContentSnapshotV1; snapshotHash: string }
export type ContentSnapshotResult = ContentSnapshot | { error: unknown }

type SnapshotRevision = {
  id: string
  status: string
  contentHash: string | null
  wordId: string
  lemma: string
}

function groupRows<T>(rows: readonly T[], key: (row: T) => string | undefined) {
  const groups = new Map<string, T[]>()
  for (const row of rows) {
    const id = key(row)
    if (id === undefined) continue
    const group = groups.get(id)
    if (group) group.push(row)
    else groups.set(id, [row])
  }
  return groups
}

/** Every Revision has its own result: an invalid projection must not hide valid neighbours. */
export async function buildReleaseContentSnapshots(
  revisionIds: readonly string[],
  handle: DbHandle = db,
  options: { requireApproved?: boolean } = {},
): Promise<Map<string, ContentSnapshotResult>> {
  const ids = [...new Set(revisionIds)]
  const results = new Map<string, ContentSnapshotResult>()
  if (!ids.length) return results
  const revisions = await handle
    .select({
      id: wordRevisions.id,
      status: wordRevisions.status,
      contentHash: wordRevisions.contentHash,
      wordId: words.id,
      lemma: words.lemma,
    })
    .from(wordRevisions)
    .innerJoin(words, eq(words.id, wordRevisions.wordId))
    .where(inArray(wordRevisions.id, ids))
  const revisionById = new Map(revisions.map((revision) => [revision.id, revision]))
  const validIds = ids.filter((id) => {
    const revision = revisionById.get(id)
    return (
      revision &&
      (options.requireApproved === false || revision.status === 'approved') &&
      revision.contentHash
    )
  })
  const [generated, senses, contexts, questions] = validIds.length
    ? await Promise.all([
        handle
          .select()
          .from(wordRevisionGeneratedContents)
          .where(inArray(wordRevisionGeneratedContents.wordRevisionId, validIds)),
        handle
          .select()
          .from(wordSenses)
          .where(inArray(wordSenses.wordRevisionId, validIds))
          .orderBy(asc(wordSenses.position)),
        handle
          .select()
          .from(wordRevisionContexts)
          .where(inArray(wordRevisionContexts.wordRevisionId, validIds))
          .orderBy(asc(wordRevisionContexts.position)),
        handle
          .select()
          .from(questionRevisions)
          .where(inArray(questionRevisions.wordRevisionId, validIds))
          .orderBy(asc(questionRevisions.position)),
      ])
    : [[], [], [], []]
  const senseIds = senses.map((sense) => sense.id)
  const questionIds = questions.map((question) => question.id)
  const [examples, optionRows] = await Promise.all([
    senseIds.length
      ? handle
          .select()
          .from(wordExamples)
          .where(inArray(wordExamples.wordSenseId, senseIds))
          .orderBy(asc(wordExamples.position))
      : [],
    questionIds.length
      ? handle
          .select()
          .from(questionOptions)
          .where(inArray(questionOptions.questionRevisionId, questionIds))
          .orderBy(asc(questionOptions.position))
      : [],
  ])
  const generatedByRevision = groupRows(generated, (row) => row.wordRevisionId)
  const sensesByRevision = groupRows(senses, (row) => row.wordRevisionId)
  const contextsByRevision = groupRows(contexts, (row) => row.wordRevisionId)
  const questionsByRevision = groupRows(questions, (row) => row.wordRevisionId)
  const senseRevision = new Map(senses.map((row) => [row.id, row.wordRevisionId]))
  const questionRevision = new Map(questions.map((row) => [row.id, row.wordRevisionId]))
  const examplesByRevision = groupRows(examples, (row) => senseRevision.get(row.wordSenseId))
  const optionsByRevision = groupRows(optionRows, (row) =>
    questionRevision.get(row.questionRevisionId),
  )
  for (const id of ids) {
    try {
      const revision = revisionById.get(id)
      if (
        !revision ||
        (options.requireApproved !== false && revision.status !== 'approved') ||
        !revision.contentHash
      ) {
        throw new TypeError('Release Snapshot 只接受内容完整的 Approved Revision')
      }
      results.set(
        id,
        contentSnapshotFromRows(
          revision,
          generatedByRevision.get(id) ?? [],
          sensesByRevision.get(id) ?? [],
          contextsByRevision.get(id) ?? [],
          questionsByRevision.get(id) ?? [],
          examplesByRevision.get(id) ?? [],
          optionsByRevision.get(id) ?? [],
        ),
      )
    } catch (error) {
      results.set(id, { error })
    }
  }
  return results
}

export async function buildReleaseContentSnapshot(
  revisionId: string,
  handle: DbHandle = db,
  options: { requireApproved?: boolean } = {},
): Promise<ContentSnapshot> {
  const result = (await buildReleaseContentSnapshots([revisionId], handle, options)).get(revisionId)
  if (!result) throw new TypeError('Release Snapshot 只接受内容完整的 Approved Revision')
  if ('error' in result) throw result.error
  return result
}

function contentSnapshotFromRows(
  revision: SnapshotRevision,
  generated: (typeof wordRevisionGeneratedContents.$inferSelect)[],
  senses: (typeof wordSenses.$inferSelect)[],
  contexts: (typeof wordRevisionContexts.$inferSelect)[],
  questions: (typeof questionRevisions.$inferSelect)[],
  examples: (typeof wordExamples.$inferSelect)[],
  optionRows: (typeof questionOptions.$inferSelect)[],
): ContentSnapshot {
  if (generated.length !== 1) throw new TypeError('Revision 词卡投影不完整')
  const generatedContent = generated[0]
  if (!generatedContent) throw new TypeError('Revision 词卡投影不完整')
  const anchor = contexts.find((context) => context.kind === 'anchor_reading')
  const reading = anchor ? cardReadingFromAnchor(anchor) : null
  if (!reading) throw new TypeError('Revision 词卡阅读投影不完整')
  const contextById = new Map(contexts.map((context) => [context.id, context]))
  const senseByKey = new Map(senses.map((sense) => [sense.senseKey, sense]))
  const snapshot = releaseContentSnapshotV1Schema.parse({
    schemaVersion: 'release-content-snapshot.v1',
    word: { wordId: revision.wordId, lemma: revision.lemma },
    revision: { revisionId: revision.id, contentHash: revision.contentHash },
    // ADR 0096: priority no longer comes from the Revision; v3 freezes the wordbook scope value.
    learningPriority: null,
    card: {
      pronunciation: {
        general: generatedContent.pronunciationText.ipa,
        british: generatedContent.pronunciationText.uk || null,
        american: generatedContent.pronunciationText.us || null,
      },
      senses: senses.map((sense) => ({
        senseId: sense.publicId,
        position: sense.position,
        partOfSpeech: sense.partOfSpeech,
        definitionZh: sense.definitionZh,
        definitionEn: sense.definitionEn,
        usageNoteZh: sense.usageNote,
        examples: examples
          .filter((example) => example.wordSenseId === sense.id)
          .map((example) => ({
            position: example.position,
            sentence: example.sentence,
            translationZh: example.translationZh,
            targetText: example.targetText,
          })),
      })),
      reading,
    },
    questions: questions.map((question) => {
      const context = question.contextId ? contextById.get(question.contextId) : undefined
      if (
        !context?.text ||
        !context.targetText ||
        !question.questionKey ||
        !question.position ||
        !question.focus ||
        !question.promptZh ||
        !question.evidenceQuote ||
        !question.evidenceExplanationZh
      ) {
        throw new TypeError('Revision 题目投影不完整')
      }
      const questionKey = question.questionKey
      const base = {
        questionId: stableQuestionPublicId(revision.id, questionKey),
        position: question.position,
        focus: question.focus,
        context: {
          text: { en: context.text, zh: context.translationZh },
          targetText: context.targetText,
        },
        prompt: { en: question.prompt, zh: question.promptZh },
        explanationZh: question.explanation,
        evidence: {
          quote: question.evidenceQuote,
          explanationZh: question.evidenceExplanationZh,
        },
        senseId: question.senseKey ? (senseByKey.get(question.senseKey)?.publicId ?? null) : null,
      }
      if (question.type === 'true_false') {
        if (question.answerBoolean === null) throw new TypeError('判断题答案缺失')
        return { ...base, type: 'true_false' as const, answer: question.answerBoolean }
      }
      const questionOptions = optionRows.filter(
        (option) => option.questionRevisionId === question.id,
      )
      const optionByKey = new Map(questionOptions.map((option) => [option.optionKey, option]))
      const answer = question.answerKey ? optionByKey.get(question.answerKey) : undefined
      const comparison = question.distractorComparison
      const distractor = comparison ? optionByKey.get(comparison.distractorOptionKey) : undefined
      if (!answer?.optionKey || !comparison || !distractor?.optionKey) {
        throw new TypeError('单选题答案投影不完整')
      }
      return {
        ...base,
        type: 'single_choice' as const,
        options: questionOptions.map((option) => {
          if (!option.optionKey || !option.analysisZh) {
            throw new TypeError('单选题选项解析缺失')
          }
          return {
            optionId: stableOptionPublicId(revision.id, questionKey, option.optionKey),
            position: option.position,
            text: { en: option.text, zh: option.translationZh ?? '' },
            analysisZh: option.analysisZh,
          }
        }),
        answerOptionId: stableOptionPublicId(revision.id, questionKey, answer.optionKey),
        distractorComparison: {
          correctOptionId: stableOptionPublicId(revision.id, questionKey, answer.optionKey),
          distractorOptionId: stableOptionPublicId(revision.id, questionKey, distractor.optionKey),
          overviewZh: comparison.overviewZh,
          correctPointZh: comparison.correctPointZh,
          distractorPointZh: comparison.distractorPointZh,
          conclusionZh: comparison.conclusionZh,
        },
      }
    }),
  })
  return { snapshot, snapshotHash: stableGenerationHash(snapshot) }
}

function deliveryAssetId(item: TtsDeliveryItem | undefined, used: Set<string>): string | null {
  if (!item) return null
  used.add(item.slotInstanceKey)
  if (isOptionalAudioGap(item.reason)) return null
  if (item.reason || !item.audioAssetId) {
    throw new TypeError('音频交付项未通过完整性校验')
  }
  return item.audioAssetId
}

export async function buildReleaseContentSnapshotV2(
  revisionId: string,
  delivery: TtsDeliveryReadiness,
  handle: DbHandle = db,
): Promise<{ snapshot: ReleaseContentSnapshotV2; snapshotHash: string }> {
  if (releaseAudioBlockingReasons(delivery).length > 0) {
    throw new TypeError('音频交付项未通过完整性校验')
  }
  const { snapshot: content } = await buildReleaseContentSnapshot(revisionId, handle)
  const bySlot = new Map(delivery.items.map((item) => [item.slotInstanceKey, item]))
  const questionAudioByPublicId = new Map(
    delivery.items.flatMap((item) => {
      if (item.slotKey !== 'question.context' || !item.contentRef) return []
      return [[stableQuestionPublicId(revisionId, item.contentRef), item] as const]
    }),
  )
  const used = new Set<string>()
  const snapshot = releaseContentSnapshotV2Schema.parse({
    ...content,
    schemaVersion: 'release-content-snapshot.v2',
    card: {
      ...content.card,
      pronunciation: {
        ...content.card.pronunciation,
        britishAudioAssetId: deliveryAssetId(bySlot.get('word.pronunciation.uk'), used),
        americanAudioAssetId: deliveryAssetId(bySlot.get('word.pronunciation.us'), used),
      },
      reading: {
        ...content.card.reading,
        audioAssetId: deliveryAssetId(bySlot.get('card.reading'), used),
      },
    },
    questions: content.questions.map((question) => ({
      ...question,
      context: {
        ...question.context,
        audioAssetId: deliveryAssetId(questionAudioByPublicId.get(question.questionId), used),
      },
    })),
  })
  if (used.size !== delivery.items.length) {
    throw new TypeError('音频交付项无法映射到 Release Snapshot')
  }
  return { snapshot, snapshotHash: stableGenerationHash(snapshot) }
}

/**
 * ADR 0096 snapshot: v2 content plus the Revision's related vocabulary and the learning
 * priority currently set for the wordbook's purpose and theme.
 */
export async function buildReleaseContentSnapshotV3(
  revisionId: string,
  delivery: TtsDeliveryReadiness,
  scope: { purposeId: string; themeId: string },
  handle: DbHandle = db,
): Promise<{ snapshot: ReleaseContentSnapshotV3; snapshotHash: string }> {
  const { snapshot: content } = await buildReleaseContentSnapshotV2(revisionId, delivery, handle)
  const [relatedRows, priority] = await Promise.all([
    handle
      .select()
      .from(revisionContentModules)
      .where(
        and(
          eq(revisionContentModules.wordRevisionId, revisionId),
          eq(revisionContentModules.moduleType, 'related-vocabulary'),
        ),
      ),
    currentLearningPriority(handle, { wordId: content.word.wordId, ...scope }),
  ])
  const relatedRow = relatedRows[0]
  const related = relatedRow
    ? relatedVocabularyModuleV1Schema.safeParse({
        moduleKey: relatedRow.moduleKey,
        moduleType: relatedRow.moduleType,
        schemaVersion: relatedRow.schemaVersion,
        position: relatedRow.position,
        payload: relatedRow.payload,
        contentHash: relatedRow.contentHash,
      })
    : null
  if (related && !related.success) throw new TypeError('Revision 关联词投影无效')
  const snapshot = releaseContentSnapshotV3Schema.parse({
    ...content,
    schemaVersion: 'release-content-snapshot.v3',
    learningPriority: priority?.level ?? null,
    learningPriorityAssessmentId: priority?.assessmentId ?? null,
    relatedVocabulary: related?.success
      ? [...related.data.payload.items]
          .sort((left, right) => left.position - right.position)
          .map((item) => ({ term: item.term, relation: item.relation, noteZh: item.noteZh }))
      : [],
  })
  return { snapshot, snapshotHash: stableGenerationHash(snapshot) }
}
