import 'server-only'
import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, or } from 'drizzle-orm'
import { revisionContentModules, ttsJobItems } from '@/db/schema'
import { businessDateRange } from '@/lib/business-calendar'
import type { DbHandle } from '@/modules/audit/service'
import type { TtsContentSlotKey } from '@/modules/content/generation/tts-capabilities'
import { loadRevisionContentPackages } from '@/modules/content/revision-content-service'
import { listWordAudioPackageScope } from '@/modules/content/service'
import { ContentServiceError } from '@/modules/content/service-contracts'
import { britishPronunciationExpected } from '@/modules/system-parameters/service'
import {
  type AudioPackageOverview,
  type AudioPackageScope,
  audioPackageKinds,
} from './audio-package-scope'
import { expectedTtsCapability } from './batch-audio-selection'
import { loadTtsDeliveryOverview, type TtsDeliveryItem } from './delivery-readiness'
import { assignTtsExportAudioFiles, type TtsExportManifestRow } from './export-contracts'
import { extractTtsSourceInputs } from './source-inputs'
import { pronunciationAccent, pronunciationReading } from './word-pronunciation'

type ExportRevision = { id: string; wordId: string; revisionNumber: number }
type Position = {
  revision: ExportRevision
  item: Pick<
    TtsDeliveryItem,
    'slotKey' | 'slotInstanceKey' | 'sourceTextHash' | 'contentRef' | 'accent'
  >
  phonetic: string | null
}

type PackagePlan = {
  overview: AudioPackageOverview
  positions: Position[]
}

async function resolveScope(scope: AudioPackageScope, handle: DbHandle) {
  if (scope.kind === 'word_filter') {
    return listWordAudioPackageScope(
      {
        ...scope,
        ...businessDateRange(scope.createdFrom, scope.createdTo),
      },
      handle,
    )
  }
  return listWordAudioPackageScope({}, handle, scope)
}

function targetKey(target: string, slot: string, hash: string, reading: string) {
  return JSON.stringify([target, slot, hash, reading])
}

export async function planAudioPackage(
  scope: AudioPackageScope,
  handle: DbHandle,
): Promise<PackagePlan> {
  const [resolved, britishDefault] = await Promise.all([
    resolveScope(scope, handle),
    britishPronunciationExpected(handle),
  ])
  const counts = Object.fromEntries(
    audioPackageKinds.map(({ key }) => [key, 0]),
  ) as AudioPackageOverview['counts']
  const positions: Position[] = []
  const seen = new Set<string>()
  const revisions = resolved.revisions.sort((left, right) => left.id.localeCompare(right.id))
  for (let offset = 0; offset < revisions.length; offset += 2_000) {
    const batch = revisions.slice(offset, offset + 2_000)
    const ids = batch.map(({ id }) => id)
    const wordIds = [...new Set(batch.map(({ wordId }) => wordId))]
    const [overview, pronunciations, inProgress] = await Promise.all([
      loadTtsDeliveryOverview(ids, handle, undefined, false, true),
      handle
        .select({
          revisionId: revisionContentModules.wordRevisionId,
          payload: revisionContentModules.payload,
        })
        .from(revisionContentModules)
        .where(
          and(
            inArray(revisionContentModules.wordRevisionId, ids),
            eq(revisionContentModules.moduleType, 'pronunciation'),
            eq(revisionContentModules.schemaVersion, 'pronunciation.v1'),
          ),
        )
        .orderBy(asc(revisionContentModules.position)),
      handle
        .select({
          revisionId: ttsJobItems.wordRevisionId,
          wordId: ttsJobItems.wordId,
          slot: ttsJobItems.slotInstanceKey,
          sourceTextHash: ttsJobItems.sourceTextHash,
          reading: ttsJobItems.readingKey,
        })
        .from(ttsJobItems)
        .where(
          and(
            inArray(ttsJobItems.status, ['pending', 'running']),
            or(inArray(ttsJobItems.wordRevisionId, ids), inArray(ttsJobItems.wordId, wordIds)),
          ),
        ),
    ])
    const readingByRevision = new Map<string, unknown>()
    for (const row of pronunciations)
      if (!readingByRevision.has(row.revisionId)) readingByRevision.set(row.revisionId, row.payload)
    const active = new Set(
      inProgress.map((row) =>
        targetKey(row.wordId ?? row.revisionId ?? '', row.slot, row.sourceTextHash, row.reading),
      ),
    )
    for (const revision of batch) {
      for (const item of overview.get(revision.id)?.items ?? []) {
        if (item.reason !== 'audio_missing' && item.reason !== 'audio_stale') continue
        const accent = pronunciationAccent(item.slotKey)
        const reading = accent
          ? pronunciationReading(readingByRevision.get(revision.id), accent)
          : null
        const identity = targetKey(
          reading ? revision.wordId : revision.id,
          item.slotInstanceKey,
          item.sourceTextHash,
          reading?.readingKey ?? '',
        )
        if (seen.has(identity) || active.has(identity)) continue
        seen.add(identity)
        counts[item.slotKey]++
        const { slotKey, slotInstanceKey, sourceTextHash, contentRef, accent: itemAccent } = item
        positions.push({
          revision,
          item: { slotKey, slotInstanceKey, sourceTextHash, contentRef, accent: itemAccent },
          phonetic: reading?.phonetic ?? null,
        })
      }
    }
  }
  return {
    overview: {
      words: resolved.words,
      archivedOnly: scope.kind === 'word_filter' && scope.archived === 'archived',
      britishDefault,
      counts,
    },
    positions,
  }
}

export type PackageExportRow = {
  id: string
  wordRevisionId: string
  wordId: string
  position: number
  word: string
  revisionNumber: number
  contentType: TtsExportManifestRow['contentType']
  slotInstanceKey: string
  contentRef: string | null
  accent: TtsExportManifestRow['accent']
  sourceText: string
  sourceTextHash: string
  capabilitySource: 'approved_scheme' | 'active_agent_fallback'
  phonetic: string | null
  audioFile: string
}

export async function materializePackageRows(
  positions: Position[],
  kinds: readonly TtsContentSlotKey[],
  handle: DbHandle,
): Promise<PackageExportRow[]> {
  const byRevision = new Map<string, Position[]>()
  for (const position of positions) {
    if (!kinds.includes(position.item.slotKey)) continue
    const id = position.revision.id
    const relevant = byRevision.get(id) ?? []
    relevant.push(position)
    byRevision.set(id, relevant)
  }
  const ids = [...byRevision.keys()]
  const slots: Array<
    Omit<PackageExportRow, 'position' | 'audioFile'> & { revisionId: string; wordLevel: boolean }
  > = []
  for (let offset = 0; offset < ids.length; offset += 100) {
    const packages = await loadRevisionContentPackages(ids.slice(offset, offset + 100), handle)
    for (const [id, content] of packages) {
      if (!content)
        throw new ContentServiceError('部分内容无法读取，请检查内容版本后重试。', 'INVALID_STATE')
      const sources = extractTtsSourceInputs({
        capability: expectedTtsCapability({ british: true, questionContext: true }),
        packageValue: content.packageValue,
        lemma: content.revision.lemma,
      })
      for (const { item, revision, phonetic } of byRevision.get(id) ?? []) {
        const source = sources.find(
          (source) =>
            source.slotInstanceKey === item.slotInstanceKey &&
            source.contentRef === item.contentRef &&
            source.sourceTextHash === item.sourceTextHash,
        )
        if (!source) throw new ContentServiceError('待配音文本已更新，请重新导出。', 'CONFLICT')
        slots.push({
          id: randomUUID(),
          revisionId: id,
          wordRevisionId: id,
          wordId: revision.wordId,
          wordLevel: Boolean(pronunciationAccent(item.slotKey)),
          word: content.revision.lemma,
          revisionNumber: revision.revisionNumber,
          contentType: item.slotKey,
          slotInstanceKey: item.slotInstanceKey,
          contentRef: item.contentRef,
          accent: item.accent,
          sourceText: source.sourceText,
          sourceTextHash: item.sourceTextHash,
          capabilitySource: 'active_agent_fallback',
          phonetic,
        })
      }
    }
  }
  return assignTtsExportAudioFiles(slots).map(
    ({ revisionId: _, wordLevel: __, ...row }, index) => ({ ...row, position: index + 1 }),
  )
}
