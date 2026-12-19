import 'dotenv/config'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import postgres from 'postgres'
import { z } from 'zod'

/**
 * Lists one wordbook's current audio for the Whisper spot check (ADR 0111): the latest
 * revision of every member, its bound audio and the text it was synthesized from. Reads
 * only; audio is copied out of the recorded storage backend into the output folder.
 */
const slotSchema = z.enum([
  'word.pronunciation.us',
  'word.pronunciation.uk',
  'card.reading',
  'question.context',
])

const { values } = parseArgs({
  options: {
    wordbook: { type: 'string' },
    slots: { type: 'string', default: 'word.pronunciation.us,card.reading' },
    out: { type: 'string' },
    help: { type: 'boolean', default: false },
  },
  strict: true,
})
if (values.help || !values.wordbook) {
  process.stdout.write(
    'Usage: pnpm audio-check:export --wordbook <code|id> [--slots word.pronunciation.us,card.reading] [--out <dir>]\n',
  )
  process.exit(values.help ? 0 : 1)
}
const slots = values.slots.split(',').map((slot) => slotSchema.parse(slot.trim()))
const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) throw new Error('DATABASE_URL is required; run from a checkout with .env')

type Row = {
  wordbookCode: string
  position: number
  lemma: string
  revisionId: string | null
  revisionNumber: number | null
  slotKey: string
  slotInstanceKey: string
  text: string | null
  storageBackend: string
  bucketRole: string
  objectKey: string
  sha256: string
  mimeType: string
}

const { getObjectStorageProvider } = await import('@/modules/object-storage')
const sql = postgres(databaseUrl, { max: 1, prepare: false })
try {
  const wordbook = values.wordbook
  const rows = await sql.begin(
    'read only',
    (tx) => tx<Row[]>`
    with book as (
      select * from wordbooks
      where code = ${wordbook} or id::text = ${wordbook}
    ),
    latest as (
      select distinct on (r.word_id) r.*
      from word_revisions r
      join book b on b.purpose_id = r.purpose_id and b.theme_id = r.theme_id
      order by r.word_id, r.revision_number desc
    )
    select
      b.code as "wordbookCode",
      ww.position,
      w.lemma,
      r.id as "revisionId",
      r.revision_number as "revisionNumber",
      ab.slot_key as "slotKey",
      ab.slot_instance_key as "slotInstanceKey",
      coalesce(ab.lemma, ji.source_text, (
        select ei.source_text from tts_bulk_export_items ei
        where ei.source_text_hash = ab.source_text_hash limit 1
      )) as text,
      a.storage_backend as "storageBackend",
      a.bucket_role as "bucketRole",
      a.object_key as "objectKey",
      a.sha256,
      a.mime_type as "mimeType"
    from book b
    join wordbook_words ww on ww.wordbook_id = b.id and ww.archived_at is null
    join words w on w.id = ww.word_id
    left join latest r on r.word_id = ww.word_id
    join lateral (
      select rb.slot_key, rb.slot_instance_key, rb.source_text_hash, rb.audio_asset_id,
        rb.bound_by_tts_job_item_id, null::text as lemma
      from revision_audio_bindings rb
      where rb.word_revision_id = r.id and rb.status = 'active'
        and rb.slot_key in ('card.reading', 'question.context')
      union all
      select slot.key, slot.key, pb.source_text_hash, pb.audio_asset_id, pb.bound_by_tts_job_item_id, w.lemma
      from word_pronunciation_bindings pb
      cross join lateral (select case pb.accent when 'american' then 'word.pronunciation.us'
        else 'word.pronunciation.uk' end as key) slot
      where pb.word_id = w.id and pb.status = 'active'
        and pb.source_text_hash = encode(sha256(convert_to(to_json(w.lemma)::text, 'UTF8')), 'hex')
    ) ab on ab.slot_key = any(${slots})
    join audio_assets a on a.id = ab.audio_asset_id and a.object_deleted_at is null
    left join tts_job_items ji on ji.id = ab.bound_by_tts_job_item_id
    order by ww.position, ab.slot_key, ab.slot_instance_key
  `,
  )
  if (rows.length === 0) throw new Error('No bound audio found for that wordbook and slots')
  const outDir = resolve(values.out ?? `.local/audio-check/${rows[0]?.wordbookCode}`)
  await mkdir(join(outDir, 'audio'), { recursive: true })
  const lines: string[] = []
  let missingText = 0
  for (const row of rows) {
    if (!row.text) {
      missingText += 1
      continue
    }
    const { bytes } = await getObjectStorageProvider(row.storageBackend).getObject({
      bucketRole: z.enum(['media', 'transfer']).parse(row.bucketRole),
      objectKey: row.objectKey,
      expectedSha256: row.sha256,
    })
    const file = join(
      outDir,
      'audio',
      `${row.sha256}.${row.mimeType === 'audio/mpeg' ? 'mp3' : 'wav'}`,
    )
    await writeFile(file, bytes)
    lines.push(
      JSON.stringify({
        key: `${row.position}:${row.lemma}:${row.slotInstanceKey}`,
        slot: row.slotKey,
        text: row.text,
        file: relative(outDir, file),
        revisionId: row.revisionId,
        revisionNumber: row.revisionNumber,
      }),
    )
  }
  await writeFile(join(outDir, 'items.jsonl'), `${lines.join('\n')}\n`)
  process.stdout.write(
    `${lines.length} items written to ${join(outDir, 'items.jsonl')}${missingText ? `; ${missingText} skipped without source text` : ''}\n`,
  )
} finally {
  await sql.end()
}
