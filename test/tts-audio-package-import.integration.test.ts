import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, open, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { unzipSync, zipSync } from 'fflate'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { sql } from '@/db/client'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import {
  buildTtsExportZip,
  type TtsExportManifestRow,
} from '@/modules/content/tts/export-contracts'
import { processNextTtsImportJob } from '@/modules/content/tts/import-processor'
import {
  completeTtsImportUpload,
  listRecentTtsImportJobs,
  prepareTtsImportUpload,
  signTtsImportPart,
} from '@/modules/content/tts/import-service'
import { fingerprintTransferFile } from '@/modules/content-transfer/browser-upload'
import { FakeObjectStorageProvider, LocalObjectStorageProvider } from '@/modules/object-storage'
import { transferPartBytes } from '@/modules/object-storage/transfer-limits'
import { runStorageCleanup } from '../scripts/storage/maintenance'

const launch = promisify(execFile)
const signingSecret = process.env.BETTER_AUTH_SECRET ?? ''
const nearLimit = process.env.TEST_TTS_AUDIO_PACKAGE_NEAR_LIMIT === '1'
const actor = { role: 'admin' as const, adminUserId: '' }
let directory: string

beforeAll(async () => {
  const [admin] = await sql<{ id: string }[]>`select id from admin_users limit 1`
  if (!admin) throw new Error('Missing test administrator')
  actor.adminUserId = admin.id
  directory = await mkdtemp(join(tmpdir(), 'contexta-audio-package-'))
})

afterAll(async () => {
  await rm(directory, { recursive: true, force: true })
})

async function makeRows(prefix: string, count: number): Promise<TtsExportManifestRow[]> {
  const entries = Array.from({ length: count }, (_, index) => ({
    id: randomUUID(),
    lemma: `${prefix}-${index}`,
    normalized_lemma: `${prefix}-${index}`,
    created_by_admin_user_id: actor.adminUserId,
  }))
  for (let offset = 0; offset < count; offset += 200) {
    await sql`insert into words ${sql(entries.slice(offset, offset + 200))}`
  }
  return entries.map(({ id, lemma }) => ({
    itemId: randomUUID(),
    wordId: id,
    word: lemma,
    phonetic: null,
    contentType: 'word.pronunciation.us',
    slotInstanceKey: 'word.pronunciation.us',
    language: 'en',
    accent: 'american',
    contentRef: null,
    sourceTextHash: stableGenerationHash(lemma),
    text: lemma,
    audioFile: `audio/${lemma}/pron/us.mp3`,
  }))
}

const newProvider = (rootDirectory: string) =>
  new LocalObjectStorageProvider({
    rootDirectory,
    origin: 'http://127.0.0.1:3100',
    signingSecret,
    getUrlTtlSeconds: 300,
    putUrlTtlSeconds: 300,
  })

async function putLocalParts(
  path: string,
  size: number,
  jobId: string,
  storage: LocalObjectStorageProvider,
  from: number,
  to: number,
) {
  const file = await open(path)
  const [upload] = await sql<{ upload_id: string; object_key: string }[]>`
    select upload_id, object_key from tts_import_jobs where id = ${jobId}
  `
  try {
    if (!upload) throw new Error('Missing local upload')
    const { upload_id: uploadId, object_key: objectKey } = upload
    for (let part = from; part <= to; part++) {
      const length = Math.min(transferPartBytes, size - (part - 1) * transferPartBytes)
      const access = await signTtsImportPart(jobId, part, actor, storage)
      expect(new URL(access.url).searchParams.get('size')).toBe(String(length))
      const bytes = Buffer.alloc(length)
      const { bytesRead } = await file.read(bytes, 0, length, (part - 1) * transferPartBytes)
      expect(bytesRead).toBe(length)
      await storage.multipartTransfer.putPart?.(
        { objectKey, uploadId },
        part,
        length,
        new Blob([bytes]).stream(),
      )
    }
  } finally {
    await file.close()
  }
}

function worker(root: string, stopAfter = 0) {
  return launch(
    process.execPath,
    [
      '--conditions=react-server',
      '--import',
      'tsx',
      'test/fixtures/audio-import-worker.ts',
      String(stopAfter),
    ],
    { env: { ...process.env, OBJECT_STORAGE_LOCAL_ROOT: root } },
  )
}

async function measureBuiltWorker(root: string, jobId: string) {
  if (
    process.env.CONTEXTA_DATABASE_NAME !== 'contexta_test' ||
    new URL(process.env.DATABASE_URL ?? '').pathname !== '/contexta_test'
  )
    throw new Error('The Worker measurement requires contexta_test')
  const report = join(directory, 'worker-memory.mjs')
  await writeFile(
    report,
    `
    const beforeBytes = process.memoryUsage().rss
    let peakSample = process.memoryUsage()
    const sampler = setInterval(() => {
      const sample = process.memoryUsage()
      if (sample.rss > peakSample.rss) peakSample = sample
    }, 200)
    sampler.unref()
    process.on('exit', () => console.log('worker-memory ' + JSON.stringify({
      beforeBytes,
      peakBytes: process.resourceUsage().maxRSS * 1024,
      peakSample,
    })))
  `,
  )
  const child = spawn(process.execPath, ['--import', report, 'dist/worker/index.js'], {
    env: {
      ...process.env,
      APP_ENV: 'test',
      OBJECT_STORAGE_BACKEND: 'local',
      OBJECT_STORAGE_LOCAL_ROOT: root,
      WECHAT_VIRTUAL_PAYMENT_ENABLED: 'false',
      WORKER_CONCURRENCY: '1',
      WORKER_ID: 'audio-package-memory-test',
    },
  })
  let logs = ''
  child.stdout.setEncoding('utf8').on('data', (line) => {
    logs += line
  })
  child.stderr.setEncoding('utf8').on('data', (line) => {
    logs += line
  })
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  try {
    const until = Date.now() + 180_000
    while (Date.now() < until && child.exitCode === null && child.signalCode === null) {
      const [job] = await sql`select status from tts_import_jobs where id = ${jobId}`
      if (job?.status === 'succeeded' || job?.status === 'failed') break
      await delay(500)
    }
  } finally {
    child.kill('SIGTERM')
    await exited
  }
  if ((await exited) !== 0) throw new Error(`Built Worker failed: ${logs}`)
  const memory = logs.split('\n').find((line) => line.startsWith('worker-memory '))
  if (!memory) throw new Error('Built Worker did not emit a memory measurement')
  return JSON.parse(memory.slice('worker-memory '.length)) as {
    beforeBytes: number
    peakBytes: number
  }
}

describe('large audio import', () => {
  it(
    'continues local upload and a stopped Worker, binds each file at most once, and measures peak RSS',
    async () => {
      const count = nearLimit ? 200 : 521
      const frames = nearLimit ? 23_860 : 335
      const rows = await makeRows('large-audio', count + 1)
      const archive = join(directory, 'large.zip')
      await writeFile(archive, buildTtsExportZip(rows, signingSecret))
      await launch('python3', [
        '-c',
        `
import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'a', allowZip64=False) as package:
    manifest = json.loads(package.read('manifest.json'))
    frame = bytes([255, 251, 144, 0]) + bytes(413)
    for entry in manifest['entries'][:-1]:
        package.writestr(entry['items'][0]['audioFile'], frame * int(sys.argv[2]), zipfile.ZIP_STORED)
`,
        archive,
        String(frames),
      ])
      const { size } = await stat(archive)
      expect(size).toBeGreaterThan(64 * 1024 * 1024)
      if (nearLimit) expect(size).toBeGreaterThan(1_980_000_000)

      const root = join(directory, 'local')
      const storage = newProvider(root)
      const file = await (await import('node:fs')).openAsBlob(archive)
      const fileInput = {
        fileName: 'large.zip',
        byteSize: size,
        fingerprint: await fingerprintTransferFile(file),
      }
      const { importJobId } = await prepareTtsImportUpload(fileInput, actor, storage)
      await putLocalParts(archive, size, importJobId, storage, 1, 1)
      await expect(prepareTtsImportUpload(fileInput, actor, storage)).resolves.toEqual({
        importJobId,
        uploaded: [1],
      })
      await expect(completeTtsImportUpload(importJobId, actor, storage)).rejects.toThrow(
        '尚未传完整',
      )
      await putLocalParts(
        archive,
        size,
        importJobId,
        storage,
        2,
        Math.ceil(size / transferPartBytes),
      )
      await Promise.all([
        completeTtsImportUpload(importJobId, actor, storage),
        completeTtsImportUpload(importJobId, actor, storage),
      ])
      const [ready] =
        await sql`select sha256, received_bytes from tts_import_jobs where id = ${importJobId}`
      expect(ready).toEqual({ sha256: null, received_bytes: size })

      const halfway = Math.floor(count / 2)
      await expect(worker(root, halfway)).rejects.toMatchObject({ signal: 'SIGKILL' })
      const [partial] = await listRecentTtsImportJobs(actor)
      expect(partial).toMatchObject({
        jobId: importJobId,
        status: 'running',
        itemCount: count,
        succeededCount: halfway,
      })
      await sql`update tts_import_jobs set locked_at = now() - interval '6 minutes' where id = ${importJobId}`
      const memory = nearLimit ? await measureBuiltWorker(root, importJobId) : null
      if (!memory) {
        const { stdout } = await worker(root)
        expect(JSON.parse(stdout)).toMatchObject({
          status: 'succeeded',
          ttsImportJobId: importJobId,
        })
      }
      const [finished] =
        await sql`select status, sha256, item_count, succeeded_count, attempts from tts_import_jobs where id = ${importJobId}`
      expect(finished).toEqual({
        status: 'succeeded',
        sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
        item_count: count,
        succeeded_count: count,
        attempts: 2,
      })
      const [bindings] = await sql`
      select count(*)::int as total, count(distinct b.word_id)::int as words
      from word_pronunciation_bindings b join tts_import_items i on b.bound_by_tts_import_item_id = i.id
      where i.tts_import_job_id = ${importJobId}
    `
      expect(bindings).toEqual({ total: count, words: count })
      if (memory) {
        console.info(
          JSON.stringify({
            archiveBytes: size,
            files: count,
            ...memory,
          }),
        )
        expect(memory.peakBytes).toBeLessThan(320 * 1024 * 1024)
      }
    },
    nearLimit ? 360_000 : 90_000,
  )

  it('retains item reasons and excludes wordbook transfer records, with fake storage', async () => {
    const storage = new FakeObjectStorageProvider()
    const rows = await makeRows('changed-audio', 2)
    const [changed, present] = rows
    if (!changed || !present || !('wordId' in changed))
      throw new Error('Missing test pronunciation targets')
    const frame = Buffer.alloc(417)
    frame.set([255, 251, 144, 0])
    const mp3 = Buffer.concat([frame, frame])
    const bytes = zipSync({
      ...unzipSync(buildTtsExportZip(rows, signingSecret)),
      [changed.audioFile]: mp3,
      [present.audioFile]: mp3,
    })
    const blob = new Blob([Uint8Array.from(bytes)])
    await expect(
      prepareTtsImportUpload(
        {
          fileName: 'oversized.zip',
          byteSize: 2_000_000_001,
          fingerprint: 'a'.repeat(64),
        },
        actor,
        storage,
      ),
    ).rejects.toThrow('2,000,000,000')
    const { importJobId } = await prepareTtsImportUpload(
      {
        fileName: 'partial.zip',
        byteSize: blob.size,
        fingerprint: await fingerprintTransferFile(blob),
      },
      actor,
      storage,
    )
    const [job] = await sql<
      { upload_id: string; object_key: string }[]
    >`select upload_id, object_key from tts_import_jobs where id = ${importJobId}`
    if (!job) throw new Error('Missing fake upload')
    await storage.multipartTransfer.putPart?.(
      { objectKey: job.object_key, uploadId: job.upload_id },
      1,
      blob.size,
      blob.stream(),
    )
    await completeTtsImportUpload(importJobId, actor, storage)
    await sql`update words set lemma = 'different' where id = ${changed.wordId}`
    const migrationId = randomUUID()
    await sql`
      insert into tts_import_jobs (id, status, storage_backend, object_key, sha256, byte_size,
        requested_by_admin_user_id, available_at, upload_completed_at)
      values (${migrationId}, 'succeeded', 'fake', ${`content-migrations/${migrationId}.zip`},
        ${'f'.repeat(64)}, 10, ${actor.adminUserId}, now(), now())
    `
    expect(await listRecentTtsImportJobs(actor)).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ jobId: migrationId })]),
    )
    await expect(
      processNextTtsImportJob({ workerId: 'fake-audio-import', storage }),
    ).resolves.toEqual({
      status: 'succeeded',
      ttsImportJobId: importJobId,
    })
    expect(
      await sql`select result_code from tts_import_items where tts_import_job_id = ${importJobId} order by result_code`,
    ).toEqual([{ result_code: 'IMPORTED' }, { result_code: 'SOURCE_TEXT_CHANGED' }])
    const abandoned = await prepareTtsImportUpload(
      {
        fileName: 'abandoned.zip',
        byteSize: 1,
        fingerprint: 'a'.repeat(64),
      },
      actor,
      storage,
    )
    const [upload] = await sql<{ upload_id: string; object_key: string }[]>`
      update tts_import_jobs set created_at = now() - interval '9 days' where id = ${abandoned.importJobId}
      returning upload_id, object_key
    `
    if (!upload) throw new Error('Missing abandoned upload')
    await runStorageCleanup({ storage, now: new Date(), transferRetentionDays: 7 })
    await expect(
      storage.multipartTransfer.list({ objectKey: upload.object_key, uploadId: upload.upload_id }),
    ).rejects.toMatchObject({ category: 'not_found' })
    expect(
      await sql`select status from tts_import_jobs where id = ${abandoned.importJobId}`,
    ).toEqual([{ status: 'cancelled' }])
  })
})
