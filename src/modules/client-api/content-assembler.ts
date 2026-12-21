import type { z } from 'zod'
import { clientContentSchemaVersion } from '@/modules/client-api/contracts/common'
import {
  type QuestionContentV1,
  type ReleaseItemContentV1,
  releaseItemContentV1Schema,
  releaseWordSummaryV1Schema,
  wordbookCatalogItemV1Schema,
} from '@/modules/client-api/contracts/content'
import { highlightTargets, type ReadingSegment } from '@/modules/content/reading-highlight'
import type {
  ClientReleaseItemSource,
  ClientReleaseWordbookSource,
} from '@/modules/content/release/client-reader'
import {
  type ReleaseContentSnapshot,
  type ReleaseSnapshotQuestion,
  snapshotHasAudio,
} from '@/modules/content/release/contracts'
import { getWordbookCover } from '@/modules/content/wordbook-cover-titles'
import { wordAccessLevel } from '@/modules/wordbook-entitlements/domain'

/**
 * Marks whole-word target matches; a published target must occur in its frozen text, except in a
 * reading comprehension context, which may leave the target word out.
 */
function highlightedSegments(
  text: string,
  targets: readonly string[],
  { optional = false }: { optional?: boolean } = {},
): ReadingSegment[] {
  const segments = highlightTargets(text, targets)
  if (segments) return segments
  if (optional) return [{ type: 'text', text }]
  throw new TypeError('Published target occurrence is not present in its frozen text')
}

export function assemblePronunciation(snapshot: ReleaseContentSnapshot) {
  const text = {
    uk: snapshot.card.pronunciation.british ?? snapshot.card.pronunciation.general,
    us: snapshot.card.pronunciation.american ?? snapshot.card.pronunciation.general,
  }
  return snapshotHasAudio(snapshot)
    ? {
        ...text,
        ukAudioAssetId: snapshot.card.pronunciation.britishAudioAssetId,
        usAudioAssetId: snapshot.card.pronunciation.americanAudioAssetId,
      }
    : text
}

const publicPartsOfSpeech = new Set([
  'noun',
  'verb',
  'adjective',
  'adverb',
  'preposition',
  'conjunction',
  'pronoun',
  'interjection',
])

function senses(snapshot: ReleaseContentSnapshot) {
  return snapshot.card.senses.map((sense) => ({
    senseId: sense.senseId,
    position: sense.position,
    partOfSpeech: publicPartsOfSpeech.has(sense.partOfSpeech) ? sense.partOfSpeech : 'other',
    definitionZh: sense.definitionZh,
  }))
}

export function assembleQuestionContent(
  snapshotQuestion: ReleaseSnapshotQuestion,
): QuestionContentV1 {
  const context = {
    // A reading comprehension context may leave the target word out; it is then plain text.
    segments: highlightedSegments(
      snapshotQuestion.context.text.en,
      [snapshotQuestion.context.targetText],
      { optional: snapshotQuestion.focus === 'reading_comprehension' },
    ),
    translationZh: snapshotQuestion.context.text.zh,
    ...('audioAssetId' in snapshotQuestion.context
      ? { audioAssetId: snapshotQuestion.context.audioAssetId }
      : {}),
  }
  const solutionBase = {
    explanationZh: snapshotQuestion.explanationZh,
    evidence: [snapshotQuestion.evidence],
  }
  if (snapshotQuestion.type === 'true_false') {
    return {
      questionId: snapshotQuestion.questionId,
      position: snapshotQuestion.position,
      questionType: 'true-false.v1',
      context,
      statement: snapshotQuestion.prompt,
      solution: { ...solutionBase, answer: { value: snapshotQuestion.answer } },
    }
  }
  return {
    questionId: snapshotQuestion.questionId,
    position: snapshotQuestion.position,
    questionType: 'single-choice.v1',
    context,
    prompt: snapshotQuestion.prompt,
    options: snapshotQuestion.options.map((option) => ({
      optionId: option.optionId,
      position: option.position,
      text: option.text,
    })),
    solution: {
      ...solutionBase,
      answer: { optionId: snapshotQuestion.answerOptionId },
      optionAnalyses: snapshotQuestion.options.map((option) => ({
        optionId: option.optionId,
        explanationZh: option.analysisZh,
      })),
      distractorComparison: {
        distractorOptionId: snapshotQuestion.distractorComparison.distractorOptionId,
        overviewZh: snapshotQuestion.distractorComparison.overviewZh,
        correctPointZh: snapshotQuestion.distractorComparison.correctPointZh,
        distractorPointZh: snapshotQuestion.distractorComparison.distractorPointZh,
        conclusionZh: snapshotQuestion.distractorComparison.conclusionZh,
      },
    },
  }
}

export function assembleWordbook(
  source: ClientReleaseWordbookSource,
  publicAssetOrigin: string,
  trialWordCount: number,
) {
  const cover = getWordbookCover({
    wordbookId: source.wordbookId,
    coverPresetKey: source.coverPresetKey,
    name: source.titleZh,
    titleEn: source.titleEn,
  })
  const absolute = (assetPath: string) =>
    new URL(assetPath, `${publicAssetOrigin.replace(/\/$/, '')}/`).toString()
  return wordbookCatalogItemV1Schema.parse({
    wordbookId: source.wordbookId,
    code: source.code,
    purposeCode: source.purposeCode,
    purposeName: source.purposeName,
    themeName: source.themeName,
    titleZh: source.titleZh,
    titleEn: source.titleEn,
    description: source.description,
    cover: { url: absolute(cover.url), thumbnailUrl: absolute(cover.thumbnailUrl) },
    availability: source.availability,
    releaseId: source.releaseId,
    totalWordCount: source.totalWordCount,
    accessTier: source.accessTier,
    trialWordCount: source.accessTier === 'paid' ? trialWordCount : null,
  })
}

export function assembleReleaseWordSummary(
  source: ClientReleaseItemSource,
  trialWordCount: number,
) {
  return releaseWordSummaryV1Schema.parse({
    releaseItemId: source.releaseItemId,
    wordId: source.wordId,
    position: source.position,
    word: source.snapshot.word.lemma,
    pronunciation: assemblePronunciation(source.snapshot),
    senses: senses(source.snapshot),
    learningPriority: source.snapshot.learningPriority,
    questionCount: source.snapshot.questions.length,
    access: wordAccessLevel(source.accessTier, source.position, trialWordCount),
  })
}

export function assembleReleaseItemContent(source: ClientReleaseItemSource): ReleaseItemContentV1 {
  const snapshot = source.snapshot
  return releaseItemContentV1Schema.parse({
    clientSchemaVersion: clientContentSchemaVersion,
    wordbookId: source.wordbookId,
    releaseId: source.releaseId,
    releaseItemId: source.releaseItemId,
    wordId: source.wordId,
    position: source.position,
    word: snapshot.word.lemma,
    pronunciation: assemblePronunciation(snapshot),
    senses: senses(snapshot),
    learningPriority: snapshot.learningPriority,
    relatedVocabulary:
      snapshot.schemaVersion === 'release-content-snapshot.v3' ? snapshot.relatedVocabulary : [],
    cardReading: {
      title: snapshot.card.reading.title,
      ...(snapshotHasAudio(snapshot) ? { audioAssetId: snapshot.card.reading.audioAssetId } : {}),
      paragraphs: snapshot.card.reading.paragraphs.map((paragraph) => {
        // Occurrences name only the paragraphs that contain the target; the others are plain text.
        const targets = snapshot.card.reading.targetOccurrences
          .filter((occurrence) => occurrence.paragraph === paragraph.position)
          .map((occurrence) => occurrence.text)
        return {
          segments: targets.length
            ? highlightedSegments(paragraph.textEn, targets)
            : [{ type: 'text' as const, text: paragraph.textEn }],
          translationZh: paragraph.translationZh,
        }
      }),
    },
    questions: snapshot.questions.map(assembleQuestionContent),
  })
}

export type AssembledWordbook = z.infer<typeof wordbookCatalogItemV1Schema>
