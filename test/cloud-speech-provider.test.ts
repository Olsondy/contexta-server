import { describe, expect, it, vi } from 'vitest'
import { createDeterministicFakeWav } from '@/lib/fakes/deterministic-audio'
import { validateReferenceAudio } from '@/modules/content/tts/audio-validation'
import {
  CloudSpeechClient,
  CloudSpeechProvider,
  readBoundedBody,
} from '@/modules/content/tts/cloud-speech-provider'
import { ttsExecutionSnapshotSchema } from '@/modules/content/tts/contracts'
import {
  assertCloudSpeechUrl,
  speechPresetBaseUrl,
  speechPresets,
} from '@/modules/content/tts/speech-presets'

const wav = createDeterministicFakeWav('cloud-contract')
const request = {
  requestId: 'test-call',
  text: 'Hello world.',
  language: 'en' as const,
  voiceCode: 'reader',
  take: 2,
}

describe('cloud speech protocol adapters', () => {
  it('sends the MiMo clone reference as a data URI and reads validated audio', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        id: 'mimo-request',
        choices: [{ message: { audio: { data: Buffer.from(wav).toString('base64') } } }],
      }),
    )
    const provider = new CloudSpeechProvider({
      adapterKey: 'mimo-tts',
      providerCode: 'mimo',
      baseUrl: 'https://api.xiaomimimo.com/v1',
      credentials: 'secret-token',
      fetch: fetcher,
    })
    const referenceAudio = `data:audio/wav;base64,${Buffer.from(wav).toString('base64')}`
    const result = await provider.synthesize({
      ...request,
      synthesisModel: 'mimo-v2.5-tts-voiceclone',
      referenceAudio,
    })
    expect(result.bytes).toEqual(wav)
    expect(result.providerRequestId).toBe('mimo-request')
    const [url, init] = fetcher.mock.calls[0] ?? []
    expect(url).toBe('https://api.xiaomimimo.com/v1/chat/completions')
    expect(JSON.parse(String(init?.body))).toEqual({
      model: 'mimo-v2.5-tts-voiceclone',
      messages: [{ role: 'assistant', content: 'Hello world.' }],
      audio: { format: 'wav', voice: referenceAudio },
      stream: false,
    })
    expect(init?.headers).toMatchObject({ 'api-key': 'secret-token' })
  })

  it('downloads Qwen audio without forwarding credentials and pins the requested model', async () => {
    const audioUrl = 'https://speech-output.oss-cn-beijing.aliyuncs.com/output.wav?signature=test'
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ request_id: 'qwen-request', output: { audio: { url: audioUrl } } }),
      )
      .mockResolvedValueOnce(
        new Response(Buffer.from(wav), { headers: { 'Content-Type': 'audio/wav' } }),
      )
    const provider = new CloudSpeechProvider({
      adapterKey: 'qwen-audio-tts',
      providerCode: 'qwen',
      baseUrl: 'https://workspace.cn-beijing.maas.aliyuncs.com/api/v1',
      credentials: 'secret-token',
      fetch: fetcher,
    })
    expect(
      (await provider.synthesize({ ...request, synthesisModel: 'qwen-audio-3.1-tts-flash' }))
        .providerRequestId,
    ).toBe('qwen-request')
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({
      model: 'qwen-audio-3.1-tts-flash',
      input: {
        voice: 'reader',
        text: request.text,
        format: 'wav',
        sample_rate: 24000,
        language_hints: ['en'],
        seed: 2,
      },
    })
    expect(fetcher.mock.calls[1]?.[1]?.headers).toBeUndefined()
    expect(fetcher.mock.calls[1]?.[1]?.redirect).toBe('error')
  })

  it.each([
    'http://127.0.0.1/output.wav',
    'https://attacker.example/output.wav',
    'https://speech-output.oss-cn-beijing.aliyuncs.com.attacker.example/a.wav',
    'https://user:password@speech-output.oss-cn-beijing.aliyuncs.com/a.wav',
  ])('rejects untrusted audio URL %s', async (url) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ request_id: 'qwen-request', output: { audio: { url } } }))
    const provider = new CloudSpeechProvider({
      adapterKey: 'qwen-audio-tts',
      providerCode: 'qwen',
      baseUrl: 'https://workspace.cn-beijing.maas.aliyuncs.com/api/v1',
      credentials: 'secret-token',
      fetch: fetcher,
    })
    await expect(
      provider.synthesize({ ...request, synthesisModel: 'qwen-audio-3.1-tts-flash' }),
    ).rejects.toMatchObject({ code: 'TTS_AUDIO_URL_INVALID' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('uses the enrollment create/query protocol and rejects malformed responses', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ output: { voice_id: 'clone-id' } }))
      .mockResolvedValueOnce(
        Response.json({ output: { status: 'OK', target_model: 'qwen-audio-3.1-tts-flash' } }),
      )
      .mockResolvedValueOnce(Response.json({ output: {} }))
    const client = new CloudSpeechClient({
      adapterKey: 'qwen-audio-tts',
      providerCode: 'qwen',
      baseUrl: 'https://workspace.cn-beijing.maas.aliyuncs.com/api/v1',
      credentials: 'secret-token',
      fetch: fetcher,
    })
    await expect(
      client.createVoice({
        model: 'qwen-audio-3.1-tts-flash',
        prefix: 'test',
        audio: 'data:audio/wav;base64,AAAA',
      }),
    ).resolves.toBe('clone-id')
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({
      model: 'voice-enrollment',
      input: {
        action: 'create_voice',
        target_model: 'qwen-audio-3.1-tts-flash',
        audio: 'data:audio/wav;base64,AAAA',
      },
    })
    await expect(client.queryVoice('clone-id')).resolves.toMatchObject({ status: 'OK' })
    await expect(
      client.createVoice({
        model: 'qwen-audio-3.1-tts-flash',
        prefix: 'test',
        audio: 'data:audio/wav;base64,AAAA',
      }),
    ).rejects.toMatchObject({ code: 'TTS_ENROLLMENT_UNCONFIRMED' })
  })

  it('bounds response bodies and validates actual media instead of trusting an extension', async () => {
    await expect(readBoundedBody(new Response('too large'), 4)).rejects.toMatchObject({
      code: 'TTS_RESPONSE_TOO_LARGE',
    })
    expect(validateReferenceAudio(wav, 'audio/wav').durationMs).toBeGreaterThan(0)
    expect(() => validateReferenceAudio(new Uint8Array([1, 2, 3]), 'audio/wav')).toThrow()
    expect(() => validateReferenceAudio(new Uint8Array(7 * 1024 * 1024 + 1), 'audio/wav')).toThrow()
    expect(() => assertCloudSpeechUrl('mimo-tts', 'https://attacker.example/v1')).toThrow()
    const qwen = speechPresets.find((preset) => preset.id === 'qwen')
    if (!qwen) throw new Error('Missing preset')
    expect(() => speechPresetBaseUrl(qwen, { workspace: 'host/../../' })).toThrow()
  })

  it('continues parsing v1/v2 snapshots while requiring the v3 reference identity and model', () => {
    const provider = {
      adapterKey: 'fake',
      providerCode: 'test',
      providerVersionId: '00000000-0000-4000-8000-000000000001',
    }
    const voice = {
      accent: 'american',
      voiceCode: 'reader',
      voiceVersionId: '00000000-0000-4000-8000-000000000002',
      supplierVoiceId: 'supplier',
    }
    expect(
      ttsExecutionSnapshotSchema.safeParse({
        schemaVersion: 'tts-execution-snapshot.v2',
        provider,
        voices: [voice],
        storage: { adapterKey: 'fake' },
      }).success,
    ).toBe(true)
    expect(
      ttsExecutionSnapshotSchema.safeParse({
        schemaVersion: 'tts-execution-snapshot.v1',
        provider: { adapterKey: 'fake', providerCode: 'test', voiceCode: 'reader' },
        storage: { adapterKey: 'fake' },
      }).success,
    ).toBe(true)
    expect(
      ttsExecutionSnapshotSchema.safeParse({
        schemaVersion: 'tts-execution-snapshot.v3',
        provider,
        voices: [{ ...voice, mode: 'reference', synthesisModel: null, reference: null }],
        storage: { adapterKey: 'fake' },
      }).success,
    ).toBe(false)
  })
})
