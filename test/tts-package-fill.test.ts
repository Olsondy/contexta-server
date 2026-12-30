import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  buildTtsExportZip,
  type TtsExportManifestRow,
} from '@/modules/content/tts/export-contracts'
import { parseTtsImportPackage } from '@/modules/content/tts/import-contracts'
import { memoryZipSource } from './fixtures/audio-package'

const python = process.platform === 'win32' ? 'python' : 'python3'
const signingSecret = 'tts-package-fill-test-secret-at-least-32-characters'
const apiKey = 'package-fill-test-key'

const slot = {
  revisionId: '22222222-2222-4222-8222-222222222222',
  word: 'plan',
  revisionNumber: 3,
  language: 'en' as const,
  accent: 'american' as const,
  sourceTextHash: 'a'.repeat(64),
}
const rows: TtsExportManifestRow[] = [
  {
    ...slot,
    itemId: '11111111-1111-4111-8111-111111111111',
    contentType: 'word.pronunciation.us',
    slotInstanceKey: 'word.pronunciation.us',
    contentRef: null,
    text: 'plan',
    audioFile: 'audio/plan/v3/pron/us.mp3',
  },
  {
    ...slot,
    itemId: '33333333-3333-4333-8333-333333333333',
    contentType: 'question.context',
    slotInstanceKey: 'question.context:q-1',
    contentRef: 'q-1',
    text: 'We need a plan — “quoted”.\n\nSecond paragraph.',
    audioFile: 'audio/plan/v3/questions/question-1.mp3',
  },
]

// Stands in for the GPU provider: one American voice, audio that echoes the request.
const provider = createServer((request, response) => {
  if (request.headers.authorization !== `Bearer ${apiKey}`) {
    response.writeHead(401).end()
    return
  }
  if (request.url === '/v1/voices') {
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ voices: [{ id: 'us-voice', accent: 'american' }] }))
    return
  }
  const chunks: Buffer[] = []
  request.on('data', (chunk: Buffer) => chunks.push(chunk))
  request.on('end', () => {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    response.writeHead(200, { 'Content-Type': 'audio/mpeg' })
    response.end(
      `${body.format}:${body.voice}:${body.text}${body.phonetic ? `:${body.phonetic}` : ''}`,
    )
  })
})

let directory = ''

beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'contexta-tts-package-'))
  await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve))
})

afterAll(async () => {
  await new Promise((resolve) => provider.close(resolve))
  await rm(directory, { recursive: true, force: true })
})

describe('TTS package fill tool', () => {
  it.each(['v2', 'v3', 'v4'] as const)('fills a %s package for server import', async (version) => {
    const manifestRows =
      version === 'v2'
        ? rows
        : rows.map((item): TtsExportManifestRow => {
            if (item.contentType !== 'word.pronunciation.us' || !('revisionId' in item)) return item
            const { revisionId: _revisionId, revisionNumber: _revisionNumber, ...source } = item
            return {
              ...source,
              wordId: '44444444-4444-4444-8444-444444444444',
              ...(version === 'v4' ? { phonetic: '/plæn/' } : {}),
              audioFile:
                version === 'v4'
                  ? `audio/plan/pron/us-${'a'.repeat(64)}.mp3`
                  : 'audio/plan/pron/us.mp3',
            }
          })
    const exported = path.join(directory, `export-${version}.zip`)
    const filled = path.join(directory, `filled-${version}.zip`)
    await writeFile(exported, buildTtsExportZip(manifestRows, signingSecret))
    const { port } = provider.address() as AddressInfo

    await promisify(execFile)(
      python,
      [
        '-m',
        'tts_provider.package',
        exported,
        '--output',
        filled,
        '--url',
        `http://127.0.0.1:${port}`,
      ],
      {
        env: {
          ...process.env,
          PYTHONPATH: path.resolve('services/tts-provider/src'),
          TTS_API_KEY: apiKey,
        },
      },
    )

    const parsed = await parseTtsImportPackage(
      memoryZipSource(await readFile(filled)),
      signingSecret,
    )
    expect(parsed.audioRows).toEqual(manifestRows)
    expect(
      await Promise.all(
        parsed.audioRows.map(async ({ audioFile }) => [
          audioFile,
          (await parsed.readAudio(audioFile)).toString('utf8'),
        ]),
      ),
    ).toEqual(
      manifestRows.map((row) => [
        row.audioFile,
        `mp3:us-voice:${row.text}${'phonetic' in row && row.phonetic ? `:${row.phonetic}` : ''}`,
      ]),
    )
  })
})
