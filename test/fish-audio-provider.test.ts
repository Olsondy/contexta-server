import { decode } from '@msgpack/msgpack'
import { describe, expect, it, vi } from 'vitest'
import { createDeterministicFakeWav } from '@/lib/fakes/deterministic-audio'
import { ttsExecutionSnapshotSchema } from '@/modules/content/tts/contracts'
import { FishAudioProvider, fishAudioText } from '@/modules/content/tts/fish-audio-provider'
import { encodeWavToMp3 } from '@/modules/content/tts/mp3-encoder'
import { TtsProviderError } from '@/modules/content/tts/provider-error'
import { speechPresetModels, speechPresets } from '@/modules/content/tts/speech-presets'

const mp3 = new Uint8Array(encodeWavToMp3(createDeterministicFakeWav('fish-contract', 24_000)))
const reference = { audio: new Uint8Array([1, 2, 3, 4]), text: 'The tour starts at nine.' }
const request = {
  requestId: 'call-1',
  text: 'table',
  language: 'en' as const,
  voiceCode: 'voice-1',
  synthesisModel: 's3-pro-free',
}

function provider(fetcher: typeof fetch) {
  return new FishAudioProvider({
    providerCode: 'fish',
    baseUrl: 'https://api.fish.audio',
    credentials: 'fish-secret',
    fetch: fetcher,
  })
}

describe('Fish Audio adapter', () => {
  it('sends the reference audio and its text as MessagePack and reads MP3 audio', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(mp3))
    const result = await provider(fetcher).synthesize({ ...request, reference })
    const [url, init] = fetcher.mock.calls[0] ?? []
    expect(url).toBe('https://api.fish.audio/v1/tts')
    expect(init?.headers).toMatchObject({
      Authorization: 'Bearer fish-secret',
      'Content-Type': 'application/msgpack',
      model: 's3-pro-free',
    })
    expect(decode(init?.body as Uint8Array)).toEqual({
      text: 'Table.',
      format: 'mp3',
      mp3_bitrate: 128,
      normalize: true,
      references: [{ audio: reference.audio, text: reference.text }],
    })
    expect(result.mimeType).toBe('audio/mpeg')
    expect(Buffer.from(result.bytes).equals(Buffer.from(mp3))).toBe(true)
    expect(result.durationMs).toBeGreaterThan(0)
    expect(result.providerRequestId).toBe('call-1')
  })

  it('sends a single word as a capitalized word with a full stop and sentences unchanged', () => {
    expect(fishAudioText('speech')).toBe('Speech.')
    expect(fishAudioText('well-known')).toBe('Well-known.')
    expect(fishAudioText('CEO')).toBe('CEO.')
    expect(fishAudioText('Speech.')).toBe('Speech.')
    expect(fishAudioText('The tour starts at nine.')).toBe('The tour starts at nine.')
  })

  it('names a saved Fish voice by reference_id in JSON', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(mp3))
    await provider(fetcher).synthesize({ ...request, synthesisModel: 's3-pro' })
    const [, init] = fetcher.mock.calls[0] ?? []
    expect(init?.headers).toMatchObject({ 'Content-Type': 'application/json', model: 's3-pro' })
    expect(JSON.parse(String(init?.body))).toMatchObject({
      text: 'Table.',
      reference_id: 'voice-1',
    })
  })

  it.each([
    [401, 'authentication', false],
    [402, 'quota_exhausted', false],
    [400, 'invalid_request', false],
    [429, 'rate_limited', true],
    [503, 'unavailable', true],
  ] as const)('maps HTTP %i to %s', async (status, category, retryable) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', { status }))
    const failure = await provider(fetcher)
      .synthesize({ ...request, reference })
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(TtsProviderError)
    expect(failure).toMatchObject({ category, retryable, code: `TTS_HTTP_${status}` })
  })

  it('rejects a model the preset does not list and an audio body that is not MP3', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(new Uint8Array(64)))
    await expect(
      provider(fetcher).synthesize({ ...request, synthesisModel: 's1' }),
    ).rejects.toMatchObject({ code: 'TTS_FROZEN_MODEL_UNSUPPORTED' })
    expect(fetcher).not.toHaveBeenCalled()
    await expect(provider(fetcher).synthesize({ ...request, reference })).rejects.toThrow()
  })

  it('only accepts the fixed Fish Audio origin', () => {
    expect(
      () =>
        new FishAudioProvider({
          providerCode: 'fish',
          baseUrl: 'https://evil.example/v1',
          credentials: 'fish-secret',
        }),
    ).toThrow()
  })

  it('lets a Fish voice choose between the listed models and freeze its reference text', () => {
    const fish = speechPresets.find((preset) => preset.id === 'fish')
    expect(fish && speechPresetModels(fish, 'reference')).toEqual(['s3-pro-free', 's3-pro'])
    const mimo = speechPresets.find((preset) => preset.id === 'mimo')
    expect(mimo && speechPresetModels(mimo, 'reference')).toEqual(['mimo-v2.5-tts-voiceclone'])
    const snapshot = {
      schemaVersion: 'tts-execution-snapshot.v4',
      provider: {
        adapterKey: 'fish-audio-tts',
        providerCode: 'fish',
        providerVersionId: '00000000-0000-4000-8000-000000000001',
      },
      voices: [
        {
          voiceCode: 'voice-1',
          voiceVersionId: '00000000-0000-4000-8000-000000000002',
          supplierVoiceId: null,
          synthesisModel: 's3-pro-free',
          mode: 'reference',
          reference: {
            assetId: '00000000-0000-4000-8000-000000000003',
            sha256: 'a'.repeat(64),
            text: reference.text,
          },
        },
      ],
      storage: { adapterKey: 'local' },
    }
    expect(ttsExecutionSnapshotSchema.parse(snapshot)).toMatchObject({
      voices: [{ reference: { text: reference.text } }],
    })
  })
})
