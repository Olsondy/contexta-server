import { and, eq, inArray, sql } from 'drizzle-orm'
import {
  audioAssets,
  revisionAudioBindings,
  revisionContentModules,
  ttsJobItems,
  wordPronunciationBindings,
  wordRevisions,
  words,
} from '@/db/schema'
import type { DbHandle } from '@/modules/audit/service'
import type { TtsAccentRequirement } from '@/modules/content/generation/tts-capabilities'
import {
  loadRevisionContentPackages,
  type RevisionContentPackage,
} from '@/modules/content/revision-content-service'
import {
  getObjectStorageProvider,
  ObjectStorageError,
  type ObjectStorageProvider,
  sha256Bytes,
} from '@/modules/object-storage'
import { britishPronunciationExpected } from '@/modules/system-parameters/service'
import {
  AudioMediaValidationError,
  TTS_AUDIO_MAX_BYTES,
  TTS_AUDIO_MAX_DURATION_MS,
  validateAudioMedia,
} from './audio-validation'
import { expectedTtsCapability } from './batch-audio-selection'
import type { TtsSourceInput } from './contracts'
import { extractTtsSourceInputs, ttsSourceInputsFromTexts } from './source-inputs'
import { pronunciationReading, pronunciationSlot } from './word-pronunciation'

export type TtsDeliveryReasonCode =
  | 'audio_missing'
  | 'audio_stale'
  | 'audio_asset_invalid'
  | 'audio_object_missing'
  | 'audio_object_invalid'
  | 'audio_storage_unavailable'

export type TtsDeliveryItem = {
  slotKey: 'word.pronunciation.us' | 'word.pronunciation.uk' | 'card.reading' | 'question.context'
  slotInstanceKey: string
  accent: TtsAccentRequirement
  contentRef: string | null
  sourceTextHash: string
  audioAssetId: string | null
  reason: TtsDeliveryReasonCode | null
}

export type TtsDeliveryReadiness = {
  ready: boolean
  reasons: TtsDeliveryReasonCode[]
  items: TtsDeliveryItem[]
}

export type AssetFacts = {
  id: string | null
  storageBackend: string | null
  bucketRole: string | null
  objectKey: string | null
  sha256: string | null
  mimeType: string | null
  byteSize: number | null
  durationMs: number | null
}

export function audioAssetProblem(
  asset: AssetFacts,
  backend: string,
): TtsDeliveryReasonCode | null {
  if (
    !asset.id ||
    !asset.objectKey ||
    !asset.sha256 ||
    !['s3', 'local', 'fake'].includes(backend) ||
    !/^[a-f0-9]{64}$/u.test(asset.sha256) ||
    asset.storageBackend !== backend ||
    asset.bucketRole !== 'media' ||
    (asset.mimeType !== 'audio/mpeg' && asset.mimeType !== 'audio/wav') ||
    !asset.byteSize ||
    asset.byteSize > TTS_AUDIO_MAX_BYTES ||
    !asset.durationMs ||
    asset.durationMs > TTS_AUDIO_MAX_DURATION_MS
  ) {
    return 'audio_asset_invalid'
  }
  return null
}

async function verifyAsset(
  asset: AssetFacts,
  storage: ObjectStorageProvider | undefined,
  verifyObjects: boolean,
): Promise<TtsDeliveryReasonCode | null> {
  if (!asset.storageBackend) return 'audio_asset_invalid'
  try {
    storage ??= getObjectStorageProvider(asset.storageBackend)
  } catch {
    return 'audio_storage_unavailable'
  }
  const problem = audioAssetProblem(asset, storage.adapterKey)
  if (problem) return problem
  if (!verifyObjects) return null
  if (
    !asset.objectKey ||
    !asset.sha256 ||
    (asset.mimeType !== 'audio/mpeg' && asset.mimeType !== 'audio/wav') ||
    !asset.durationMs
  )
    return 'audio_asset_invalid'
  try {
    const object = await storage.getObject({
      bucketRole: 'media',
      objectKey: asset.objectKey,
      expectedSha256: asset.sha256,
    })
    if (
      object.mimeType !== asset.mimeType ||
      object.bytes.byteLength !== asset.byteSize ||
      sha256Bytes(object.bytes) !== asset.sha256
    ) {
      return 'audio_object_invalid'
    }
    validateAudioMedia({
      bytes: object.bytes,
      mimeType: asset.mimeType,
      reportedDurationMs: asset.durationMs,
    })
    return null
  } catch (error) {
    if (error instanceof ObjectStorageError) {
      if (error.category === 'not_found') return 'audio_object_missing'
      if (error.category === 'unavailable') return 'audio_storage_unavailable'
      return 'audio_object_invalid'
    }
    if (error instanceof AudioMediaValidationError) return 'audio_object_invalid'
    return 'audio_storage_unavailable'
  }
}

async function loadBindings(revisionIds: readonly string[], handle: DbHandle) {
  const assetFields = {
    id: audioAssets.id,
    storageBackend: audioAssets.storageBackend,
    bucketRole: audioAssets.bucketRole,
    objectKey: audioAssets.objectKey,
    sha256: audioAssets.sha256,
    mimeType: audioAssets.mimeType,
    byteSize: audioAssets.byteSize,
    durationMs: audioAssets.durationMs,
    objectDeletedAt: audioAssets.objectDeletedAt,
  }
  const [version, pronunciation] = await Promise.all([
    handle
      .select({
        revisionId: revisionAudioBindings.wordRevisionId,
        slotInstanceKey: revisionAudioBindings.slotInstanceKey,
        sourceTextHash: revisionAudioBindings.sourceTextHash,
        status: revisionAudioBindings.status,
        ...assetFields,
      })
      .from(revisionAudioBindings)
      .leftJoin(audioAssets, eq(audioAssets.id, revisionAudioBindings.audioAssetId))
      .where(
        and(
          inArray(revisionAudioBindings.wordRevisionId, [...revisionIds]),
          inArray(revisionAudioBindings.slotKey, ['card.reading', 'question.context']),
          inArray(revisionAudioBindings.status, ['active', 'stale']),
        ),
      ),
    handle
      .select({
        revisionId: wordRevisions.id,
        accent: wordPronunciationBindings.accent,
        readingKey: wordPronunciationBindings.readingKey,
        pronunciation: sql<unknown>`(select module.payload from ${revisionContentModules} module
          where module.word_revision_id = ${wordRevisions.id}
            and module.module_type = 'pronunciation' and module.schema_version = 'pronunciation.v1'
          order by module.position limit 1)`,
        sourceTextHash: wordPronunciationBindings.sourceTextHash,
        status: wordPronunciationBindings.status,
        ...assetFields,
      })
      .from(wordRevisions)
      .innerJoin(
        wordPronunciationBindings,
        eq(wordRevisions.wordId, wordPronunciationBindings.wordId),
      )
      .leftJoin(audioAssets, eq(audioAssets.id, wordPronunciationBindings.audioAssetId))
      .where(
        and(
          inArray(wordRevisions.id, [...revisionIds]),
          inArray(wordPronunciationBindings.status, ['active', 'stale']),
        ),
      ),
  ])
  return [
    ...version,
    ...pronunciation.flatMap(({ accent, readingKey, pronunciation: payload, ...row }) =>
      pronunciationReading(payload, accent).readingKey === readingKey
        ? [{ ...row, slotInstanceKey: pronunciationSlot(accent) }]
        : [],
    ),
  ]
}

type Bindings = Awaited<ReturnType<typeof loadBindings>>

/** Compares each expected slot with its binding; shared by the full check and the overview. */
async function evaluateDelivery(
  expectedByRevision: ReadonlyMap<string, TtsSourceInput[]>,
  bindings: Bindings,
  storage: ObjectStorageProvider | undefined,
  verifyObjects: boolean,
): Promise<Map<string, TtsDeliveryReadiness>> {
  const result = new Map<string, TtsDeliveryReadiness>()
  const bindingBySlot = new Map(
    bindings.map((binding) => [`${binding.revisionId}:${binding.slotInstanceKey}`, binding]),
  )
  const verificationByAsset = new Map<string, Promise<TtsDeliveryReasonCode | null>>()
  for (const [revisionId, expected] of expectedByRevision) {
    const items: TtsDeliveryItem[] = []
    for (const source of expected) {
      const binding = bindingBySlot.get(`${revisionId}:${source.slotInstanceKey}`)
      if (!binding) {
        items.push({ ...source, audioAssetId: null, reason: 'audio_missing' })
        continue
      }
      if (binding.status !== 'active' || binding.sourceTextHash !== source.sourceTextHash) {
        items.push({ ...source, audioAssetId: binding.id, reason: 'audio_stale' })
        continue
      }
      const assetId = binding.id
      if (!assetId || binding.objectDeletedAt) {
        items.push({ ...source, audioAssetId: null, reason: 'audio_asset_invalid' })
        continue
      }
      let verification = verificationByAsset.get(assetId)
      if (!verification) {
        verification = verifyAsset(binding, storage, verifyObjects)
        verificationByAsset.set(assetId, verification)
      }
      items.push({ ...source, audioAssetId: assetId, reason: await verification })
    }
    const reasons = [...new Set(items.flatMap((item) => (item.reason ? [item.reason] : [])))]
    result.set(revisionId, { ready: reasons.length === 0, reasons, items })
  }
  return result
}

/**
 * Question contexts are optional. A version needs them once it has taken them up: any context
 * was bound or requested, so a partial failure still shows the rest as missing.
 */
export async function loadQuestionContextRevisions(
  revisionIds: readonly string[],
  handle: DbHandle,
): Promise<Set<string>> {
  const ids = [...new Set(revisionIds)]
  if (ids.length === 0) return new Set()
  const [bound, requested] = await Promise.all([
    handle
      .selectDistinct({ revisionId: revisionAudioBindings.wordRevisionId })
      .from(revisionAudioBindings)
      .where(
        and(
          inArray(revisionAudioBindings.wordRevisionId, ids),
          eq(revisionAudioBindings.slotKey, 'question.context'),
        ),
      ),
    handle
      .selectDistinct({ revisionId: ttsJobItems.wordRevisionId })
      .from(ttsJobItems)
      .where(
        and(inArray(ttsJobItems.wordRevisionId, ids), eq(ttsJobItems.slotKey, 'question.context')),
      ),
  ])
  return new Set(
    [...bound, ...requested].flatMap(({ revisionId }) => (revisionId ? [revisionId] : [])),
  )
}

export async function loadTtsDeliveryReadiness(
  revisionIds: readonly string[],
  handle: DbHandle,
  storage: ObjectStorageProvider | undefined,
  // Listing pages check bindings and asset records only; activation also reads every object.
  {
    verifyObjects = true,
    preloadedPackages,
    forRelease = false,
  }: {
    verifyObjects?: boolean
    forRelease?: boolean
    preloadedPackages?: ReadonlyMap<string, RevisionContentPackage | null>
  } = {},
): Promise<Map<string, TtsDeliveryReadiness>> {
  const uniqueRevisionIds = [...new Set(revisionIds)]
  if (uniqueRevisionIds.length === 0) return new Map()
  const [bindings, packages, includeBritish, questionContexts] = await Promise.all([
    loadBindings(uniqueRevisionIds, handle),
    preloadedPackages ?? loadRevisionContentPackages(uniqueRevisionIds, handle),
    britishPronunciationExpected(handle),
    loadQuestionContextRevisions(uniqueRevisionIds, handle),
  ])
  const boundBritish = new Set(
    bindings
      .filter((row) => row.slotInstanceKey === 'word.pronunciation.uk' && row.status === 'active')
      .map((row) => row.revisionId),
  )
  const expectedByRevision = new Map<string, TtsSourceInput[]>()
  for (const revisionId of uniqueRevisionIds) {
    const content = packages.get(revisionId)
    expectedByRevision.set(
      revisionId,
      content
        ? extractTtsSourceInputs({
            capability: expectedTtsCapability({
              british: includeBritish || (forRelease && boundBritish.has(revisionId)),
              questionContext: questionContexts.has(revisionId),
            }),
            packageValue: content.packageValue,
            lemma: content.revision.lemma,
          })
        : [],
    )
  }
  return evaluateDelivery(expectedByRevision, bindings, storage, verifyObjects)
}

/**
 * Audio readiness for listing pages without loading content packages (issue #173): only the
 * texts audio is generated from are read, straight from the modules. Packages are not validated,
 * so a damaged package still shows its audio here; the full plan blocks it before publishing.
 */
export async function loadTtsDeliveryOverview(
  revisionIds: readonly string[],
  handle: DbHandle,
  storage?: ObjectStorageProvider,
  forRelease = false,
  allKinds = false,
): Promise<Map<string, TtsDeliveryReadiness>> {
  const uniqueRevisionIds = [...new Set(revisionIds)]
  if (uniqueRevisionIds.length === 0) return new Map()
  const idList = sql.join(
    uniqueRevisionIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  )
  const [bindings, revisions, includeBritish, questionContexts, textRows] = await Promise.all([
    loadBindings(uniqueRevisionIds, handle),
    handle
      .select({
        id: wordRevisions.id,
        lemma: words.lemma,
        contentStandardKey: wordRevisions.contentStandardKey,
        contentStandardVersion: wordRevisions.contentStandardVersion,
      })
      .from(wordRevisions)
      .innerJoin(words, eq(words.id, wordRevisions.wordId))
      .where(inArray(wordRevisions.id, uniqueRevisionIds)),
    allKinds || britishPronunciationExpected(handle),
    allKinds ? new Set<string>() : loadQuestionContextRevisions(uniqueRevisionIds, handle),
    handle.execute<{
      revision_id: string
      reading: { contextId: string; title: string; paragraphs: string[] } | null
      questions: Array<{ questionKey: string; contextText: string }> | null
    }>(sql`
      select r.id as revision_id,
        (select jsonb_build_object(
            'contextId', m.payload->>'contextKey',
            'title', m.payload->'title'->>'en',
            'paragraphs', (select coalesce(jsonb_agg(p->>'textEn' order by o), '[]'::jsonb)
              from jsonb_array_elements(m.payload->'paragraphs') with ordinality x(p, o)))
          from ${revisionContentModules} m
          where m.word_revision_id = r.id and m.module_type = 'anchor-reading') as reading,
        (select (select coalesce(jsonb_agg(jsonb_build_object(
              'questionKey', q->>'questionKey', 'contextText', q->'context'->'text'->>'en')
            order by o), '[]'::jsonb)
            from jsonb_array_elements(m.payload->'questions') with ordinality x(q, o))
          from ${revisionContentModules} m
          where m.word_revision_id = r.id and m.module_type = 'practice-set') as questions
      from ${wordRevisions} r where r.id in (${idList})
    `),
  ])
  const boundBritish = new Set(
    bindings
      .filter((row) => row.slotInstanceKey === 'word.pronunciation.uk' && row.status === 'active')
      .map((row) => row.revisionId),
  )
  const textsById = new Map(textRows.map((row) => [row.revision_id, row]))
  // Every requested id gets an entry, like the full check; unknown ids require no audio.
  const expectedByRevision = new Map<string, TtsSourceInput[]>(
    uniqueRevisionIds.map((id) => [id, []]),
  )
  for (const revision of revisions) {
    const texts = textsById.get(revision.id)
    // Without a content standard or any module there is no package, hence no audio requirement.
    const hasContent = Boolean(
      revision.contentStandardKey &&
        revision.contentStandardVersion &&
        (texts?.reading || texts?.questions),
    )
    expectedByRevision.set(
      revision.id,
      hasContent
        ? ttsSourceInputsFromTexts(
            expectedTtsCapability({
              british: includeBritish || (forRelease && boundBritish.has(revision.id)),
              questionContext: allKinds || questionContexts.has(revision.id),
            }),
            {
              lemma: revision.lemma,
              reading: texts?.reading ?? null,
              questions: texts?.questions ?? [],
            },
          )
        : [],
    )
  }
  return evaluateDelivery(expectedByRevision, bindings, storage, false)
}
