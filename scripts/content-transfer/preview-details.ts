import { inArray } from 'drizzle-orm'
import { revisionContentModules } from '@/db/schema'
import { practiceSetPayloadV1Schema } from '@/modules/content/generation/content-modules/practice-set-v1'
import { contentModuleRegistry } from '@/modules/content/generation/content-modules/registry'
import { pronunciationReading, readingFacts } from '@/modules/content/tts/word-pronunciation'
import type {
  PreviewBook,
  PreviewSection,
  PreviewWord,
} from '@/modules/content-transfer/import-contracts'
import type { MigrationHandle } from '../content-migration/database'
import type { MigrationGroupPlan } from '../content-migration/group-plan'
import type {
  ContentMigrationManifest,
  ContentMigrationRevisionEntry,
} from '../content-migration/package'

function textLines(value: unknown): string[] {
  if (typeof value === 'string') return value.trim() ? [value] : []
  if (Array.isArray(value)) return value.flatMap(textLines)
  if (!value || typeof value !== 'object') return []
  // Keys and positions identify records inside a module; the preview shows their content.
  return Object.entries(value).flatMap(([key, child]) =>
    key.endsWith('Key') || key === 'position' ? [] : textLines(child),
  )
}

function displayLines(version: unknown, payload: unknown) {
  if (version !== 'practice-set.v1') return textLines(payload)
  const parsed = practiceSetPayloadV1Schema.safeParse(payload)
  if (!parsed.success) return textLines(payload)
  return [...parsed.data.questions]
    .sort((a, b) => a.position - b.position)
    .flatMap((question) => [
      ...textLines([question.context.text, question.prompt]),
      ...(question.questionType === 'single-choice.v1'
        ? [...question.options]
            .sort((a, b) => a.position - b.position)
            .map(
              (option, index) =>
                `${String.fromCharCode(65 + index)}. ${option.text.en} · ${option.text.zh}${option.optionKey === question.answer.optionKey ? '（正确）' : ''}`,
            )
        : [...textLines(question.statement), question.answer.value ? '答案：正确' : '答案：错误']),
    ])
}

type DisplayModule = {
  moduleKey: unknown
  schemaVersion: unknown
  payload: unknown
  position: unknown
}
function contentSections(modules: DisplayModule[]): PreviewSection[] {
  return [...modules]
    .sort((a, b) => Number(a.position) - Number(b.position))
    .map((module) => ({
      id: String(module.moduleKey),
      title:
        Object.values(contentModuleRegistry).find(
          (item) => item.schemaVersion === module.schemaVersion,
        )?.titleZh ?? '内容',
      lines: displayLines(module.schemaVersion, module.payload),
    }))
}

function incomingSections(entry: ContentMigrationRevisionEntry) {
  if (entry.contentModules.length)
    return contentSections(
      entry.contentModules.map((module) => ({
        moduleKey: module.moduleKey,
        schemaVersion: module.schemaVersion,
        payload: module.payload,
        position: module.position,
      })),
    )
  return [
    {
      id: 'lexical',
      title: '词义与例句',
      lines: entry.senses.flatMap((sense) => [
        ...textLines([sense.partOfSpeech, sense.definitionZh, sense.definitionEn, sense.usageNote]),
        ...entry.examples
          .filter((example) => example.wordSenseId === sense.id)
          .flatMap((example) => textLines([example.sentence, example.translationZh])),
      ]),
    },
    {
      id: 'reading',
      title: '阅读与语境',
      lines: entry.contexts.flatMap((row) =>
        textLines([row.title, row.titleZh, row.paragraphs, row.text, row.translationZh]),
      ),
    },
    {
      id: 'practice',
      title: '练习与解析',
      lines: entry.questions.flatMap((row) => [
        ...textLines([row.prompt, row.promptZh]),
        ...entry.options
          .filter((option) => option.questionRevisionId === row.id)
          .flatMap((option) => textLines([option.text, option.translationZh, option.analysisZh])),
        ...textLines([row.explanation, row.evidenceQuote, row.evidenceExplanationZh]),
      ]),
    },
  ].filter(({ lines }) => lines.length)
}

export async function buildPreviewBook(
  manifest: ContentMigrationManifest,
  plan: MigrationGroupPlan,
  tx: MigrationHandle,
): Promise<PreviewBook> {
  const entries = new Map(manifest.revisions.map((entry) => [entry.revision.id, entry]))
  const lemmas = new Map(
    manifest.words.map((word) => [word.id, String(word.lemma ?? word.normalizedLemma)]),
  )
  const book = manifest.wordbooks.find(({ code }) => code === plan.wordbookCode)
  const targetIds = plan.revisions.flatMap((line) => (line.targetId ? [line.targetId] : []))
  const targetModules = new Map<string, DisplayModule[]>()
  if (targetIds.length) {
    const rows = await tx
      .select({
        revisionId: revisionContentModules.wordRevisionId,
        moduleKey: revisionContentModules.moduleKey,
        schemaVersion: revisionContentModules.schemaVersion,
        payload: revisionContentModules.payload,
        position: revisionContentModules.position,
      })
      .from(revisionContentModules)
      .where(inArray(revisionContentModules.wordRevisionId, targetIds))
    for (const row of rows) {
      const modules = targetModules.get(row.revisionId) ?? []
      modules.push(row)
      targetModules.set(row.revisionId, modules)
    }
  }
  const words: PreviewWord[] = []
  const wordsWithRevision = new Set<string>()
  for (const line of plan.revisions) {
    const entry = entries.get(line.id)
    if (!entry) throw new Error('Preview revision missing from manifest')
    const wordId = entry.revision.wordId
    const lemma = lemmas.get(wordId) ?? wordId
    wordsWithRevision.add(wordId)
    const pronunciation = entry.contentModules.find(
      (module) => module.moduleType === 'pronunciation',
    )?.payload
    const missingAudio = (entry.expectedAudio ?? []).some(({ slot, sourceTextHash }) => {
      if (slot === 'word.pronunciation.us' || slot === 'word.pronunciation.uk') {
        const accent = slot.endsWith('.uk') ? 'british' : 'american'
        const reading = pronunciationReading(pronunciation, accent)
        return !manifest.pronunciations?.some(
          ({ binding }) =>
            binding.wordId === wordId &&
            binding.accent === accent &&
            binding.sourceTextHash === sourceTextHash &&
            (binding.phonetic === undefined ||
              readingFacts(binding.phonetic).readingKey === reading.readingKey),
        )
      }
      return !entry.audio.some(
        ({ binding }) =>
          binding.slotInstanceKey === slot && binding.sourceTextHash === sourceTextHash,
      )
    })
    words.push({
      id: line.id,
      lemma,
      outcome: line.outcome,
      source: incomingSections(entry),
      previous:
        line.targetId && (line.outcome === 'updated' || line.outcome === 'skippedChanged')
          ? contentSections(targetModules.get(line.targetId) ?? [])
          : null,
      audio: plan.audio.filter(
        (clip) => clip.revisionId === line.id || (!clip.revisionId && clip.wordId === wordId),
      ),
      issues: plan.report.conflicts.filter(
        (issue) => issue.startsWith(`${lemma} `) || issue.startsWith(`${lemma}：`),
      ),
      missingAudio,
    })
  }
  const members = book
    ? manifest.wordbookWords
        .filter((member) => member.wordbookId === book.id)
        .map((member) => member.wordId)
    : plan.audio.map((clip) => clip.wordId)
  for (const id of new Set(members)) {
    if (wordsWithRevision.has(id)) continue
    words.push({
      id,
      lemma: lemmas.get(id) ?? id,
      outcome: null,
      source: [],
      previous: null,
      audio: plan.audio.filter((clip) => clip.wordId === id),
      issues: [],
      missingAudio: false,
    })
  }
  return {
    code: book?.code ?? '',
    name: String(book?.name ?? '未归入词本的词条'),
    digest: plan.digest,
    words,
  }
}
