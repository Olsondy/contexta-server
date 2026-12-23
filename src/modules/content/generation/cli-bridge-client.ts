import 'server-only'

import { z } from 'zod'
import { isPrivateNetworkHost } from '@/lib/private-network'
import { ProviderGenerationError } from './adapter'
import { isProviderUnreachableError } from './provider-reachability'
import {
  type SubscriptionVendor,
  subscriptionVendorSchema,
  subscriptionVendors,
} from './subscription-vendors'
import { isThinkingLevel, type ThinkingMode, thinkingLevels } from './thinking-modes'

export const cliBridgeMetadataSchema = z.strictObject({
  engine: subscriptionVendorSchema,
  cliVersion: z.string().min(1).nullable(),
  authMode: z.enum(['api-key', 'cli-login']),
  upstreamIdentity: z.string().min(1),
})

const healthSchema = cliBridgeMetadataSchema.extend({
  readiness: z.enum(['ready', 'cli_unavailable', 'not_logged_in', 'upstream_refused']),
  mode: z.enum(['exec', 'acp', 'print', 'app-server']).optional(),
  /** Absent on Bridges built before thinking levels and on engines without them. */
  thinkingLevels: z.array(z.enum(thinkingLevels)).optional(),
})

const modelsSchema = z.strictObject({
  models: z.array(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/u)).min(1),
})

// A Bridge returns fields added in contract version 2 only to callers that ask for them. Bridges
// built before it ignore the request header and send none back.
const CONTRACT_VERSION_HEADER = 'contexta-bridge-version'
const CONTRACT_VERSION = '2'

export type CliBridgeMetadata = z.infer<typeof cliBridgeMetadataSchema>

export function cliBridgeBaseUrl(value: string): string {
  const url = new URL(value)
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !isPrivateNetworkHost(url.hostname) ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new Error('订阅服务地址须为本机或私网的 HTTP(S) 地址')
  }
  return url.origin
}

const failureMessages = {
  CLI_BRIDGE_UNREACHABLE: '无法连接订阅服务，请检查地址和服务状态',
  CLI_BRIDGE_INVALID_RESPONSE: '无法识别订阅服务的连接检查结果',
  CLI_BRIDGE_CLI_UNAVAILABLE: '订阅服务无法启动，请检查服务状态',
  CLI_BRIDGE_NOT_LOGGED_IN: '订阅账号尚未登录',
  CLI_BRIDGE_UPSTREAM_REFUSED: '订阅供应商拒绝了账号访问',
  CLI_BRIDGE_TOKEN_INVALID: '访问令牌无效，请检查令牌是否与服务匹配',
} as const

type FailureCode = keyof typeof failureMessages

function failed(code: FailureCode) {
  return { status: 'failed' as const, errorCode: code, errorMessage: failureMessages[code] }
}

export async function inspectCliBridge(
  connection: { baseUrl: string; apiKey: string },
  fetcher: typeof fetch = fetch,
  expectedVendor?: SubscriptionVendor,
) {
  const origin = cliBridgeBaseUrl(connection.baseUrl)
  const init = {
    headers: {
      authorization: `Bearer ${connection.apiKey}`,
      [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION,
    },
    signal: AbortSignal.timeout(30_000),
    cache: 'no-store',
    redirect: 'error',
  } as const
  try {
    const response = await fetcher(`${origin}/health`, init)
    if (response.status === 401) return failed('CLI_BRIDGE_TOKEN_INVALID')
    if (response.status === 403) return failed('CLI_BRIDGE_UPSTREAM_REFUSED')
    const health = healthSchema.safeParse(await response.json().catch(() => null))
    if (!health.success) return failed('CLI_BRIDGE_INVALID_RESPONSE')
    if (expectedVendor && health.data.engine !== expectedVendor) {
      return {
        status: 'failed' as const,
        errorCode: 'CLI_BRIDGE_VENDOR_MISMATCH',
        errorMessage: `所选供应商为 ${subscriptionVendors[expectedVendor].name}，此地址连接的是 ${subscriptionVendors[health.data.engine].name}。请核对服务地址。`,
      }
    }
    if (health.data.readiness === 'cli_unavailable') return failed('CLI_BRIDGE_CLI_UNAVAILABLE')
    if (health.data.readiness === 'not_logged_in') return failed('CLI_BRIDGE_NOT_LOGGED_IN')
    if (health.data.readiness === 'upstream_refused') return failed('CLI_BRIDGE_UPSTREAM_REFUSED')
    if (!response.ok || !health.data.cliVersion) return failed('CLI_BRIDGE_INVALID_RESPONSE')
    const catalog = await fetcher(`${origin}/v1/models`, init)
    if (catalog.status === 401) return failed('CLI_BRIDGE_TOKEN_INVALID')
    if (catalog.status === 403) return failed('CLI_BRIDGE_UPSTREAM_REFUSED')
    const models = modelsSchema.safeParse(await catalog.json().catch(() => null))
    if (!catalog.ok || !models.success) return failed('CLI_BRIDGE_INVALID_RESPONSE')
    const { readiness: _readiness, mode: _mode, thinkingLevels = [], ...metadata } = health.data
    return {
      status: 'passed' as const,
      metadata,
      modelIds: [...new Set(models.data.models)],
      thinkingLevels,
    }
  } catch {
    return failed('CLI_BRIDGE_UNREACHABLE')
  }
}

const tokenCountSchema = z.int().nonnegative().nullable()

export const cliBridgeGenerateResponseSchema = z.strictObject({
  text: z.string().regex(/\S/u),
  usage: z.strictObject({
    inputTokens: tokenCountSchema,
    outputTokens: tokenCountSchema,
    cacheReadTokens: tokenCountSchema,
    reasoningTokens: tokenCountSchema.optional(),
  }),
  trace: cliBridgeMetadataSchema.extend({
    cliVersion: z.string().min(1),
    promptWrappingVersion: z
      .enum(['cli-prompt-wrap.codex.v1', 'cli-prompt-wrap.agy.v1'])
      .nullable(),
  }),
})

const bridgeErrorSchema = z.object({ code: z.string(), message: z.string() })

type BridgeRequest = {
  baseUrl: string
  apiKey: string
  model: string
  system: string
  prompt: string
  thinkingMode: ThinkingMode
  timeoutMs: number
  signal?: AbortSignal
}

export async function generateThroughCliBridge(request: BridgeRequest, fetcher: typeof fetch) {
  let origin: string
  try {
    origin = cliBridgeBaseUrl(request.baseUrl)
  } catch {
    throw generationError('rejected')
  }

  if (request.signal?.aborted) throw generationError('cancelled')
  if (request.timeoutMs < 1) throw generationError('timeout')
  const deadline = AbortSignal.timeout(request.timeoutMs)
  const signal = request.signal ? AbortSignal.any([request.signal, deadline]) : deadline
  let response: Response | undefined
  let raw: unknown
  try {
    response = await fetcher(`${origin}/v1/generate`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${request.apiKey}`,
        'content-type': 'application/json',
        [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION,
      },
      body: JSON.stringify({
        model: request.model,
        system: request.system,
        prompt: request.prompt,
        thinkingMode: request.thinkingMode,
        timeoutMs: request.timeoutMs,
      }),
      signal,
      cache: 'no-store',
      redirect: 'error',
    })
    raw = await response.json()
  } catch (error) {
    if (request.signal?.aborted) throw generationError('cancelled')
    if (deadline.aborted) throw generationError('timeout')
    // A Bridge that is down spent nothing, so the Worker defers the Run instead of using an attempt.
    if (isProviderUnreachableError(error)) throw generationError('unavailable', true)
    if (!(error instanceof SyntaxError)) throw generationError('unavailable')
  }

  if (!response) throw generationError('unavailable')
  if (!response.ok) {
    const code = bridgeErrorSchema.safeParse(raw).data?.code
    if (response.status === 504 || response.status === 408) throw generationError('timeout')
    if (response.status === 429) throw generationError('rate_limited')
    if (
      response.status === 400 &&
      isThinkingLevel(request.thinkingMode) &&
      (code === 'UNSUPPORTED_THINKING_LEVEL' || !response.headers.has(CONTRACT_VERSION_HEADER))
    )
      throw generationError('thinking_unsupported')
    if (code === 'NOT_LOGGED_IN' || (response.status >= 400 && response.status < 500))
      throw generationError('rejected')
    if (code === 'UPSTREAM_FAILED') throw generationError('invalid_response')
    throw generationError('unavailable')
  }
  const result = cliBridgeGenerateResponseSchema.safeParse(raw)
  if (!result.success) throw generationError('invalid_response')
  return result.data
}

const generationFailures = {
  thinking_unsupported: {
    category: 'rejected',
    message:
      'CLI Bridge does not support the selected thinking level; upgrade it or use the default',
    retryable: false,
  },
  cancelled: { category: 'cancelled', message: 'CLI Bridge call was cancelled', retryable: false },
  timeout: { category: 'timeout', message: 'CLI Bridge call timed out', retryable: true },
  rate_limited: {
    category: 'rate_limited',
    message: 'CLI Bridge upstream rate limited the call',
    retryable: true,
  },
  rejected: {
    category: 'rejected',
    message: 'CLI Bridge rejected the request or credentials',
    retryable: false,
  },
  invalid_response: {
    category: 'invalid_response',
    message: 'CLI Bridge returned an invalid response',
    retryable: false,
  },
  unavailable: {
    category: 'unavailable',
    message: 'CLI Bridge or its CLI is unavailable',
    retryable: true,
  },
} as const

function generationError(failure: keyof typeof generationFailures, unreachable = false) {
  return new ProviderGenerationError({ ...generationFailures[failure], unreachable })
}
