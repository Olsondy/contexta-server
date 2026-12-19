import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  createDeterministicFakeWav,
  FakeObjectStorageProvider,
  FakeTtsProvider,
} from '@/modules/content/tts/providers'

describe('TTS and object storage Provider contracts', () => {
  it('generates deterministic playable WAV bytes and restores them from an immutable fake key', async () => {
    const provider = new FakeTtsProvider()
    const storage = new FakeObjectStorageProvider()
    const seed = 'a'.repeat(64)
    const generated = await provider.synthesize({
      requestId: seed,
      text: 'ubiquitous',
      language: 'en',
      voiceCode: 'contexta-fake-en-v1',
    })
    expect(Buffer.from(generated.bytes).subarray(0, 4).toString('ascii')).toBe('RIFF')
    expect(generated.bytes).toEqual(createDeterministicFakeWav(seed, 24_000))

    const stored = await storage.putImmutable({
      bucketRole: 'media',
      objectKey: `tts/fake/${seed}.wav`,
      bytes: generated.bytes,
      mimeType: generated.mimeType,
    })
    expect(stored).toMatchObject({ storageBackend: 'fake', bucketRole: 'media' })
    const restored = await storage.getObject({ bucketRole: 'media', objectKey: stored.objectKey })
    expect(Buffer.from(restored.bytes)).toEqual(Buffer.from(generated.bytes))
    expect(createHash('sha256').update(restored.bytes).digest('hex')).toBe(stored.sha256)
  })

  it('rejects attempts to replace an immutable object with different bytes', async () => {
    const storage = new FakeObjectStorageProvider()
    const objectKey = `tts/fake/${'c'.repeat(64)}.wav`
    await storage.putImmutable({
      bucketRole: 'media',
      objectKey,
      bytes: createDeterministicFakeWav('a'.repeat(64)),
      mimeType: 'audio/wav',
    })
    await expect(
      storage.putImmutable({
        bucketRole: 'media',
        objectKey,
        bytes: createDeterministicFakeWav('b'.repeat(64)),
        mimeType: 'audio/wav',
      }),
    ).rejects.toThrow('different content')
  })
})
