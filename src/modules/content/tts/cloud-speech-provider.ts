import { z } from 'zod'
import { validateAudioMedia } from './audio-validation'
import type { TtsConnectionProbe } from './governance-contracts'
import { TtsProviderError } from './provider-error'
import type { TtsProvider, TtsSynthesisRequest, TtsSynthesisResult } from './providers'
import { assertCloudSpeechUrl } from './speech-presets'

type CloudOptions = {
  adapterKey: 'mimo-tts' | 'qwen-audio-tts'
  providerCode: string
  baseUrl: string
  credentials: string
  fetch?: typeof fetch
}
export function cloudSpeechError(code: string, retryable = false): TtsProviderError {
  return new TtsProviderError({
    message: '语音服务请求失败，请检查连接与音色状态',
    category: retryable ? 'unavailable' : 'invalid_response',
    code,
    retryable,
  })
}

export async function readBoundedBody(response: Response, limit: number): Promise<Uint8Array> {
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw cloudSpeechError('TTS_RESPONSE_TOO_LARGE')
  }
  const reader = response.body?.getReader()
  if (!reader) throw cloudSpeechError('TTS_EMPTY_RESPONSE')
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const result = await reader.read()
      if (result.done) break
      length += result.value.byteLength
      if (length > limit) throw cloudSpeechError('TTS_RESPONSE_TOO_LARGE')
      chunks.push(result.value)
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks)
}

export class CloudSpeechClient {
  readonly fetcher: typeof fetch
  constructor(readonly options: CloudOptions) {
    assertCloudSpeechUrl(options.adapterKey, options.baseUrl)
    if (!options.credentials.trim() || /[\r\n]/u.test(options.credentials))
      throw cloudSpeechError('TTS_CREDENTIALS_INVALID')
    this.fetcher = options.fetch ?? fetch
  }

  async json(path: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
    const timeout = AbortSignal.timeout(120_000)
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
    let response: Response
    try {
      response = await this.fetcher(`${this.options.baseUrl}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        redirect: 'error',
        signal: combined,
        headers: {
          'Content-Type': 'application/json',
          ...(this.options.adapterKey === 'mimo-tts'
            ? { 'api-key': this.options.credentials }
            : { Authorization: `Bearer ${this.options.credentials}` }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      if (!response.ok) {
        await response.body?.cancel()
        throw new TtsProviderError({
          message: '语音服务拒绝了请求',
          category:
            response.status === 401 || response.status === 403
              ? 'authentication'
              : response.status === 429
                ? 'rate_limited'
                : response.status >= 500
                  ? 'unavailable'
                  : 'invalid_request',
          code: `TTS_HTTP_${response.status}`,
          retryable: response.status === 429 || response.status >= 500,
        })
      }
      const bytes = await readBoundedBody(response, 15 * 1024 * 1024)
      return JSON.parse(Buffer.from(bytes).toString('utf8'))
    } catch (error) {
      if (error instanceof TtsProviderError) throw error
      throw new TtsProviderError({
        message: '语音服务未返回可确认的结果',
        category: signal?.aborted ? 'cancelled' : timeout.aborted ? 'timeout' : 'unavailable',
        code: 'TTS_RESPONSE_UNCONFIRMED',
        retryable: true,
      })
    }
  }

  async createVoice(input: { model: string; prefix: string; audio: string }, signal?: AbortSignal) {
    const result = await this.json(
      '/services/audio/tts/customization',
      {
        model: 'voice-enrollment',
        input: {
          action: 'create_voice',
          target_model: input.model,
          prefix: input.prefix,
          audio: input.audio,
          language_hints: ['en'],
        },
      },
      signal,
    )
    const parsed = z
      .object({ output: z.object({ voice_id: z.string().min(1).max(240) }) })
      .safeParse(result)
    if (!parsed.success) throw cloudSpeechError('TTS_ENROLLMENT_UNCONFIRMED')
    return parsed.data.output.voice_id
  }

  async queryVoice(voiceId: string, signal?: AbortSignal) {
    const result = await this.json(
      '/services/audio/tts/customization',
      { model: 'voice-enrollment', input: { action: 'query_voice', voice_id: voiceId } },
      signal,
    )
    const parsed = z
      .object({
        output: z.object({
          status: z.enum(['DEPLOYING', 'OK', 'UNDEPLOYED']),
          target_model: z.string().min(1),
        }),
      })
      .safeParse(result)
    if (!parsed.success) throw cloudSpeechError('TTS_ENROLLMENT_STATUS_INVALID')
    return parsed.data.output
  }
}

export class CloudSpeechProvider implements TtsProvider {
  readonly adapterKey: 'mimo-tts' | 'qwen-audio-tts'
  readonly providerCode: string
  private readonly client: CloudSpeechClient
  constructor(options: CloudOptions) {
    this.adapterKey = options.adapterKey
    this.providerCode = options.providerCode
    this.client = new CloudSpeechClient(options)
  }

  async synthesize(
    request: TtsSynthesisRequest,
    options?: { signal?: AbortSignal },
  ): Promise<TtsSynthesisResult> {
    const startedAt = new Date()
    const model = request.synthesisModel
    if (!model) throw cloudSpeechError('TTS_FROZEN_MODEL_MISSING')
    const validModel =
      this.adapterKey === 'mimo-tts'
        ? request.referenceAudio
          ? model === 'mimo-v2.5-tts-voiceclone'
          : model === 'mimo-v2.5-tts'
        : model === 'qwen-audio-3.1-tts-flash'
    if (!validModel) throw cloudSpeechError('TTS_FROZEN_MODEL_UNSUPPORTED')
    let bytes: Uint8Array
    let requestId: string
    let mimeType: 'audio/wav' | 'audio/mpeg' = 'audio/wav'
    if (this.adapterKey === 'mimo-tts') {
      const result = await this.client.json(
        '/chat/completions',
        {
          model,
          messages: [{ role: 'assistant', content: request.text }],
          audio: { format: 'wav', voice: request.referenceAudio ?? request.voiceCode },
          stream: false,
        },
        options?.signal,
      )
      const parsed = z
        .object({
          id: z.string().min(1),
          choices: z
            .array(
              z.object({
                message: z.object({ audio: z.object({ data: z.string().min(1).max(14_000_000) }) }),
              }),
            )
            .min(1),
        })
        .safeParse(result)
      if (!parsed.success) throw cloudSpeechError('TTS_AUDIO_RESPONSE_INVALID')
      const encoded = parsed.data.choices[0]?.message.audio.data ?? ''
      if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(encoded) || encoded.length % 4 !== 0)
        throw cloudSpeechError('TTS_AUDIO_ENCODING_INVALID')
      bytes = Buffer.from(encoded, 'base64')
      requestId = parsed.data.id
    } else {
      const result = await this.client.json(
        '/services/audio/tts/SpeechSynthesizer',
        {
          model,
          input: {
            text: request.text,
            voice: request.voiceCode,
            format: 'wav',
            sample_rate: 24000,
            language_hints: ['en'],
            seed: (request.take ?? 0) % 65536,
          },
        },
        options?.signal,
      )
      const parsed = z
        .object({
          request_id: z.string().min(1),
          output: z.object({ audio: z.object({ url: z.url() }) }),
        })
        .safeParse(result)
      if (!parsed.success) throw cloudSpeechError('TTS_AUDIO_RESPONSE_INVALID')
      const url = new URL(parsed.data.output.audio.url)
      // Download only the vendor's OSS delivery origin. No redirects, credentials, or arbitrary URLs.
      if (
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.port ||
        !/^[a-z0-9-]+\.oss-(?:cn-[a-z0-9-]+|ap-southeast-1)\.aliyuncs\.com$/u.test(url.hostname)
      )
        throw cloudSpeechError('TTS_AUDIO_URL_INVALID')
      const response = await this.client.fetcher(url, {
        redirect: 'error',
        signal: options?.signal
          ? AbortSignal.any([options.signal, AbortSignal.timeout(120_000)])
          : AbortSignal.timeout(120_000),
      })
      if (!response.ok) {
        await response.body?.cancel()
        throw cloudSpeechError('TTS_AUDIO_DOWNLOAD_FAILED', true)
      }
      bytes = await readBoundedBody(response, 10 * 1024 * 1024)
      const contentType = response.headers.get('content-type')?.split(';')[0]
      if (contentType === 'audio/mpeg' || url.pathname.endsWith('.mp3')) mimeType = 'audio/mpeg'
      requestId = parsed.data.request_id
    }
    const media = validateAudioMedia({ bytes, mimeType })
    const completedAt = new Date()
    return {
      bytes,
      mimeType,
      durationMs: media.durationMs,
      providerRequestId: requestId,
      startedAt: startedAt.toISOString(),
      completedAt: completedAt.toISOString(),
      latencyMs: completedAt.getTime() - startedAt.getTime(),
      usage: {
        inputCharacters: [...request.text].length,
        inputBytes: Buffer.byteLength(request.text),
        providerReportedTextBytes: null,
      },
    }
  }
}

export const probeCloudSpeechConnection: TtsConnectionProbe = async (input) => {
  const started = Date.now()
  const client = new CloudSpeechClient({
    ...input,
    adapterKey: input.adapterKey as 'mimo-tts' | 'qwen-audio-tts',
    providerCode: 'connection-check',
  })
  try {
    await client.json(
      input.adapterKey === 'mimo-tts' ? '/models' : '/services/audio/tts/customization',
      input.adapterKey === 'mimo-tts'
        ? undefined
        : {
            model: 'voice-enrollment',
            input: { action: 'list_voice', page_index: 0, page_size: 1 },
          },
    )
    return { status: 'passed', latencyMs: Date.now() - started }
  } catch (error) {
    return {
      status: 'failed',
      errorCode: error instanceof TtsProviderError ? error.code : 'TTS_CONNECTION_FAILED',
    }
  }
}
