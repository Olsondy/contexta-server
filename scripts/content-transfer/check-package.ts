import { getTableColumns, type Table } from 'drizzle-orm'
import { z } from 'zod'
import {
  audioAssets,
  contentThemeScopeRevisions,
  contentThemes,
  learningPurposes,
  questionOptions,
  questionRevisions,
  revisionAudioBindings,
  revisionContentModules,
  wordbooks,
  wordbookWords,
  wordExamples,
  wordPronunciationBindings,
  wordRevisionContexts,
  wordRevisionGeneratedContents,
  wordRevisions,
  wordSenses,
  words,
} from '@/db/schema'
import {
  contentModuleSchema,
  parseContentModule,
} from '@/modules/content/generation/content-modules/registry'
import {
  exerciseOutputSchema,
  generatedContentQuestionSchema,
  generatedQuestionSchema,
  lexicalOutputSchema,
} from '@/modules/content/generation/contracts'
import { TTS_AUDIO_MAX_BYTES, validateAudioMedia } from '@/modules/content/tts/audio-validation'
import type { PreviewClip } from '@/modules/content-transfer/import-contracts'
import { assertObjectKey } from '@/modules/object-storage'
import { readContentMigrationArchive } from '../content-migration/archive'
import { ContentMigrationError } from '../content-migration/failure'
import { describeMigrationField, type PackageRow } from '../content-migration/package'

const uuid = z.uuid()
const timestamp = z.iso.datetime({ offset: true })
const jsonTextList = z.array(z.string())

function checkRow(
  table: Table,
  row: Record<string, unknown>,
  fail: (field: string) => never,
  json: Record<string, z.ZodType> = {},
) {
  for (const [field, column] of Object.entries(getTableColumns(table))) {
    const value = row[field]
    if (value === undefined) {
      if (column.notNull && !column.hasDefault) fail(field)
      continue
    }
    if (value === null) {
      if (column.notNull) fail(field)
      continue
    }
    if (json[field]) {
      if (!json[field].safeParse(value).success) fail(field)
    } else if (column.columnType === 'PgUUID') {
      if (!uuid.safeParse(value).success) fail(field)
    } else if (column.enumValues?.length) {
      if (typeof value !== 'string' || !column.enumValues.includes(value)) fail(field)
    } else {
      switch (column.dataType) {
        case 'date':
          if (!timestamp.safeParse(value).success) fail(field)
          break
        case 'string':
          if (typeof value !== 'string' || value.includes('\0')) fail(field)
          break
        case 'number':
          if (typeof value !== 'number' || !Number.isSafeInteger(value)) fail(field)
          break
        case 'boolean':
          if (typeof value !== 'boolean') fail(field)
          break
        case 'array':
          if (!jsonTextList.safeParse(value).success) fail(field)
          break
        default:
          if (!z.json().safeParse(value).success) fail(field)
      }
    }
  }
}

export async function checkTransferPackage(
  path: string,
  progress: (done: number, total: number) => void,
) {
  let pkg: Awaited<ReturnType<typeof readContentMigrationArchive>>
  try {
    pkg = await readContentMigrationArchive(path)
  } catch (error) {
    if (error instanceof ContentMigrationError) {
      if (error.message.includes('length mismatch') || error.message.includes('Truncated'))
        throw new ContentMigrationError('内容包不完整，归档实际长度与清单不符。')
      if (error.message === 'Unsupported content archive')
        throw new ContentMigrationError('内容包归档格式不受支持，请重新导出。')
    }
    throw error
  }
  const { manifest, objectRanges } = pkg
  if (manifest.sourceEnvironment !== 'local')
    throw new ContentMigrationError('只能接收从本地导出的内容包。')
  if (!manifest.words.length) throw new ContentMigrationError('内容包中没有词条。')

  const invalid = (path: PropertyKey[]) => {
    throw new ContentMigrationError(
      `内容包字段不完整或无效：${describeMigrationField(manifest, path)}。`,
    )
  }
  const checkRows = (
    name: string,
    table: Table,
    rows: PackageRow[],
    validate?: (row: PackageRow, fail: (field: string) => never) => void,
  ) => {
    const ids = new Set<string>()
    rows.forEach((row, index) => {
      const fail = (field: string) => invalid([name, index, field])
      checkRow(table, row, fail)
      if (ids.has(row.id)) fail('id')
      ids.add(row.id)
      validate?.(row, fail)
    })
    return ids
  }
  const purposeIds = checkRows('learningPurposes', learningPurposes, manifest.learningPurposes)
  const themeIds = checkRows('contentThemes', contentThemes, manifest.contentThemes)
  const wordIds = checkRows('words', words, manifest.words)
  const bookIds = checkRows('wordbooks', wordbooks, manifest.wordbooks, (book, fail) => {
    if (!purposeIds.has(String(book.purposeId))) fail('purposeId')
    if (!themeIds.has(String(book.themeId))) fail('themeId')
  })
  checkRows('wordbookWords', wordbookWords, manifest.wordbookWords, (member, fail) => {
    if (!bookIds.has(String(member.wordbookId))) fail('wordbookId')
    if (!wordIds.has(String(member.wordId))) fail('wordId')
  })
  checkRows(
    'contentThemeScopeRevisions',
    contentThemeScopeRevisions,
    manifest.contentThemeScopeRevisions,
    (scope, fail) => {
      if (!themeIds.has(String(scope.themeId))) fail('themeId')
    },
  )
  const scopes = new Map(
    manifest.contentThemeScopeRevisions.map((scope) => [scope.id, scope.themeId]),
  )
  const revisionIds = new Set<string>()
  const clips: Record<string, PreviewClip> = {}
  const verified = new Map<string, PreviewClip>()
  async function checkClip(
    asset: { objectKey: string; id: string; mimeType: PreviewClip['mimeType']; byteSize: number },
    key: string,
    id: string,
    fail: (field: string) => never,
  ) {
    checkRow(audioAssets, asset, (field) => fail(`asset.${field}`))
    if (Object.hasOwn(clips, id)) fail('binding.id')
    const existing = verified.get(key)
    if (existing) {
      if (existing.mimeType !== asset.mimeType || existing.size !== asset.byteSize) fail('asset')
      clips[id] = existing
      return
    }
    const range = objectRanges.get(key)
    if (!range || range.size > TTS_AUDIO_MAX_BYTES) return fail('asset.byteSize')
    try {
      assertObjectKey(asset.objectKey)
      validateAudioMedia({ bytes: await pkg.readObject(key), mimeType: asset.mimeType })
    } catch {
      return fail('asset：音频损坏、格式无效或 SHA-256 不符')
    }
    const clip = { offset: range.offset, size: range.size, mimeType: asset.mimeType }
    clips[id] = clip
    verified.set(key, clip)
    progress(verified.size, objectRanges.size)
  }

  for (const [index, entry] of manifest.revisions.entries()) {
    const { revision } = entry
    const fail = (field: string) => invalid(['revisions', index, field])
    checkRow(wordRevisions, revision, (field) => fail(`revision.${field}`))
    if (revisionIds.has(revision.id)) fail('revision.id')
    revisionIds.add(revision.id)
    if (!wordIds.has(revision.wordId)) fail('revision.wordId')
    if (!purposeIds.has(revision.purposeId)) fail('revision.purposeId')
    if (scopes.get(revision.themeScopeRevisionId) !== revision.themeId)
      fail('revision.themeScopeRevisionId')
    for (const [position, row] of entry.contentModules.entries()) {
      checkRow(revisionContentModules, row, (field) => fail(`contentModules.${position}.${field}`))
      if (row.wordRevisionId !== revision.id) fail(`contentModules.${position}.wordRevisionId`)
      const { id: _id, wordRevisionId: _revision, createdAt: _created, ...module } = row
      try {
        parseContentModule(module)
      } catch {
        const issue = contentModuleSchema.safeParse(module)
        fail(
          `contentModules.${position}.${issue.success ? 'contentHash' : (issue.error.issues[0]?.path.join('.') ?? 'payload')}`,
        )
      }
    }
    const senseIds = new Set(entry.senses.map((sense) => sense.id))
    const contextIds = new Set(entry.contexts.map((context) => context.id))
    const questionIds = new Set(entry.questions.map((question) => question.id))
    for (const row of entry.senses) {
      checkRow(wordSenses, row, (field) => fail(`senses.${field}`))
      if (row.wordRevisionId !== revision.id) fail('senses.wordRevisionId')
    }
    for (const row of entry.examples) {
      checkRow(wordExamples, row, fail)
      if (!senseIds.has(row.wordSenseId)) fail('examples.wordSenseId')
    }
    if (entry.generatedContent) {
      if (entry.generatedContent.wordRevisionId !== revision.id)
        fail('generatedContent.wordRevisionId')
      checkRow(wordRevisionGeneratedContents, entry.generatedContent, fail, {
        pronunciationText: lexicalOutputSchema.shape.pronunciationText,
        relatedWords: lexicalOutputSchema.shape.relatedWords,
      })
    }
    for (const row of entry.contexts) {
      if (row.wordRevisionId !== revision.id) fail('contexts.wordRevisionId')
      checkRow(wordRevisionContexts, row, fail, {
        paragraphs: jsonTextList,
        targetOccurrences: exerciseOutputSchema.shape.anchorReading.shape.targetOccurrences,
      })
    }
    for (const row of entry.questions) {
      if (row.wordRevisionId !== revision.id) fail('questions.wordRevisionId')
      checkRow(questionRevisions, row, (field) => fail(`questions.${field}`), {
        learningSupport: generatedQuestionSchema.options[0].shape.learningSupport,
        distractorComparison: generatedContentQuestionSchema.options[0].shape.distractorComparison,
      })
      if (row.contextId && !contextIds.has(row.contextId)) fail('questions.contextId')
    }
    for (const row of entry.options) {
      checkRow(questionOptions, row, fail)
      if (!questionIds.has(row.questionRevisionId)) fail('options.questionRevisionId')
    }
    for (const { asset, binding } of entry.audio) {
      checkRow(revisionAudioBindings, binding, (field) => fail(`audio.binding.${field}`))
      if (binding.wordRevisionId !== revision.id || binding.audioAssetId !== asset.id)
        fail('audio.binding')
      await checkClip(asset, asset.objectKey, binding.id, fail)
    }
  }
  for (const [index, entry] of (manifest.pronunciations ?? []).entries()) {
    const fail = (field: string) => invalid(['pronunciations', index, field])
    if (!wordIds.has(entry.binding.wordId)) fail('binding.wordId')
    if (entry.binding.audioAssetId !== entry.asset.id) fail('binding.audioAssetId')
    checkRow(wordPronunciationBindings, entry.binding, fail)
    await checkClip(
      entry.asset,
      entry.packageObjectKey ?? entry.asset.objectKey,
      entry.binding.id,
      fail,
    )
  }
  return { pkg, clips }
}
