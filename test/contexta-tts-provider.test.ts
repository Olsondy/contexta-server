import { describe, expect, it, vi } from 'vitest'
import {
  assertContextaTtsApiKey,
  assertContextaTtsBaseUrl,
  ContextaTtsProvider,
  isPlainHttpTtsBaseUrl,
} from '@/modules/content/tts/contexta-tts-provider'
import { TtsProviderError } from '@/modules/content/tts/provider-error'

function mp3Fixture(frameCount = 2): Buffer {
  const frameLength = 417
  return Buffer.concat(
    Array.from({ length: frameCount }, () => {
      const frame = Buffer.alloc(frameLength)
      frame.set([0xff, 0xfb, 0x90, 0x00], 0)
      return frame
    }),
  )
}

const apiKey = 'fixture-provider-key-1234567890abcdefghij'

const request = {
  requestId: 'fixture-call',
  text: '  Café\r\nreading (aside).  ',
  language: 'en' as const,
  voiceCode: 'en-gb-neutral-v1',
}

function failure(status: number, code: string, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify({ code, message: code, requestId: 'provider-request' }), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

function audio() {
  return new Response(new Uint8Array(mp3Fixture()), {
    headers: { 'content-type': 'audio/mpeg', 'x-request-id': 'provider-request-1' },
  })
}

function provider(
  fetchImpl: typeof fetch,
  options: { deadlineMs?: number; sleep?: (ms: number) => Promise<void> } = {},
) {
  return new ContextaTtsProvider({
    providerCode: 'local-gpu-tts',
    baseUrl: 'http://192.168.1.10:8808',
    credentials: apiKey,
    fetchImpl,
    deadlineMs: options.deadlineMs,
    sleep: options.sleep ?? (async () => {}),
  })
}

describe('Contexta TTS Provider adapter', () => {
  it('allows HTTP only for loopback and private network hosts', () => {
    expect(assertContextaTtsBaseUrl('http://192.168.1.10:8808/')).toBe('http://192.168.1.10:8808')
    expect(assertContextaTtsBaseUrl('http://localhost:8808')).toBe('http://localhost:8808')
    expect(assertContextaTtsBaseUrl('https://tts.example.com')).toBe('https://tts.example.com')
    expect(isPlainHttpTtsBaseUrl('http://10.0.0.8:8808')).toBe(true)
    expect(isPlainHttpTtsBaseUrl('https://tts.example.com')).toBe(false)

    expect(() => assertContextaTtsBaseUrl('http://tts.example.com')).toThrow('本机或局域网')
    expect(() => assertContextaTtsBaseUrl('http://172.32.0.1:8808')).toThrow('本机或局域网')
    expect(() => assertContextaTtsBaseUrl('http://192.168.1.10:8808/v1')).toThrow(
      '协议、主机和端口',
    )
    expect(() => assertContextaTtsBaseUrl('http://192.168.1.10:8808?key=copied')).toThrow(
      '协议、主机和端口',
    )
  })

  it('requires the service key and rejects short or malformed values', () => {
    expect(assertContextaTtsApiKey(` ${apiKey} `)).toBe(apiKey)
    expect(() => assertContextaTtsApiKey('too-short')).toThrow('至少 32 位')
    expect(() => assertContextaTtsApiKey(`${apiKey} with spaces`)).toThrow('至少 32 位')
  })

  it('posts plain text in the Provider protocol and validates the MP3', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(url).toBe('http://192.168.1.10:8808/v1/audio/speech')
      expect(init?.method).toBe('POST')
      expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${apiKey}`)
      expect(JSON.parse(String(init?.body))).toEqual({
        text: 'Café\nreading (aside).',
        voice: 'en-gb-neutral-v1',
        format: 'mp3',
      })
      return audio()
    })

    const result = await provider(fetchImpl).synthesize(request)

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(result.mimeType).toBe('audio/mpeg')
    expect(Buffer.from(result.bytes)).toEqual(mp3Fixture())
    expect(result.durationMs).toBeGreaterThan(0)
    expect(result.providerRequestId).toBe('provider-request-1')
    expect(result.usage.inputCharacters).toBe(21)
  })

  it('asks for another take only after the first generation of a slot', async () => {
    const bodies: unknown[] = []
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))
      return audio()
    })
    const local = provider(fetchImpl)
    await local.synthesize({ ...request, take: 0 })
    await local.synthesize(request)
    await local.synthesize({ ...request, take: 2 })
    expect(bodies.map((body) => (body as { take?: number }).take)).toEqual([
      undefined,
      undefined,
      2,
    ])
  })

  it('forwards optional word-card IPA and reports rejected IPA as a terminal request error', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual({
        text: 'consist',
        voice: 'en-gb-neutral-v1',
        format: 'mp3',
        phonetic: '/kənˈsɪst/',
      })
      return failure(422, 'INVALID_PHONETIC')
    })

    await expect(
      provider(fetchImpl).synthesize({ ...request, text: 'consist', phonetic: ' /kənˈsɪst/ ' }),
    ).rejects.toMatchObject({
      code: 'TTS_PROVIDER_INVALID_PHONETIC',
      category: 'invalid_request',
      retryable: false,
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('waits out a busy or reloading Provider instead of failing the item', async () => {
    const responses = [
      failure(429, 'PROVIDER_BUSY', { 'retry-after': '5' }),
      failure(503, 'MODEL_NOT_READY', { 'retry-after': '120' }),
      failure(503, 'MODEL_NOT_READY'),
      audio(),
    ]
    const fetchImpl = vi.fn(async () => responses.shift() ?? audio())
    const sleep = vi.fn(async (_milliseconds: number) => {})

    const result = await provider(fetchImpl, { sleep }).synthesize(request)

    expect(result.providerRequestId).toBe('provider-request-1')
    expect(fetchImpl).toHaveBeenCalledTimes(4)
    expect(sleep.mock.calls.map(([milliseconds]) => milliseconds)).toEqual([5_000, 30_000, 5_000])
  })

  it('reports the last Provider state when the deadline passes while waiting', async () => {
    const fetchImpl = vi.fn(async () => failure(503, 'MODEL_NOT_READY'))
    const sleep = (_milliseconds: number, signal?: AbortSignal) =>
      new Promise<void>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason))
      })
    const waiting = new ContextaTtsProvider({
      providerCode: 'local-gpu-tts',
      baseUrl: 'http://192.168.1.10:8808',
      credentials: apiKey,
      fetchImpl,
      deadlineMs: 20,
      sleep,
    })

    await expect(waiting.synthesize(request)).rejects.toMatchObject({
      category: 'unavailable',
      code: 'TTS_PROVIDER_MODEL_NOT_READY',
      retryable: true,
    })
  })

  it('maps Provider failures to stable categories', async () => {
    const failing = (status: number, code: string) =>
      provider(vi.fn(async () => failure(status, code))).synthesize(request)

    await expect(failing(401, 'UNAUTHORIZED')).rejects.toMatchObject({
      category: 'authentication',
      code: 'TTS_PROVIDER_UNAUTHORIZED',
      retryable: false,
      supplierRequestId: null,
    })
    await expect(failing(422, 'TEXT_TOO_LONG')).rejects.toMatchObject({
      category: 'invalid_request',
      code: 'TTS_PROVIDER_TEXT_TOO_LONG',
      retryable: false,
    })
    await expect(failing(504, 'INFERENCE_TIMEOUT')).rejects.toMatchObject({
      category: 'timeout',
      retryable: true,
    })
    await expect(failing(502, 'SYNTHESIS_FAILED')).rejects.toMatchObject({
      category: 'unavailable',
      retryable: true,
    })
    await expect(failing(502, 'AUDIO_GENERATION_LIMIT')).rejects.toMatchObject({
      category: 'invalid_response',
      code: 'TTS_PROVIDER_AUDIO_GENERATION_LIMIT',
      retryable: false,
    })
    await expect(
      provider(vi.fn(async () => new Response('gateway error', { status: 500 }))).synthesize(
        request,
      ),
    ).rejects.toMatchObject({ category: 'unavailable', code: 'TTS_PROVIDER_HTTP_500' })
  })

  it('maps transport failures, timeouts and cancellation', async () => {
    const unreachable = provider(
      vi.fn(async () => {
        throw new TypeError('fetch failed')
      }),
    )
    await expect(unreachable.synthesize(request)).rejects.toMatchObject({
      category: 'unavailable',
      code: 'TTS_PROVIDER_UNREACHABLE',
      retryable: true,
    })

    const hanging = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
        }),
    )
    await expect(provider(hanging, { deadlineMs: 10 }).synthesize(request)).rejects.toMatchObject({
      category: 'timeout',
      code: 'TTS_PROVIDER_TIMEOUT',
      retryable: true,
    })

    const controller = new AbortController()
    const cancelled = provider(hanging).synthesize(request, { signal: controller.signal })
    controller.abort()
    await expect(cancelled).rejects.toMatchObject({ category: 'cancelled', retryable: false })
  })

  it('rejects undecodable audio and invalid text before or after the call', async () => {
    await expect(
      provider(vi.fn(async () => new Response('RIFF not an mp3 payload'))).synthesize(request),
    ).rejects.toMatchObject({
      category: 'invalid_response',
      code: 'TTS_PROVIDER_MP3_INVALID',
      retryable: false,
    })

    const fetchImpl = vi.fn()
    await expect(
      provider(fetchImpl).synthesize({ ...request, text: 'a'.repeat(6_001) }),
    ).rejects.toBeInstanceOf(TtsProviderError)
    await expect(provider(fetchImpl).synthesize({ ...request, text: '   ' })).rejects.toMatchObject(
      { code: 'TTS_PROVIDER_TEXT_LENGTH_INVALID' },
    )
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
