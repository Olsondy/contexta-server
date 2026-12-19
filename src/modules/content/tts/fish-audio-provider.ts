import { randomUUID } from 'node:crypto'
import { encode } from '@msgpack/msgpack'
import { validateAudioMedia } from './audio-validation'
import { readBoundedBody } from './cloud-speech-provider'
import { fishAudioModels } from './fish-audio-models'
import type { TtsConnectionProbe } from './governance-contracts'
import { TtsProviderError } from './provider-error'
import type { TtsProvider, TtsSynthesisRequest, TtsSynthesisResult } from './providers'

// Protocol: https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech.md
export const FISH_AUDIO_BASE_URL = 'https://api.fish.audio'
const MAX_AUDIO_BYTES = 10 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 240_000

/** The reference clip and what it says, sent with every cloned request. */
export type FishAudioReference = { audio: Uint8Array; text: string }

export function assertFishAudioBaseUrl(value: string): string {
  const url = new URL(value)
  if (
    url.origin !== FISH_AUDIO_BASE_URL ||
    url.pathname !== '/' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error('Fish Audio 地址与预设不一致')
  return FISH_AUDIO_BASE_URL
}

/**
 * A bare single word can make the cloning model read the reference text instead of the word
 * (seen with "speech"); written as a capitalized word with a full stop it is read as the word.
 * Sentences go unchanged.
 */
export function fishAudioText(text: string): string {
  const word = text.trim()
  if (!/^[A-Za-z][A-Za-z'-]*$/u.test(word)) return text
  return `${word.charAt(0).toUpperCase()}${word.slice(1)}.`
}

function fishAudioError(status: number): TtsProviderError {
  // 402: no API credit for the model, or the key reached its spend limit.
  // 429 carries no Retry-After; the job's own backoff decides when to retry.
  return new TtsProviderError({
    message: status === 402 ? 'Fish Audio 账户没有该型号的可用额度' : 'Fish Audio 拒绝了请求',
    category:
      status === 401 || status === 403
        ? 'authentication'
        : status === 402
          ? 'quota_exhausted'
          : status === 429
            ? 'rate_limited'
            : status >= 500
              ? 'unavailable'
              : 'invalid_request',
    code: `TTS_HTTP_${status}`,
    retryable: status === 429 || status >= 500,
  })
}

export class FishAudioProvider implements TtsProvider {
  readonly adapterKey = 'fish-audio-tts'
  readonly providerCode: string
  private readonly baseUrl: string
  private readonly credentials: string
  private readonly fetcher: typeof fetch

  constructor(input: {
    providerCode: string
    baseUrl: string
    credentials: string
    fetch?: typeof fetch
  }) {
    this.providerCode = input.providerCode
    this.baseUrl = assertFishAudioBaseUrl(input.baseUrl)
    if (!input.credentials.trim() || /[\r\n]/u.test(input.credentials))
      throw new TtsProviderError({
        message: 'Fish Audio API Key 格式不正确',
        category: 'invalid_request',
        code: 'TTS_CREDENTIALS_INVALID',
        retryable: false,
      })
    this.credentials = input.credentials
    this.fetcher = input.fetch ?? fetch
  }

  async synthesize(
    request: TtsSynthesisRequest & { reference?: FishAudioReference },
    options?: { signal?: AbortSignal },
  ): Promise<TtsSynthesisResult> {
    const model = request.synthesisModel
    if (!model || !(fishAudioModels as readonly string[]).includes(model))
      throw new TtsProviderError({
        message: 'Fish Audio 音色型号不受支持',
        category: 'invalid_request',
        code: 'TTS_FROZEN_MODEL_UNSUPPORTED',
        retryable: false,
      })
    const text = fishAudioText(request.text)
    const fields = { text, format: 'mp3', mp3_bitrate: 128, normalize: true }
    // Inline reference audio is accepted only as MessagePack; a saved voice is a plain JSON id.
    const body = request.reference
      ? encode({
          ...fields,
          references: [{ audio: request.reference.audio, text: request.reference.text }],
        })
      : JSON.stringify({ ...fields, reference_id: request.voiceCode })
    const startedAt = new Date()
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout
    let response: Response
    try {
      response = await this.fetcher(`${this.baseUrl}/v1/tts`, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: {
          Authorization: `Bearer ${this.credentials}`,
          'Content-Type': request.reference ? 'application/msgpack' : 'application/json',
          model,
        },
        body,
      })
    } catch {
      throw new TtsProviderError({
        message: 'Fish Audio 未返回可确认的结果',
        category: options?.signal?.aborted
          ? 'cancelled'
          : timeout.aborted
            ? 'timeout'
            : 'unavailable',
        code: 'TTS_RESPONSE_UNCONFIRMED',
        retryable: true,
      })
    }
    if (!response.ok) {
      await response.body?.cancel()
      throw fishAudioError(response.status)
    }
    const bytes = await readBoundedBody(response, MAX_AUDIO_BYTES)
    const media = validateAudioMedia({ bytes, mimeType: 'audio/mpeg' })
    const completedAt = new Date()
    return {
      bytes,
      mimeType: 'audio/mpeg',
      durationMs: media.durationMs,
      // Fish documents no request id; ours keeps the call traceable on this side.
      providerRequestId: response.headers.get('x-request-id') ?? request.requestId ?? randomUUID(),
      startedAt: startedAt.toISOString(),
      completedAt: completedAt.toISOString(),
      latencyMs: completedAt.getTime() - startedAt.getTime(),
      usage: {
        inputCharacters: [...text].length,
        inputBytes: Buffer.byteLength(text),
        providerReportedTextBytes: null,
      },
    }
  }
}

/** Reads the key's own metadata: authenticates without paying for synthesis. */
export const probeFishAudioConnection: TtsConnectionProbe = async (input) => {
  const started = Date.now()
  try {
    const baseUrl = assertFishAudioBaseUrl(input.baseUrl)
    const response = await fetch(`${baseUrl}/apikey/self`, {
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${input.credentials}` },
    })
    await response.body?.cancel()
    if (!response.ok) return { status: 'failed', errorCode: `TTS_HTTP_${response.status}` }
    return { status: 'passed', latencyMs: Date.now() - started }
  } catch {
    return { status: 'failed', errorCode: 'TTS_CONNECTION_FAILED' }
  }
}
