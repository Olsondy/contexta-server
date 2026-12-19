import { createHmac } from 'node:crypto'
import WebSocket, { type RawData } from 'ws'
import { z } from 'zod'
import type { TtsConnectionProbe } from '@/modules/content/tts/governance-contracts'
import type {
  TtsProvider,
  TtsSynthesisRequest,
  TtsSynthesisResult,
} from '@/modules/content/tts/providers'
import { inspectMp3Media, Mp3ValidationError } from './audio-validation'
import { TtsProviderError, type TtsProviderErrorCategory } from './provider-error'

export { TtsProviderError } from './provider-error'

const IFLYTEK_HOST = 'tts-api.xfyun.cn'
const IFLYTEK_PATH = '/v2/tts'
const MAX_TEXT_BYTES = 7_999
const MAX_AUDIO_BYTES = 10 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 30_000

const iflytekApiPasswordCredentialsSchema = z.strictObject({
  authType: z.literal('api-password'),
  appId: z.string().trim().min(1).max(120),
  apiPassword: z.string().trim().min(8).max(1_024),
})

const iflytekHmacCredentialsSchema = z.strictObject({
  authType: z.literal('hmac-sha256'),
  appId: z.string().trim().min(1).max(120),
  apiKey: z.string().trim().min(8).max(1_024),
  apiSecret: z.string().trim().min(8).max(1_024),
})

export const iflytekCredentialsSchema = z.discriminatedUnion('authType', [
  iflytekApiPasswordCredentialsSchema,
  iflytekHmacCredentialsSchema,
])

export type IflytekCredentials = z.infer<typeof iflytekCredentialsSchema>

const iflytekResponseSchema = z.object({
  code: z.number().int(),
  message: z.string().optional(),
  sid: z.string().trim().min(1).max(240).optional(),
  data: z
    .object({
      audio: z.string().optional(),
      status: z.number().int().optional(),
      ced: z.string().optional(),
    })
    .nullable()
    .optional(),
})

export type IflytekTransportInput = {
  url: string
  headers: Record<string, string>
  payload: string
  timeoutMs: number
  signal?: AbortSignal
}

export type IflytekTransport = (input: IflytekTransportInput) => Promise<Array<string | Uint8Array>>

function transportError(input: {
  message: string
  category: Extract<
    TtsProviderErrorCategory,
    'authentication' | 'cancelled' | 'timeout' | 'unavailable'
  >
  code: string
  retryable: boolean
}): TtsProviderError {
  return new TtsProviderError(input)
}

export function parseIflytekCredentials(value: string): IflytekCredentials {
  let candidate: unknown
  try {
    candidate = JSON.parse(value)
  } catch {
    throw new TtsProviderError({
      message: '讯飞凭证必须使用受支持的 JSON 格式',
      category: 'invalid_request',
      code: 'IFLYTEK_CREDENTIALS_INVALID',
      retryable: false,
    })
  }
  const parsed = iflytekCredentialsSchema.safeParse(candidate)
  if (!parsed.success) {
    throw new TtsProviderError({
      message: '讯飞凭证字段不完整或鉴权方式不受支持',
      category: 'invalid_request',
      code: 'IFLYTEK_CREDENTIALS_INVALID',
      retryable: false,
    })
  }
  return parsed.data
}

export function iflytekCredentialsHint(value: string): string {
  const credentials = parseIflytekCredentials(value)
  return (
    credentials.authType === 'api-password' ? credentials.apiPassword : credentials.apiKey
  ).slice(-4)
}

export function assertIflytekBaseUrl(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new TtsProviderError({
      message: '讯飞 WebAPI 地址无效',
      category: 'invalid_request',
      code: 'IFLYTEK_BASE_URL_INVALID',
      retryable: false,
    })
  }
  if (
    url.protocol !== 'wss:' ||
    url.hostname !== IFLYTEK_HOST ||
    url.port ||
    url.pathname !== IFLYTEK_PATH ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new TtsProviderError({
      message: '讯飞 WebAPI 必须使用官方 wss://tts-api.xfyun.cn/v2/tts 地址',
      category: 'invalid_request',
      code: 'IFLYTEK_BASE_URL_INVALID',
      retryable: false,
    })
  }
  return url.toString()
}

export function buildIflytekAuthorization(input: {
  baseUrl: string
  credentials: IflytekCredentials
  now: Date
}): { url: string; headers: Record<string, string> } {
  const baseUrl = assertIflytekBaseUrl(input.baseUrl)
  if (input.credentials.authType === 'api-password') {
    return { url: baseUrl, headers: { 'x-api-key': input.credentials.apiPassword } }
  }
  const url = new URL(baseUrl)
  const date = input.now.toUTCString()
  const signatureOrigin = `host: ${url.host}\ndate: ${date}\nGET ${url.pathname} HTTP/1.1`
  const signature = createHmac('sha256', input.credentials.apiSecret)
    .update(signatureOrigin)
    .digest('base64')
  const authorizationOrigin = `api_key="${input.credentials.apiKey}", algorithm="hmac-sha256", headers="host date request-line", signature="${signature}"`
  url.searchParams.set('authorization', Buffer.from(authorizationOrigin).toString('base64'))
  url.searchParams.set('date', date)
  url.searchParams.set('host', url.host)
  return { url: url.toString(), headers: {} }
}

export function normalizeTtsSourceText(value: string): string {
  return value.normalize('NFC').replace(/\r\n?/gu, '\n').trim()
}

export function buildIflytekRequestPayload(input: {
  appId: string
  text: string
  voiceCode: string
}): string {
  const text = normalizeTtsSourceText(input.text)
  const textBytes = Buffer.byteLength(text, 'utf8')
  if (textBytes === 0 || textBytes > MAX_TEXT_BYTES) {
    throw new TtsProviderError({
      message: `讯飞单次合成文本必须为 1-${MAX_TEXT_BYTES} 个 UTF-8 字节`,
      category: 'invalid_request',
      code: 'IFLYTEK_TEXT_LENGTH_INVALID',
      retryable: false,
    })
  }
  if (!input.voiceCode.trim()) {
    throw new TtsProviderError({
      message: '讯飞合成请求缺少冻结音色',
      category: 'invalid_request',
      code: 'IFLYTEK_VOICE_REQUIRED',
      retryable: false,
    })
  }
  return JSON.stringify({
    common: { app_id: input.appId },
    business: {
      aue: 'lame',
      sfl: 1,
      auf: 'audio/L16;rate=16000',
      vcn: input.voiceCode,
      speed: 50,
      volume: 50,
      pitch: 50,
      bgs: 0,
      tte: 'UTF8',
      reg: '0',
      rdn: '0',
    },
    data: { status: 2, text: Buffer.from(text, 'utf8').toString('base64') },
  })
}

function responseError(code: number, supplierRequestId?: string): TtsProviderError {
  const requestId = supplierRequestId ?? null
  if ([11202, 11203].includes(code)) {
    return new TtsProviderError({
      message: '讯飞 TTS 当前已达到调用频率或并发限制',
      category: 'rate_limited',
      code: `IFLYTEK_${code}`,
      retryable: true,
      supplierRequestId: requestId,
    })
  }
  if ([10110, 11201].includes(code)) {
    return new TtsProviderError({
      message: '讯飞 TTS 当前授权用量或会话额度不足',
      category: 'quota_exhausted',
      code: `IFLYTEK_${code}`,
      retryable: false,
      supplierRequestId: requestId,
    })
  }
  if ([10005, 10313, 11200, 11204].includes(code)) {
    return new TtsProviderError({
      message: '讯飞 TTS 应用、音色或服务授权不可用',
      category: 'authentication',
      code: `IFLYTEK_${code}`,
      retryable: false,
      supplierRequestId: requestId,
    })
  }
  if ([10019, 10200].includes(code)) {
    return new TtsProviderError({
      message: '讯飞 TTS 会话超时',
      category: 'timeout',
      code: `IFLYTEK_${code}`,
      retryable: true,
      supplierRequestId: requestId,
    })
  }
  if ([10118, 10221, 11502, 11503, 99999].includes(code)) {
    return new TtsProviderError({
      message: '讯飞 TTS 服务暂时不可用',
      category: 'unavailable',
      code: `IFLYTEK_${code}`,
      retryable: true,
      supplierRequestId: requestId,
    })
  }
  return new TtsProviderError({
    message: '讯飞 TTS 拒绝了当前合成请求',
    category: 'invalid_request',
    code: `IFLYTEK_${code}`,
    retryable: false,
    supplierRequestId: requestId,
  })
}

function decodeBase64(value: string): Buffer {
  if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(value) || value.length % 4 !== 0) {
    throw new TtsProviderError({
      message: '讯飞 TTS 返回了无效的音频编码',
      category: 'invalid_response',
      code: 'IFLYTEK_AUDIO_BASE64_INVALID',
      retryable: false,
    })
  }
  return Buffer.from(value, 'base64')
}

export function inspectMp3(bytes: Uint8Array): { durationMs: number; frameCount: number } {
  try {
    return inspectMp3Media(bytes)
  } catch (error) {
    if (!(error instanceof Mp3ValidationError)) throw error
    throw new TtsProviderError({
      message: '讯飞 TTS 返回的 MP3 无法通过媒体校验',
      category: 'invalid_response',
      code: 'IFLYTEK_MP3_INVALID',
      retryable: false,
    })
  }
}

export function parseIflytekFrames(frames: Array<string | Uint8Array>): {
  bytes: Uint8Array
  providerRequestId: string
  durationMs: number
  providerReportedTextBytes: number | null
} {
  const chunks: Buffer[] = []
  let audioBytes = 0
  let supplierRequestId: string | undefined
  let completed = false
  let providerReportedTextBytes: number | null = null
  for (const frame of frames) {
    if (typeof frame !== 'string') {
      throw new TtsProviderError({
        message: '讯飞 TTS 返回了未启用的二进制响应协议',
        category: 'invalid_response',
        code: 'IFLYTEK_RESPONSE_PROTOCOL_INVALID',
        retryable: false,
        supplierRequestId,
      })
    }
    let candidate: unknown
    try {
      candidate = JSON.parse(frame)
    } catch {
      throw new TtsProviderError({
        message: '讯飞 TTS 返回了无效的 JSON 响应',
        category: 'invalid_response',
        code: 'IFLYTEK_RESPONSE_JSON_INVALID',
        retryable: false,
        supplierRequestId,
      })
    }
    const parsed = iflytekResponseSchema.safeParse(candidate)
    if (!parsed.success) {
      throw new TtsProviderError({
        message: '讯飞 TTS 响应字段不完整',
        category: 'invalid_response',
        code: 'IFLYTEK_RESPONSE_SHAPE_INVALID',
        retryable: false,
        supplierRequestId,
      })
    }
    supplierRequestId = supplierRequestId ?? parsed.data.sid
    if (parsed.data.code !== 0) throw responseError(parsed.data.code, supplierRequestId)
    if (parsed.data.data?.audio) {
      const chunk = decodeBase64(parsed.data.data.audio)
      chunks.push(chunk)
      audioBytes += chunk.byteLength
      if (audioBytes > MAX_AUDIO_BYTES) {
        throw new TtsProviderError({
          message: '讯飞 TTS 返回音频超过允许大小',
          category: 'invalid_response',
          code: 'IFLYTEK_AUDIO_TOO_LARGE',
          retryable: false,
          supplierRequestId,
        })
      }
    }
    const ced = parsed.data.data?.ced
    if (ced && /^\d+$/u.test(ced)) providerReportedTextBytes = Number(ced)
    if (parsed.data.data?.status === 2) completed = true
  }
  if (!completed || !supplierRequestId || chunks.length === 0) {
    throw new TtsProviderError({
      message: '讯飞 TTS 响应未完整结束或没有音频',
      category: 'invalid_response',
      code: 'IFLYTEK_RESPONSE_INCOMPLETE',
      retryable: false,
      supplierRequestId,
    })
  }
  const bytes = Buffer.concat(chunks)
  const media = inspectMp3(bytes)
  return {
    bytes,
    providerRequestId: supplierRequestId,
    durationMs: media.durationMs,
    providerReportedTextBytes,
  }
}

export const exchangeIflytekWebSocket: IflytekTransport = async (input) =>
  new Promise<Array<string | Uint8Array>>((resolve, reject) => {
    let settled = false
    const frames: Array<string | Uint8Array> = []
    const socket = new WebSocket(input.url, {
      headers: input.headers,
      handshakeTimeout: input.timeoutMs,
      maxPayload: MAX_AUDIO_BYTES,
      perMessageDeflate: false,
    })
    const cleanup = () => {
      clearTimeout(timeout)
      input.signal?.removeEventListener('abort', abort)
    }
    const finish = (result: Array<string | Uint8Array>) => {
      if (settled) return
      settled = true
      cleanup()
      socket.close(1000)
      resolve(result)
    }
    const fail = (error: TtsProviderError) => {
      if (settled) return
      settled = true
      cleanup()
      socket.terminate()
      reject(error)
    }
    const abort = () =>
      fail(
        transportError({
          message: '讯飞 TTS 请求已取消',
          category: 'cancelled',
          code: 'IFLYTEK_CANCELLED',
          retryable: false,
        }),
      )
    const timeout = setTimeout(
      () =>
        fail(
          transportError({
            message: '讯飞 TTS 请求超时',
            category: 'timeout',
            code: 'IFLYTEK_TIMEOUT',
            retryable: true,
          }),
        ),
      input.timeoutMs,
    )
    if (input.signal?.aborted) {
      abort()
      return
    }
    input.signal?.addEventListener('abort', abort, { once: true })
    socket.on('open', () => socket.send(input.payload))
    socket.on('unexpected-response', (_request, response) => {
      const statusCode = response.statusCode ?? 0
      fail(
        transportError({
          message:
            statusCode === 401 || statusCode === 403
              ? '讯飞 TTS 鉴权握手失败'
              : '讯飞 TTS 握手被拒绝',
          category: statusCode === 401 || statusCode === 403 ? 'authentication' : 'unavailable',
          code: `IFLYTEK_HTTP_${statusCode || 'UNKNOWN'}`,
          retryable: statusCode >= 500,
        }),
      )
    })
    socket.on('error', () => {
      fail(
        transportError({
          message: '讯飞 TTS 网络连接失败',
          category: 'unavailable',
          code: 'IFLYTEK_CONNECTION_FAILED',
          retryable: true,
        }),
      )
    })
    socket.on('close', (code) => {
      if (!settled) {
        fail(
          transportError({
            message: '讯飞 TTS 连接在完整响应前关闭',
            category: 'unavailable',
            code: `IFLYTEK_WEBSOCKET_${code}`,
            retryable: true,
          }),
        )
      }
    })
    socket.on('message', (data: RawData, isBinary: boolean) => {
      const raw = Array.isArray(data)
        ? Buffer.concat(data)
        : data instanceof ArrayBuffer
          ? Buffer.from(new Uint8Array(data))
          : Buffer.from(data)
      const frame = isBinary ? new Uint8Array(raw) : raw.toString('utf8')
      frames.push(frame)
      if (isBinary) return
      try {
        const candidate = iflytekResponseSchema.safeParse(JSON.parse(frame as string))
        if (candidate.success && (candidate.data.code !== 0 || candidate.data.data?.status === 2)) {
          finish(frames)
        }
      } catch {
        fail(
          new TtsProviderError({
            message: '讯飞 TTS 返回了无效的 JSON 响应',
            category: 'invalid_response',
            code: 'IFLYTEK_RESPONSE_JSON_INVALID',
            retryable: false,
          }),
        )
      }
    })
  })

export class IflytekWebApiTtsProvider implements TtsProvider {
  readonly adapterKey = 'iflytek-webapi'
  readonly providerCode: string
  private readonly baseUrl: string
  private readonly credentials: IflytekCredentials
  private readonly timeoutMs: number
  private readonly now: () => Date
  private readonly transport: IflytekTransport

  constructor(input: {
    providerCode: string
    baseUrl: string
    credentials: string | IflytekCredentials
    timeoutMs?: number
    now?: () => Date
    transport?: IflytekTransport
  }) {
    this.providerCode = input.providerCode
    this.baseUrl = assertIflytekBaseUrl(input.baseUrl)
    this.credentials =
      typeof input.credentials === 'string'
        ? parseIflytekCredentials(input.credentials)
        : iflytekCredentialsSchema.parse(input.credentials)
    this.timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.now = input.now ?? (() => new Date())
    this.transport = input.transport ?? exchangeIflytekWebSocket
  }

  async synthesize(
    request: TtsSynthesisRequest,
    options?: { signal?: AbortSignal },
  ): Promise<TtsSynthesisResult> {
    if (request.language !== 'en') {
      throw new TtsProviderError({
        message: '讯飞 TTS Adapter 当前只接受英文内容',
        category: 'invalid_request',
        code: 'IFLYTEK_LANGUAGE_UNSUPPORTED',
        retryable: false,
      })
    }
    const text = normalizeTtsSourceText(request.text)
    const authorization = buildIflytekAuthorization({
      baseUrl: this.baseUrl,
      credentials: this.credentials,
      now: this.now(),
    })
    const payload = buildIflytekRequestPayload({
      appId: this.credentials.appId,
      text,
      voiceCode: request.voiceCode,
    })
    const startedAt = new Date()
    try {
      const frames = await this.transport({
        ...authorization,
        payload,
        timeoutMs: this.timeoutMs,
        signal: options?.signal,
      })
      const parsed = parseIflytekFrames(frames)
      const completedAt = new Date()
      return {
        bytes: parsed.bytes,
        mimeType: 'audio/mpeg',
        durationMs: parsed.durationMs,
        providerRequestId: parsed.providerRequestId,
        startedAt: startedAt.toISOString(),
        completedAt: completedAt.toISOString(),
        latencyMs: Math.max(0, completedAt.getTime() - startedAt.getTime()),
        usage: {
          inputCharacters: [...text].length,
          inputBytes: Buffer.byteLength(text, 'utf8'),
          providerReportedTextBytes: parsed.providerReportedTextBytes,
        },
      }
    } catch (error) {
      if (error instanceof TtsProviderError) throw error
      throw new TtsProviderError({
        message: '讯飞 TTS 调用发生未知错误',
        category: 'unknown',
        code: 'IFLYTEK_UNKNOWN',
        retryable: false,
      })
    }
  }
}

export const probeIflytekConnection: TtsConnectionProbe = async (input) => {
  if (input.adapterKey !== 'iflytek-webapi') {
    return input.adapterKey === 'fake'
      ? { status: 'passed', latencyMs: 0 }
      : { status: 'failed', errorCode: 'ADAPTER_NOT_IMPLEMENTED' }
  }
  if (input.voices.length === 0) {
    return { status: 'failed', errorCode: 'IFLYTEK_VOICE_REQUIRED' }
  }
  const startedAt = Date.now()
  try {
    const provider = new IflytekWebApiTtsProvider({
      providerCode: 'iflytek-connection-check',
      baseUrl: input.baseUrl,
      credentials: input.credentials,
      timeoutMs: 10_000,
    })
    for (const [index, voice] of input.voices.entries()) {
      await provider.synthesize({
        requestId: `iflytek-connection-check-${index + 1}`,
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
