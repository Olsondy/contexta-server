import { tts } from 'tencentcloud-sdk-nodejs-tts'
import { z } from 'zod'
import { inspectMp3Media, Mp3ValidationError } from './audio-validation'
import type { TtsConnectionProbe } from './governance-contracts'
import { TtsProviderError } from './provider-error'
import type { TtsProvider, TtsSynthesisRequest, TtsSynthesisResult } from './providers'

const TENCENT_CLOUD_TTS_HOST = 'tts.tencentcloudapi.com'
const MAX_ENGLISH_CHARACTERS = 500
const MAX_AUDIO_BYTES = 10 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 30_000

export const tencentCloudTtsCredentialsSchema = z.strictObject({
  secretId: z.string().trim().min(8).max(1_024),
  secretKey: z.string().trim().min(8).max(1_024),
  region: z
    .string()
    .trim()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)+$/u)
    .optional(),
})

export type TencentCloudTtsCredentials = z.infer<typeof tencentCloudTtsCredentialsSchema>

export type TencentCloudTextToVoiceRequest = {
  Text: string
  SessionId: string
  VoiceType: number
  PrimaryLanguage: 2
  SampleRate: 16000
  Codec: 'mp3'
  Volume: 0
  Speed: 0
  ModelType: 1
  EnableSubtitle: false
}

export type TencentCloudTtsTransportInput = {
  credentials: TencentCloudTtsCredentials
  endpoint: string
  request: TencentCloudTextToVoiceRequest
  timeoutMs: number
  signal?: AbortSignal
}

export type TencentCloudTtsTransportResponse = {
  Audio?: string
  SessionId?: string
  RequestId?: string
}

export type TencentCloudTtsTransport = (
  input: TencentCloudTtsTransportInput,
) => Promise<TencentCloudTtsTransportResponse>

function invalidRequest(message: string, code: string): TtsProviderError {
  return new TtsProviderError({
    message,
    category: 'invalid_request',
    code,
    retryable: false,
  })
}

export function parseTencentCloudTtsCredentials(value: string): TencentCloudTtsCredentials {
  let candidate: unknown
  try {
    candidate = JSON.parse(value)
  } catch {
    throw invalidRequest('腾讯云 TTS 凭证必须使用 JSON 格式', 'TENCENT_CLOUD_CREDENTIALS_INVALID')
  }
  const parsed = tencentCloudTtsCredentialsSchema.safeParse(candidate)
  if (!parsed.success) {
    throw invalidRequest('腾讯云 TTS 凭证字段不完整', 'TENCENT_CLOUD_CREDENTIALS_INVALID')
  }
  return parsed.data
}

export function tencentCloudTtsCredentialsHint(value: string): string {
  return parseTencentCloudTtsCredentials(value).secretId.slice(-4)
}

export function assertTencentCloudTtsBaseUrl(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw invalidRequest('腾讯云 TTS 服务地址无效', 'TENCENT_CLOUD_BASE_URL_INVALID')
  }
  if (
    url.protocol !== 'https:' ||
    url.hostname !== TENCENT_CLOUD_TTS_HOST ||
    url.port ||
    (url.pathname !== '/' && url.pathname !== '') ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw invalidRequest(
      '腾讯云 TTS 必须使用官方 https://tts.tencentcloudapi.com 地址',
      'TENCENT_CLOUD_BASE_URL_INVALID',
    )
  }
  return `https://${TENCENT_CLOUD_TTS_HOST}`
}

function normalizeText(value: string): string {
  return value.normalize('NFC').replace(/\r\n?/gu, '\n').trim()
}

function parseVoiceType(value: string): number {
  if (!/^\d+$/u.test(value)) {
    throw invalidRequest(
      '腾讯云音色的供应商音色 ID 必须是数字 VoiceType',
      'TENCENT_CLOUD_VOICE_TYPE_INVALID',
    )
  }
  const voiceType = Number(value)
  if (!Number.isSafeInteger(voiceType) || voiceType <= 0) {
    throw invalidRequest(
      '腾讯云音色的供应商音色 ID 必须是有效 VoiceType',
      'TENCENT_CLOUD_VOICE_TYPE_INVALID',
    )
  }
  return voiceType
}

export function buildTencentCloudTextToVoiceRequest(
  request: TtsSynthesisRequest,
): TencentCloudTextToVoiceRequest {
  const text = normalizeText(request.text)
  const characterCount = [...text].length
  if (characterCount === 0 || characterCount > MAX_ENGLISH_CHARACTERS) {
    throw invalidRequest(
      `腾讯云英文单次合成文本必须为 1-${MAX_ENGLISH_CHARACTERS} 个字符`,
      'TENCENT_CLOUD_TEXT_LENGTH_INVALID',
    )
  }
  return {
    Text: text,
    SessionId: request.requestId,
    VoiceType: parseVoiceType(request.voiceCode),
    PrimaryLanguage: 2,
    SampleRate: 16000,
    Codec: 'mp3',
    Volume: 0,
    Speed: 0,
    ModelType: 1,
    EnableSubtitle: false,
  }
}

function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) {
    return Promise.reject(
      new TtsProviderError({
        message: '腾讯云 TTS 请求已取消',
        category: 'cancelled',
        code: 'TENCENT_CLOUD_CANCELLED',
        retryable: false,
      }),
    )
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const abort = () => {
      if (settled) return
      settled = true
      reject(
        new TtsProviderError({
          message: '腾讯云 TTS 请求已取消',
          category: 'cancelled',
          code: 'TENCENT_CLOUD_CANCELLED',
          retryable: false,
        }),
      )
    }
    signal.addEventListener('abort', abort, { once: true })
    promise.then(
      (value) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', abort)
        resolve(value)
      },
      (error: unknown) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', abort)
        reject(error)
      },
    )
  })
}

export const callTencentCloudTextToVoice: TencentCloudTtsTransport = async (input) => {
  const client = new tts.v20190823.Client({
    credential: {
      secretId: input.credentials.secretId,
      secretKey: input.credentials.secretKey,
    },
    region: input.credentials.region,
    profile: {
      signMethod: 'TC3-HMAC-SHA256',
      httpProfile: {
        endpoint: new URL(input.endpoint).hostname,
        protocol: 'https://',
        reqMethod: 'POST',
        reqTimeout: Math.max(1, Math.ceil(input.timeoutMs / 1_000)),
      },
    },
  })
  return abortable(client.TextToVoice(input.request), input.signal)
}

function strictBase64Decode(value: string): Buffer {
  if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(value) || value.length % 4 !== 0) {
    throw new TtsProviderError({
      message: '腾讯云 TTS 返回了无效的音频编码',
      category: 'invalid_response',
      code: 'TENCENT_CLOUD_AUDIO_BASE64_INVALID',
      retryable: false,
    })
  }
  const bytes = Buffer.from(value, 'base64')
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_AUDIO_BYTES) {
    throw new TtsProviderError({
      message: '腾讯云 TTS 返回的音频为空或超过允许大小',
      category: 'invalid_response',
      code: 'TENCENT_CLOUD_AUDIO_SIZE_INVALID',
      retryable: false,
    })
  }
  return bytes
}

function inspectTencentCloudMp3(bytes: Uint8Array): { durationMs: number } {
  try {
    return inspectMp3Media(bytes)
  } catch (error) {
    if (!(error instanceof Mp3ValidationError)) throw error
    throw new TtsProviderError({
      message: '腾讯云 TTS 返回的 MP3 无法通过媒体校验',
      category: 'invalid_response',
      code: 'TENCENT_CLOUD_MP3_INVALID',
      retryable: false,
    })
  }
}

function supplierErrorFields(error: unknown): { code: string; requestId: string | null } {
  if (!error || typeof error !== 'object') return { code: '', requestId: null }
  const candidate = error as { code?: unknown; requestId?: unknown }
  return {
    code: typeof candidate.code === 'string' ? candidate.code : '',
    requestId: typeof candidate.requestId === 'string' ? candidate.requestId : null,
  }
}

function stableSupplierCode(code: string): string {
  const suffix = code
    .replace(/[^A-Za-z0-9]+/gu, '_')
    .replace(/^_+|_+$/gu, '')
    .toUpperCase()
  return suffix ? `TENCENT_CLOUD_${suffix}` : 'TENCENT_CLOUD_UNKNOWN'
}

export function mapTencentCloudTtsError(error: unknown): TtsProviderError {
  if (error instanceof TtsProviderError) return error
  const { code, requestId } = supplierErrorFields(error)
  const common = { code: stableSupplierCode(code), supplierRequestId: requestId }
  if (
    code.startsWith('LimitExceeded.') ||
    code.startsWith('RequestLimitExceeded') ||
    code === 'InternalError.ExceedMaxLimit'
  ) {
    return new TtsProviderError({
      ...common,
      message: '腾讯云 TTS 当前已达到调用频率或并发限制',
      category: 'rate_limited',
      retryable: true,
    })
  }
  if (
    ['UnsupportedOperation.NoFreeAccount', 'UnsupportedOperation.PkgExhausted'].includes(code) ||
    code === 'UnsupportedOperation.AccountArrears'
  ) {
    return new TtsProviderError({
      ...common,
      message: '腾讯云 TTS 当前授权用量或账户余额不足',
      category: 'quota_exhausted',
      retryable: false,
    })
  }
  if (
    code.startsWith('AuthFailure.') ||
    code.startsWith('UnsupportedOperation.Authorization') ||
    [
      'UnsupportedOperation.ForbiddenUse',
      'UnsupportedOperation.ServerNotOpen',
      'UnsupportedOperation.ServerStopped',
    ].includes(code)
  ) {
    return new TtsProviderError({
      ...common,
      message: '腾讯云 TTS 凭证或服务授权不可用',
      category: 'authentication',
      retryable: false,
    })
  }
  if (/timeout/iu.test(code)) {
    return new TtsProviderError({
      ...common,
      message: '腾讯云 TTS 请求超时',
      category: 'timeout',
      retryable: true,
    })
  }
  if (code.startsWith('InternalError.') || /network|socket|connection/iu.test(code)) {
    return new TtsProviderError({
      ...common,
      message: '腾讯云 TTS 服务暂时不可用',
      category: 'unavailable',
      retryable: true,
    })
  }
  if (code.startsWith('InvalidParameter') || code.startsWith('UnsupportedOperation.TextTooLong')) {
    return new TtsProviderError({
      ...common,
      message: '腾讯云 TTS 拒绝了当前合成参数',
      category: 'invalid_request',
      retryable: false,
    })
  }
  return new TtsProviderError({
    ...common,
    message: '腾讯云 TTS 调用发生未知错误',
    category: 'unknown',
    retryable: false,
  })
}

export class TencentCloudTtsProvider implements TtsProvider {
  readonly adapterKey = 'tencent-cloud-tts'
  readonly providerCode: string
  private readonly endpoint: string
  private readonly credentials: TencentCloudTtsCredentials
  private readonly timeoutMs: number
  private readonly transport: TencentCloudTtsTransport

  constructor(input: {
    providerCode: string
    baseUrl: string
    credentials: string | TencentCloudTtsCredentials
    timeoutMs?: number
    transport?: TencentCloudTtsTransport
  }) {
    this.providerCode = input.providerCode
    this.endpoint = assertTencentCloudTtsBaseUrl(input.baseUrl)
    this.credentials =
      typeof input.credentials === 'string'
        ? parseTencentCloudTtsCredentials(input.credentials)
        : tencentCloudTtsCredentialsSchema.parse(input.credentials)
    this.timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.transport = input.transport ?? callTencentCloudTextToVoice
  }

  async synthesize(
    request: TtsSynthesisRequest,
    options?: { signal?: AbortSignal },
  ): Promise<TtsSynthesisResult> {
    if (request.language !== 'en') {
      throw invalidRequest(
        '腾讯云 TTS Adapter 当前只接受英文内容',
        'TENCENT_CLOUD_LANGUAGE_UNSUPPORTED',
      )
    }
    const supplierRequest = buildTencentCloudTextToVoiceRequest(request)
    const startedAt = new Date()
    try {
      const response = await this.transport({
        credentials: this.credentials,
        endpoint: this.endpoint,
        request: supplierRequest,
        timeoutMs: this.timeoutMs,
        signal: options?.signal,
      })
      if (!response.Audio || !response.RequestId) {
        throw new TtsProviderError({
          message: '腾讯云 TTS 响应缺少音频或请求 ID',
          category: 'invalid_response',
          code: 'TENCENT_CLOUD_RESPONSE_INCOMPLETE',
          retryable: false,
          supplierRequestId: response.RequestId,
        })
      }
      const bytes = strictBase64Decode(response.Audio)
      const media = inspectTencentCloudMp3(bytes)
      const completedAt = new Date()
      return {
        bytes,
        mimeType: 'audio/mpeg',
        durationMs: media.durationMs,
        providerRequestId: response.RequestId,
        startedAt: startedAt.toISOString(),
        completedAt: completedAt.toISOString(),
        latencyMs: Math.max(0, completedAt.getTime() - startedAt.getTime()),
        usage: {
          inputCharacters: [...supplierRequest.Text].length,
          inputBytes: Buffer.byteLength(supplierRequest.Text, 'utf8'),
          providerReportedTextBytes: null,
        },
      }
    } catch (error) {
      throw mapTencentCloudTtsError(error)
    }
  }
}

export const probeTencentCloudTtsConnection: TtsConnectionProbe = async (input) => {
  if (input.adapterKey !== 'tencent-cloud-tts') {
    return { status: 'failed', errorCode: 'ADAPTER_NOT_IMPLEMENTED' }
  }
  if (input.voices.length === 0) {
    return { status: 'failed', errorCode: 'TENCENT_CLOUD_VOICE_REQUIRED' }
  }
  const startedAt = Date.now()
  try {
    const provider = new TencentCloudTtsProvider({
      providerCode: 'tencent-cloud-connection-check',
      baseUrl: input.baseUrl,
      credentials: input.credentials,
      timeoutMs: 10_000,
    })
    for (const [index, voice] of input.voices.entries()) {
      await provider.synthesize({
        requestId: `tencent-cloud-connection-check-${index + 1}`,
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
