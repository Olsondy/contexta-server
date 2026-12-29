import { and, eq, isNotNull, isNull, ne, type SQL, type SQLWrapper, sql } from 'drizzle-orm'
import { db } from '@/db/client'
import { ttsJobs } from '@/db/schema'
import type { DbHandle } from '@/modules/audit/service'
import { loadTtsDeliveryReadiness } from './delivery-readiness'
import { TTS_ACCENT_VOICE_UNAVAILABLE } from './governance-service'

/**
 * Whether the slot has usable audio for this text. Given a job item, only audio that item could
 * have produced counts: a failed replacement is not settled by the audio it was meant to replace.
 * Pronunciation items from before ADR 0117 name a revision, while newer audio is bound to the word,
 * so they also look there. Binding versions differ between the two, so time tells what is newer.
 */
export function activeAudioForSlot(
  revisionId: SQLWrapper,
  slot: SQLWrapper,
  textHash: SQLWrapper,
  item?: {
    bindingMode: SQLWrapper
    expectedBindingVersion: SQLWrapper
    wordId: SQLWrapper
    readingKey: SQLWrapper
    createdAt: SQLWrapper
  },
): SQL<boolean> {
  const replaced = item
    ? sql`and (${item.bindingMode} <> 'replace' or binding.binding_version > ${item.expectedBindingVersion})`
    : sql``
  const revision = sql<boolean>`exists (
    select 1 from revision_audio_bindings binding
    join audio_assets asset on asset.id = binding.audio_asset_id
    where binding.word_revision_id = ${revisionId}
      and binding.slot_instance_key = ${slot}
      and binding.source_text_hash = ${textHash}
      and binding.status = 'active' and asset.object_deleted_at is null
      ${replaced}
  )`
  if (!item) return revision
  const wordAudio = (wordId: SQLWrapper, newer: SQL) => sql`exists (
    select 1 from word_pronunciation_bindings binding
    join audio_assets asset on asset.id = binding.audio_asset_id
    left join revision_audio_bindings origin on origin.id = binding.backfilled_from_revision_binding_id
    where binding.word_id = ${wordId}
      and binding.reading_key = ${item.readingKey}
      and binding.accent = case when ${slot} = 'word.pronunciation.us' then 'american' else 'british' end
      and binding.source_text_hash = ${textHash}
      and binding.status = 'active' and asset.object_deleted_at is null
      ${newer}
  )`
  return sql<boolean>`case when ${item.wordId} is not null then ${wordAudio(item.wordId, replaced)}
    else ${revision} or (${slot} in ('word.pronunciation.us', 'word.pronunciation.uk')
      and ${wordAudio(
        sql`(select word_id from word_revisions where id = ${revisionId})`,
        sql`and (${item.bindingMode} <> 'replace'
          or coalesce(origin.created_at, binding.created_at) > ${item.createdAt})`,
      )}) end`
}

/**
 * The slot was voiced for other text after this item was queued: the content changed and its audio
 * was generated again, possibly by another task, so the item is outdated rather than unresolved.
 * Audio for other text that predates the item cannot settle it.
 */
export function slotRevoicedAfter(item: {
  revisionId: SQLWrapper
  slot: SQLWrapper
  textHash: SQLWrapper
  createdAt: SQLWrapper
  wordId?: SQLWrapper
  readingKey?: SQLWrapper
}): SQL<boolean> {
  const revision = sql<boolean>`exists (
    select 1 from revision_audio_bindings binding
    join audio_assets asset on asset.id = binding.audio_asset_id
    where binding.word_revision_id = ${item.revisionId}
      and binding.slot_instance_key = ${item.slot}
      and binding.source_text_hash <> ${item.textHash}
      and binding.created_at > ${item.createdAt}
      and binding.status = 'active' and asset.object_deleted_at is null
  )`
  if (!item.wordId || !item.readingKey) return revision
  return sql<boolean>`case when ${item.wordId} is null then ${revision} else exists (
    select 1 from word_pronunciation_bindings binding
    join audio_assets asset on asset.id = binding.audio_asset_id
    where binding.word_id = ${item.wordId}
      and binding.reading_key = ${item.readingKey}
      and binding.accent = case when ${item.slot} = 'word.pronunciation.us' then 'american' else 'british' end
      and binding.source_text_hash <> ${item.textHash}
      and binding.created_at > ${item.createdAt}
      and binding.status = 'active' and asset.object_deleted_at is null
  ) end`
}

/** An unrelated successful job, stale text or deleted asset cannot settle a failure. */
export function resolvedFailedItems(jobId: SQLWrapper): SQL<boolean> {
  return sql<boolean>`(
    exists (select 1 from tts_jobs record where record.id = ${jobId} and record.status = 'failed')
    and exists (select 1 from tts_job_items failed
      where failed.tts_job_id = ${jobId} and failed.status = 'failed')
    and not exists (
      select 1 from tts_job_items failed
      where failed.tts_job_id = ${jobId} and failed.status = 'failed'
        and not ${activeAudioForSlot(
          sql`failed.word_revision_id`,
          sql`failed.slot_instance_key`,
          sql`failed.source_text_hash`,
          {
            bindingMode: sql`failed.binding_mode`,
            expectedBindingVersion: sql`failed.expected_binding_version`,
            wordId: sql`failed.word_id`,
            readingKey: sql`failed.reading_key`,
            createdAt: sql`failed.created_at`,
          },
        )}
    )
  )`
}

/** Prerequisite records have no items: check the recovered revision's full requirements. */
export async function resolvedPrerequisiteFailures(
  filter: SQL | undefined,
  handle: DbHandle = db,
): Promise<string[]> {
  const records = await handle
    .select({ id: ttsJobs.id, revisionId: ttsJobs.targetRevisionId })
    .from(ttsJobs)
    .where(
      and(
        filter,
        eq(ttsJobs.status, 'failed'),
        isNull(ttsJobs.executionSnapshot),
        ne(ttsJobs.failureCode, TTS_ACCENT_VOICE_UNAVAILABLE),
        isNotNull(ttsJobs.targetRevisionId),
      ),
    )
  if (!records.length) return []
  const readiness = await loadTtsDeliveryReadiness(
    records.flatMap((record) => (record.revisionId ? [record.revisionId] : [])),
    handle,
    undefined,
    { verifyObjects: false },
  )
  return records.flatMap((record) => {
    const state = record.revisionId ? readiness.get(record.revisionId) : null
    return state?.ready && state.items.length > 0 ? [record.id] : []
  })
}
