import { unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { inspectMp3Media } from '@/modules/content/tts/audio-validation'
import { buildTtsExportZip } from '@/modules/content/tts/export-contracts'
import { parseTtsImportPackage } from '@/modules/content/tts/import-contracts'
import { memoryZipSource } from './fixtures/audio-package'

const row = {
  itemId: '11111111-1111-4111-8111-111111111111',
  revisionId: '22222222-2222-4222-8222-222222222222',
  word: 'ubiquitous',
  revisionNumber: 2,
  contentType: 'word.pronunciation.us' as const,
  slotInstanceKey: 'word.pronunciation.us',
  language: 'en' as const,
  accent: 'american' as const,
  contentRef: null,
  sourceTextHash: 'a'.repeat(64),
  text: 'ubiquitous',
  audioFile: 'audio/ubiquitous/v2/pron/us.mp3',
}

const signingSecret = 'tts-import-contract-test-secret-at-least-32-characters'

function packageWith(entries: Record<string, Uint8Array>): Uint8Array {
  return zipSync({ ...unzipSync(buildTtsExportZip([row], signingSecret)), ...entries })
}

describe('TTS import package protocol', () => {
  it('accepts a partial package containing only declared MP3 files', async () => {
    const parsed = await parseTtsImportPackage(
      // Archivers add the folders an audio file sits in as entries of their own.
      memoryZipSource(
        packageWith({
          'audio/ubiquitous/': new Uint8Array(),
          'audio/ubiquitous/v2/pron/': new Uint8Array(),
          [row.audioFile]: new Uint8Array([1, 2, 3]),
        }),
      ),
      signingSecret,
    )
    expect(parsed.audioRows).toEqual([row])
    expect(await parsed.readAudio(row.audioFile)).toEqual(Buffer.from([1, 2, 3]))
  })

  it('rejects a manifest changed after export', async () => {
    const files = unzipSync(buildTtsExportZip([row], signingSecret))
    files['manifest.json'] = new TextEncoder().encode(
      new TextDecoder().decode(files['manifest.json']).replace('ubiquitous', 'tampered'),
    )
    files[row.audioFile] = new Uint8Array([1])

    await expect(
      parseTtsImportPackage(memoryZipSource(zipSync(files)), signingSecret),
    ).rejects.toThrowError(expect.objectContaining({ code: 'MANIFEST_SIGNATURE_INVALID' }))
  })

  it.each([
    ['path traversal', { '../escape.mp3': new Uint8Array([1]) }, 'ZIP_PATH_INVALID'],
    ['unknown file', { 'notes.txt': new Uint8Array([1]) }, 'ZIP_UNKNOWN_FILE'],
    [
      'undeclared audio',
      { 'audio/ubiquitous/v2/pron/uk.mp3': new Uint8Array([1]) },
      'AUDIO_NOT_DECLARED',
    ],
  ])('rejects %s', async (_label, entries, code) => {
    await expect(
      parseTtsImportPackage(memoryZipSource(packageWith(entries)), signingSecret),
    ).rejects.toThrowError(expect.objectContaining({ code }))
  })

  it('rejects symbolic links before decompression', async () => {
    const archive = zipSync({
      ...unzipSync(buildTtsExportZip([row], signingSecret)),
      [row.audioFile]: [new Uint8Array([1]), { os: 3, attrs: 0o120777 << 16 }],
    })
    await expect(
      parseTtsImportPackage(memoryZipSource(archive), signingSecret),
    ).rejects.toThrowError(expect.objectContaining({ code: 'ZIP_SYMLINK_FORBIDDEN' }))
  })

  it('rejects duplicate central-directory paths', async () => {
    const secondRow = {
      ...row,
      itemId: '33333333-3333-4333-8333-333333333333',
      contentType: 'word.pronunciation.uk' as const,
      slotInstanceKey: 'word.pronunciation.uk',
      accent: 'british' as const,
      audioFile: 'audio/ubiquitous/v2/pron/uk.mp3',
    }
    const archive = zipSync({
      ...unzipSync(buildTtsExportZip([row, secondRow], signingSecret)),
      [row.audioFile]: new Uint8Array([1]),
      [secondRow.audioFile]: new Uint8Array([2]),
    })
    const copy = Uint8Array.from(archive)
    const view = new DataView(copy.buffer)
    const encoder = new TextEncoder()
    const duplicateName = encoder.encode(row.audioFile)
    let audioCentralEntry = 0
    for (let offset = 0; offset + 46 < copy.byteLength; offset += 1) {
      if (view.getUint32(offset, true) !== 0x02014b50) continue
      const nameLength = view.getUint16(offset + 28, true)
      const path = new TextDecoder().decode(copy.subarray(offset + 46, offset + 46 + nameLength))
      if (!path.endsWith('.mp3')) continue
      audioCentralEntry += 1
      if (audioCentralEntry === 2) copy.set(duplicateName, offset + 46)
    }
    await expect(parseTtsImportPackage(memoryZipSource(copy), signingSecret)).rejects.toThrowError(
      expect.objectContaining({ code: 'ZIP_DUPLICATE_PATH' }),
    )
  })

  it('rejects ZIP64 and a package beyond the size limit before reading payloads', async () => {
    const bytes = Buffer.from(packageWith({ [row.audioFile]: new Uint8Array([1]) }))
    bytes.writeUInt16LE(0xffff, bytes.length - 12)
    await expect(
      parseTtsImportPackage(memoryZipSource(bytes), signingSecret),
    ).rejects.toMatchObject({
      code: 'ZIP64_UNSUPPORTED',
    })
    await expect(
      parseTtsImportPackage(
        {
          size: 2_000_000_001,
          read: async () => {
            throw new Error('Oversized package should not be read')
          },
        },
        signingSecret,
      ),
    ).rejects.toMatchObject({ code: 'ZIP_SIZE_INVALID' })
  })

  it('rejects oversized audio and audio-free packages from their directory', async () => {
    const bytes = Buffer.from(
      packageWith({
        [row.audioFile]: new Uint8Array(10 * 1024 * 1024 + 1),
      }),
    )
    await expect(
      parseTtsImportPackage(memoryZipSource(bytes), signingSecret),
    ).rejects.toMatchObject({
      code: 'AUDIO_SIZE_INVALID',
    })
    await expect(
      parseTtsImportPackage(memoryZipSource(packageWith({})), signingSecret),
    ).rejects.toMatchObject({
      code: 'AUDIO_MISSING',
    })
  })

  it('rejects files named MP3 that have no valid MPEG audio frames', () => {
    expect(() => inspectMp3Media(new TextEncoder().encode('not an mp3'))).toThrowError(
      expect.objectContaining({ code: 'MP3_INVALID' }),
    )
  })

  it('rejects a ZIP bomb from bounded central-directory metadata before decompression', async () => {
    const bytes = packageWith({ [row.audioFile]: new Uint8Array([1]) })
    const copy = Uint8Array.from(bytes)
    const view = new DataView(copy.buffer)
    for (let offset = 0; offset + 46 < copy.byteLength; offset += 1) {
      if (view.getUint32(offset, true) === 0x02014b50) view.setUint32(offset + 24, 0xffffffff, true)
    }
    await expect(parseTtsImportPackage(memoryZipSource(copy), signingSecret)).rejects.toThrowError(
      expect.objectContaining({ code: 'ZIP_BOMB_REJECTED' }),
    )
  })
})
