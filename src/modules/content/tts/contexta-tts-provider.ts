import { isPrivateNetworkHost } from '@/lib/private-network'
import { inspectMp3Media, Mp3ValidationError } from './audio-validation'
import type { TtsConnectionProbe } from './governance-contracts'
import { TtsProviderError } from './provider-error'
import type { TtsProvider, TtsSynthesisRequest, TtsSynthesisResult } from './providers'

// Protocol of services/tts-provider; see its README for the full contract.
const MAX_CHARACTERS = 6_000
const MAX_AUDIO_BYTES = 10 * 1024 * 1024
// Covers every wait and attempt, and stays below the five-minute TTS job lock.
const DEFAULT_DEADLINE_MS = 280_000
const DEFAULT_RETRY_AFTER_MS = 5_000
const MAX_RETRY_AFTER_MS = 30_000

// The Provider fixes its seed, so these outcomes repeat for the same text.
const DETERMINISTIC_FAILURES = new Set([
  'AUDIO_GENERATION_LIMIT',
  'AUDIO_DURATION_INVALID',
  'AUDIO_SIZE_INVALID',
])

export type ContextaTtsSpeechRequest = {
  text: string
  voice: string
  format: 'mp3'
  phonetic?: string
  take?: number
}

type Sleep = (milliseconds: number, signal: AbortSignal) => Promise<void>

function invalidRequest(message: string, code: string): TtsProviderError {
  return new TtsProviderError({
    message,
    category: 'invalid_request',
    code,
    retryable: false,
  })
}

function parseBaseUrl(value: string): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw invalidRequest('本地语音服务地址无效', 'TTS_PROVIDER_BASE_URL_INVALID')
  }
  if (
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    (url.pathname !== '/' && url.pathname !== '') ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw invalidRequest('本地语音服务地址只填写协议、主机和端口', 'TTS_PROVIDER_BASE_URL_INVALID')
  }
  if (url.protocol === 'http:' && !isPrivateNetworkHost(url.hostname)) {
    throw invalidRequest(
      '本地语音服务只有本机或局域网地址可以使用 HTTP',
      'TTS_PROVIDER_BASE_URL_INVALID',
    )
  }
  return url
}

export function assertContextaTtsBaseUrl(value: string): string {
  return parseBaseUrl(value).origin
}

export function isPlainHttpTtsBaseUrl(value: string): boolean {
  return parseBaseUrl(value).protocol === 'http:'
}

export function assertContextaTtsApiKey(value: string): string {
  const apiKey = value.trim()
  if (apiKey.length < 32 || /\s/u.test(apiKey)) {
    throw invalidRequest(
      '本地语音服务密钥必须是服务 .env 中至少 32 位的 TTS_API_KEY',
      'TTS_PROVIDER_CREDENTIALS_INVALID',
    )
  }
  return apiKey
}

export function buildContextaTtsSpeechRequest(
  request: TtsSynthesisRequest,
): ContextaTtsSpeechRequest {
  const text = request.text.normalize('NFC').replace(/\r\n?/gu, '\n').trim()
  const characterCount = [...text].length
  if (characterCount === 0 || characterCount > MAX_CHARACTERS) {
    throw invalidRequest(
      `本地语音服务单次合成文本必须为 1-${MAX_CHARACTERS} 个字符`,
      'TTS_PROVIDER_TEXT_LENGTH_INVALID',
    )
  }
  const voice = request.voiceCode.trim()
  if (!voice) {
    throw invalidRequest('本地语音服务的供应商音色 ID 不能为空', 'TTS_PROVIDER_VOICE_INVALID')
  }
  // Omitted for the first generation so the request stays what it always was.
  const take = Number.isSafeInteger(request.take) && (request.take ?? 0) > 0 ? request.take : null
  const phonetic = request.phonetic?.trim()
  return {
    text,
    voice,
    format: 'mp3',
    ...(take ? { take } : {}),
    ...(phonetic ? { phonetic } : {}),
  }
}

async function readFailure(response: Response): Promise<TtsProviderError> {
  let supplierCode = ''
  try {
    const body: unknown = await response.json()
    if (body && typeof body === 'object' && 'code' in body && typeof body.code === 'string') {
      supplierCode = body.code.replace(/[^A-Z0-9_]/gu, '').slice(0, 60)
    }
  } catch {
    // The status alone still classifies the failure.
  }
  const { status } = response
  const common = {
    code: `TTS_PROVIDER_${supplierCode || `HTTP_${status}`}`,
    supplierRequestId: response.headers.get('x-request-id'),
  }
  if (status === 401 || status === 403) {
    return new TtsProviderError({
      ...common,
      message: '本地语音服务拒绝了访问密钥',
      category: 'authentication',
      retryable: false,
    })
  }
  if (status === 429) {
    return new TtsProviderError({
      ...common,
      message: '本地语音服务正在处理其他请求',
      category: 'rate_limited',
      retryable: true,
    })
  }
  if (status === 408 || status === 504) {
    return new TtsProviderError({
      ...common,
      message: '本地语音服务合成超时',
      category: 'timeout',
      retryable: true,
    })
  }
  if (supplierCode === 'INVALID_PHONETIC') {
    return new TtsProviderError({
      ...common,
      message: '本地语音服务无法使用当前词卡音标，请检查该口音的音标',
      category: 'invalid_request',
      retryable: false,
    })
  }
  if (DETERMINISTIC_FAILURES.has(supplierCode)) {
    return new TtsProviderError({
      ...common,
      message: '本地语音服务无法为这段文本生成有效音频',
      category: 'invalid_response',
      retryable: false,
    })
  }
  if (status >= 500) {
    return new TtsProviderError({
      ...common,
      message: '本地语音服务暂时不可用',
      category: 'unavailable',
      retryable: true,
    })
  }
  return new TtsProviderError({
    ...common,
    message: '本地语音服务拒绝了当前合成请求',
    category: 'invalid_request',
    retryable: false,
  })
}

function retryAfterMs(response: Response): number {
  const seconds = Number(response.headers.get('retry-after'))
  if (!Number.isFinite(seconds) || seconds <= 0) return DEFAULT_RETRY_AFTER_MS
  return Math.min(seconds * 1_000, MAX_RETRY_AFTER_MS)
}

const abortableSleep: Sleep = (milliseconds, signal) =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason)
      return
    }
    const abort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, milliseconds)
    signal.addEventListener('abort', abort, { once: true })
  })

function mapTransportError(
  error: unknown,
  cancelled: boolean,
  waiting: TtsProviderError | null,
): TtsProviderError {
  if (error instanceof TtsProviderError) return error
  if (cancelled) {
    return new TtsProviderError({
      message: '本地语音服务请求已取消',
      category: 'cancelled',
      code: 'TTS_PROVIDER_CANCELLED',
      retryable: false,
    })
  }
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
    // The deadline passed while the Provider stayed busy or reloading.
    if (waiting) return waiting
    return new TtsProviderError({
      message: '本地语音服务请求超时',
      category: 'timeout',
      code: 'TTS_PROVIDER_TIMEOUT',
      retryable: true,
    })
  }
  return new TtsProviderError({
    message: '无法连接本地语音服务',
    category: 'unavailable',
    code: 'TTS_PROVIDER_UNREACHABLE',
    retryable: true,
  })
}

export class ContextaTtsProvider implements TtsProvider {
  readonly adapterKey = 'contexta-tts-provider'
  readonly providerCode: string
  private readonly endpoint: string
  private readonly apiKey: string
  private readonly deadlineMs: number
  private readonly fetchImpl: typeof fetch
  private readonly sleep: Sleep

  constructor(input: {
    providerCode: string
    baseUrl: string
    credentials: string
    deadlineMs?: number
    fetchImpl?: typeof fetch
    sleep?: Sleep
  }) {
    this.providerCode = input.providerCode
    this.endpoint = `${assertContextaTtsBaseUrl(input.baseUrl)}/v1/audio/speech`
    this.apiKey = assertContextaTtsApiKey(input.credentials)
    this.deadlineMs = input.deadlineMs ?? DEFAULT_DEADLINE_MS
    this.fetchImpl = input.fetchImpl ?? fetch
    this.sleep = input.sleep ?? abortableSleep
  }

  async synthesize(
    request: TtsSynthesisRequest,
    options?: { signal?: AbortSignal },
  ): Promise<TtsSynthesisResult> {
    if (request.language !== 'en') {
      throw invalidRequest('本地语音服务当前只接受英文内容', 'TTS_PROVIDER_LANGUAGE_UNSUPPORTED')
    }
    const supplierRequest = buildContextaTtsSpeechRequest(request)
    const deadline = AbortSignal.timeout(this.deadlineMs)
    const signal = options?.signal ? AbortSignal.any([options.signal, deadline]) : deadline
    const startedAt = new Date()
    let waiting: TtsProviderError | null = null
    try {
      // The Provider runs one synthesis at a time and reloads its model after a
      // fault. Both states clear on their own, so wait instead of failing the item.
      for (;;) {
        const response = await this.fetchImpl(this.endpoint, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${this.apiKey}`,
            'content-type': 'application/json',
            accept: 'audio/mpeg',
          },
          body: JSON.stringify(supplierRequest),
          signal,
        })
        if (response.status === 429 || response.status === 503) {
          const delay = retryAfterMs(response)
          waiting = await readFailure(response)
          await this.sleep(delay, signal)
          continue
        }
        if (!response.ok) throw await readFailure(response)
        return this.readAudio(response, request, supplierRequest, startedAt)
      }
    } catch (error) {
      throw mapTransportError(error, options?.signal?.aborted ?? false, waiting)
    }
  }

  private async readAudio(
    response: Response,
    request: TtsSynthesisRequest,
    supplierRequest: ContextaTtsSpeechRequest,
    startedAt: Date,
  ): Promise<TtsSynthesisResult> {
    const supplierRequestId = response.headers.get('x-request-id')
    const invalidResponse = (message: string, code: string) =>
      new TtsProviderError({
        message,
        category: 'invalid_response',
        code,
        retryable: false,
        supplierRequestId,
      })
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_AUDIO_BYTES) {
      throw invalidResponse(
        '本地语音服务返回的音频为空或超过允许大小',
        'TTS_PROVIDER_AUDIO_SIZE_INVALID',
      )
    }
    let durationMs: number
    try {
      durationMs = inspectMp3Media(bytes).durationMs
    } catch (error) {
      if (!(error instanceof Mp3ValidationError)) throw error
      throw invalidResponse('本地语音服务返回的音频不是可解码的 MP3', 'TTS_PROVIDER_MP3_INVALID')
    }
    const completedAt = new Date()
    return {
      bytes,
      mimeType: 'audio/mpeg',
      durationMs,
      providerRequestId: supplierRequestId ?? request.requestId,
      startedAt: startedAt.toISOString(),
      completedAt: completedAt.toISOString(),
      latencyMs: Math.max(0, completedAt.getTime() - startedAt.getTime()),
      usage: {
        inputCharacters: [...supplierRequest.text].length,
        inputBytes: Buffer.byteLength(supplierRequest.text, 'utf8'),
        providerReportedTextBytes: null,
      },
    }
  }
}

export const probeContextaTtsConnection: TtsConnectionProbe = async (input) => {
  if (input.adapterKey !== 'contexta-tts-provider') {
    return { status: 'failed', errorCode: 'ADAPTER_NOT_IMPLEMENTED' }
  }
  if (input.voices.length === 0) {
    return { status: 'failed', errorCode: 'TTS_PROVIDER_VOICE_REQUIRED' }
  }
  const startedAt = Date.now()
  try {
    const provider = new ContextaTtsProvider({
      providerCode: 'contexta-tts-provider-connection-check',
      baseUrl: input.baseUrl,
      credentials: input.credentials,
      deadlineMs: 60_000,
    })
    for (const [index, voice] of input.voices.entries()) {
      await provider.synthesize({
        requestId: `contexta-tts-provider-connection-check-${index + 1}`,
        text: 'Voice test.',
        language: 'en',
        voiceCode: voice.supplierVoiceId,
      })
    }
    return { status: 'passed', latencyMs: Math.max(0, Date.now() - startedAt) }
  } catch (error) {
    return {
      status: 'failed',
      latencyMs: Math.max(0, Date.now() - startedAt),
      errorCode: error instanceof TtsProviderError ? error.code : 'CONNECTION_FAILED',
    }
  }
}
