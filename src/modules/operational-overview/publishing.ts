import type { Sql } from 'postgres'
import { stableQuestionPublicId } from '@/modules/content/generation/stable-content-ids'
import { classifyPublishChange } from '@/modules/content/release/publish-plan'
import { type AssetFacts, audioAssetProblem } from '@/modules/content/tts/delivery-readiness'
import { pronunciationAccent, pronunciationReading } from '@/modules/content/tts/word-pronunciation'
import type { PublishingSummary } from './contracts'

type AudioBinding = {
  slot: string
  ref: string | null
  asset: string | null
  readingKey: string | null
  metadata: AssetFacts
}
type Member = {
  purpose: PublishingSummary['items'][number]['purpose']
  coverPresetKey: PublishingSummary['items'][number]['coverPresetKey']
  bookId: string
  name: string
  version: number | null
  active: boolean
  wordArchived: boolean
  before: string | null
  latest: string | null
  eligible: boolean
  beforeAudio: Array<[string, string | null]>
  afterAudio: AudioBinding[]
  pronunciation: unknown
  beforePriority: string
  afterPriority: string
}

/** Approved content is immutable and already review-validated. This reads changes, not publish permission. */
export async function readPublishingSummary(
  sql: Sql,
  environment: string,
  storageBackend?: string,
): Promise<PublishingSummary> {
  const rows = await sql<Member[]>`
    with recursive latest as (
      select distinct on (word_id,purpose_id,theme_id) id,word_id,purpose_id,theme_id,status,content_hash,
        source_revision_id,generation_run_id,creation_method,approved_generation_scheme_id
      from word_revisions order by word_id,purpose_id,theme_id,revision_number desc
    ), origins as (
      select id as root,id,source_revision_id,generation_run_id, array[id] as visited from latest
      union all
      select o.root,r.id,r.source_revision_id,r.generation_run_id,o.visited || r.id
      from origins o join word_revisions r on r.id=o.source_revision_id
      where o.generation_run_id is null and not r.id = any(o.visited)
    ), books as (
      select b.id,b.name,b.purpose_id,b.theme_id,b.cover_preset_key,p.name as purpose,r.id as release_id,r.version from wordbooks b
      join learning_purposes p on p.id=b.purpose_id
      left join wordbook_releases r on r.wordbook_id=b.id and r.environment=${environment} and r.status='active'
        and not exists(select 1 from release_revocations v where v.release_id=r.id)
      where b.archived_at is null
    ), members as (
      select b.id as book_id,m.word_id from books b join wordbook_words m on m.wordbook_id=b.id
      union select b.id,i.word_id from books b join wordbook_release_items i on i.release_id=b.release_id
    )
    select b.id as "bookId",b.name,b.version,b.purpose,b.cover_preset_key as "coverPresetKey",(m.id is not null and m.archived_at is null) as active,
      (w.archived_at is not null) as "wordArchived",
      i.word_revision_id as before,l.id as latest,
      (l.status='approved' and w.archived_at is null and l.content_hash is not null
        and (l.creation_method <> 'agent' or l.approved_generation_scheme_id is not null)
        and (${environment} <> 'production' or not exists (
          select 1 from origins o join generation_provider_calls c on c.generation_run_id=o.generation_run_id
          where o.root=l.id and c.provider='mock'
        ))) as eligible,
      case when i.content_snapshot->>'schemaVersion' in ('release-content-snapshot.v2','release-content-snapshot.v3') then
        jsonb_build_array(
          jsonb_build_array('word.pronunciation.uk',i.content_snapshot #>> '{card,pronunciation,britishAudioAssetId}'),
          jsonb_build_array('word.pronunciation.us',i.content_snapshot #>> '{card,pronunciation,americanAudioAssetId}'),
          jsonb_build_array('card.reading',i.content_snapshot #>> '{card,reading,audioAssetId}')) ||
          coalesce((select jsonb_agg(jsonb_build_array('question.context:' || (q->>'questionId'),q #>> '{context,audioAssetId}'))
            from jsonb_array_elements(i.content_snapshot->'questions') q), '[]'::jsonb)
      else '[]'::jsonb end as "beforeAudio",
      coalesce(i.content_snapshot->>'learningPriority','') as "beforePriority",
      coalesce((select lp.level from word_learning_priorities lp where lp.word_id=x.word_id
        and lp.purpose_id=b.purpose_id and lp.theme_id=b.theme_id),'') as "afterPriority",
      (select module.payload from revision_content_modules module
        where module.word_revision_id=l.id and module.module_type='pronunciation'
          and module.schema_version='pronunciation.v1' order by module.position limit 1) as pronunciation,
      coalesce((select jsonb_agg(jsonb_build_object('slot',a.slot_key,'ref',a.content_ref,'asset',a.audio_asset_id,'readingKey',a.reading_key,
          'metadata',jsonb_build_object('id',asset.id,'storageBackend',asset.storage_backend,'bucketRole',asset.bucket_role,
            'objectKey',asset.object_key,'sha256',asset.sha256,'mimeType',asset.mime_type,'byteSize',asset.byte_size,'durationMs',asset.duration_ms)))
        from (
          select rb.slot_key, rb.content_ref, rb.audio_asset_id, null::text as reading_key from revision_audio_bindings rb
          where rb.word_revision_id=l.id and rb.status='active' and rb.slot_key in ('card.reading','question.context')
          union all
          select case p.accent when 'american' then 'word.pronunciation.us' else 'word.pronunciation.uk' end,
            null, p.audio_asset_id, p.reading_key from word_pronunciation_bindings p
          where p.word_id=w.id and p.status='active'
            and p.source_text_hash=encode(sha256(convert_to(to_json(w.lemma)::text,'UTF8')),'hex')
        ) a left join audio_assets asset on asset.id=a.audio_asset_id and asset.object_deleted_at is null), '[]'::jsonb) as "afterAudio"
    from members x join books b on b.id=x.book_id join words w on w.id=x.word_id
    left join wordbook_words m on m.wordbook_id=b.id and m.word_id=x.word_id
    left join wordbook_release_items i on i.release_id=b.release_id and i.word_id=x.word_id
    left join latest l on l.word_id=x.word_id and l.purpose_id=b.purpose_id and l.theme_id=b.theme_id
    order by b.id,x.word_id`
  const books = new Map<string, PublishingSummary['items'][number]>()
  const normalize = (slots: Array<[string, string | null]>) =>
    JSON.stringify(
      slots.filter(([, asset]) => asset !== null).sort(([a], [b]) => a.localeCompare(b)),
    )
  for (const row of rows) {
    const currentAudio = row.afterAudio.filter((binding) => {
      const accent = pronunciationAccent(binding.slot)
      return (
        !accent || pronunciationReading(row.pronunciation, accent).readingKey === binding.readingKey
      )
    })
    const after: Array<[string, string | null]> = currentAudio.map((a) => [
      a.slot === 'question.context' && a.ref && row.latest
        ? `question.context:${stableQuestionPublicId(row.latest, a.ref)}`
        : a.slot,
      a.asset,
    ])
    const change = classifyPublishChange({
      active: row.active,
      wordArchived: row.wordArchived,
      eligible:
        row.eligible &&
        !currentAudio.some(
          (a) =>
            audioAssetProblem(a.metadata, storageBackend ?? a.metadata.storageBackend ?? '') ||
            (environment !== 'local' &&
              environment !== 'test' &&
              a.metadata.storageBackend !== 's3'),
        ),
      beforeRevisionId: row.before,
      latestRevisionId: row.latest,
      audioChanged: normalize(row.beforeAudio) !== normalize(after),
      priorityChanged: row.beforePriority !== row.afterPriority,
    })
    if (!['add', 'update', 'remove'].includes(change)) continue
    const book = books.get(row.bookId) ?? {
      id: row.bookId,
      name: row.name,
      version: row.version,
      purpose: row.purpose,
      coverPresetKey: row.coverPresetKey,
      add: 0,
      update: 0,
      remove: 0,
    }
    if (change === 'add' || change === 'update' || change === 'remove') book[change] += 1
    books.set(row.bookId, book)
  }
  const items = [...books.values()].sort(
    (a, b) =>
      b.remove - a.remove ||
      b.add + b.update - a.add - a.update ||
      a.name.localeCompare(b.name, 'zh-CN'),
  )
  return { total: items.length, items: items.slice(0, 6) }
}
