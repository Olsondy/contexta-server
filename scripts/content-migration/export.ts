import 'dotenv/config'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { getResourceStorageProvider } from '@/modules/object-storage/runtime'
import { writeContentMigrationArchive } from './archive'
import { openMigrationDatabase } from './database'
import {
  DEFAULT_EXPORT_STATUSES,
  exportContentMigrationPackage,
  REVISION_STATUSES,
  type RevisionStatus,
} from './export-package'
import { AUDIO_SLOT_KEYS, type AudioSlotKey } from './request'

const usage = `Usage: pnpm content:export --out <archive.ctxa> [--wordbook <code>]... [--word <lemma>]...
  [--status <draft|in_review|approved>]... [--include-drafts] [--skip-audio] [--skip-missing-audio]
  [--audio-format <original|mp3>] [--slot <${AUDIO_SLOT_KEYS.join('|')}>]...


Exports words, the latest revision per content scope among the selected statuses (default
in_review and approved; --include-drafts adds draft), wordbook memberships and the referenced
audio objects. --audio-format defaults to original; mp3 converts WAV in the package only.
--slot limits exported audio to those slot keys; text content is unaffected.
--wordbook limits each member to its book purpose/theme lines; combined
--word filters those members. Without --wordbook, words retain all their content lines.
Reads the local database in one read-only snapshot. Deployed exports use content:import --source-env.`

const { values } = parseArgs({
  options: {
    out: { type: 'string' },
    wordbook: { type: 'string', multiple: true },
    word: { type: 'string', multiple: true },
    status: { type: 'string', multiple: true },
    'include-drafts': { type: 'boolean', default: false },
    'skip-audio': { type: 'boolean', default: false },
    'skip-missing-audio': { type: 'boolean', default: false },
    'audio-format': { type: 'string', default: 'original' },
    slot: { type: 'string', multiple: true },
    help: { type: 'boolean', default: false },
  },
})

if (values.help || !values.out) {
  console.error(usage)
  process.exit(values.help ? 0 : 2)
}
const invalidStatuses = (values.status ?? []).filter(
  (status) => !REVISION_STATUSES.includes(status as RevisionStatus),
)
if (values['audio-format'] !== 'original' && values['audio-format'] !== 'mp3') {
  console.error(`未知的音频格式：${values['audio-format']}\n\n${usage}`)
  process.exit(2)
}
const audioSlots = [...new Set(values.slot ?? [])]
const invalidSlots = audioSlots.filter((slot) => !AUDIO_SLOT_KEYS.includes(slot as AudioSlotKey))
if (invalidSlots.length > 0) {
  console.error(`未知的音频槽位：${invalidSlots.join(', ')}\n\n${usage}`)
  process.exit(2)
}
if (audioSlots.length > 0 && values['skip-audio']) {
  console.error(`--slot 不能与 --skip-audio 同时使用\n\n${usage}`)
  process.exit(2)
}
if (invalidStatuses.length > 0) {
  console.error(`未知的审核状态：${invalidStatuses.join(', ')}\n\n${usage}`)
  process.exit(2)
}
const statuses = [
  ...new Set<RevisionStatus>([
    ...((values.status as RevisionStatus[] | undefined)?.length
      ? (values.status as RevisionStatus[])
      : DEFAULT_EXPORT_STATUSES),
    ...(values['include-drafts'] ? (['draft'] as const) : []),
  ]),
]
const archive = resolve(values.out)
const outputDirectory = await mkdtemp(join(tmpdir(), 'contexta-content-export-'))
try {
  const databaseUrl = process.env.DATABASE_URL
  if (!databaseUrl) throw new Error('DATABASE_URL is required; run from a checkout with .env')
  const environmentName = process.env.APP_ENV ?? 'local'
  const connection = openMigrationDatabase(databaseUrl)
  try {
    const storage = await getResourceStorageProvider('content', connection.database)
    if (storage.adapterKey !== 'local') {
      throw new Error('content:export requires the content storage route to be local')
    }
    const summary = await exportContentMigrationPackage({
      database: connection.database,
      outputDirectory,
      sourceEnvironment: environmentName,
      storage,
      wordbookCodes: values.wordbook,
      lemmas: values.word,
      statuses,
      skipAudio: values['skip-audio'],
      skipMissingAudio: values['skip-missing-audio'],
      audioFormat: values['audio-format'],
      audioSlots: audioSlots as AudioSlotKey[],
    })
    const packed = await writeContentMigrationArchive(outputDirectory, archive)
    console.log(
      JSON.stringify(
        { sourceEnvironment: environmentName, ...packed, statuses, ...summary },
        null,
        2,
      ),
    )
  } finally {
    await connection.close()
    await (await import('@/db/client')).sql.end({ timeout: 5 })
  }
} finally {
  await rm(outputDirectory, { recursive: true, force: true })
}
