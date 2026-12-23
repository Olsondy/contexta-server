import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  type generationModelVersions,
  type generationPriceCatalogVersions,
  generationProviderCalls,
} from '@/db/schema'
import {
  markConversationTraceIncomplete,
  markConversationTurnTraceIncomplete,
  recordConversationTraceProviderFailure,
  recordConversationTraceProviderRequest,
  recordConversationTraceProviderResponse,
  recordConversationTraceToolCall,
  recordConversationTraceToolResult,
} from '@/modules/content/generation/conversation-trace'
import type { GovernanceEnvironment } from '@/modules/content/generation/governance-contracts'
import { decryptProviderApiKey } from '@/modules/content/generation/provider-secret'
import type { SchemeDesignAgentProvider } from '@/modules/content/generation/scheme-chat-contracts'
import {
  AnthropicSchemeAgentProvider,
  MockSchemeAgentProvider,
  OpenAiCompatibleSchemeAgentProvider,
  OpenAiResponsesSchemeAgentProvider,
  type SchemeAgentProviderConfig,
  type SchemeProviderInvocation,
  type SchemeProviderInvocationObserver,
} from '@/modules/content/generation/scheme-chat-provider'
import {
  type FrozenSchemeTurnModel,
  resolveExplicitSchemeTurnModel,
} from '@/modules/content/generation/scheme-turn-model-service'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import { ContentServiceError } from '@/modules/content/service'

type ObserverContext = {
  rootCallId: string
  kind: 'initial' | 'repair' | 'fallback'
  parentCallId: string | null
  fallbackOfCallId: string | null
  startedAt: Date
  inputHash: string
  renderedPromptHash: string
  promptBundleVersionId: string
  promptVersionId: string
  systemPolicyVersion: string
  expectedSchemaVersion: string
  requestCallIds: Map<string, string>
  requestStartedAt: Map<string, Date>
  requestTimings: Map<string, { responseHeadersMs?: number; firstContentMs?: number }>
  providerCallIds: string[]
  costs: Array<number | null>
}

type FallbackState = { lastFailedCallId: string | null }

class TracePersistenceError extends Error {
  readonly tracePersistenceFailed = true
}

function asObserverContext(value: unknown): ObserverContext {
  return value as ObserverContext
}

function providerApiKey(encryptedApiKey: string): string {
  try {
    return decryptProviderApiKey(encryptedApiKey)
  } catch {
    throw new ContentServiceError('模型供应商 API 密钥当前无法使用', 'INVALID_STATE')
  }
}

export function actualCostMicros(
  request: SchemeProviderInvocation['requests'][number],
  price: typeof generationPriceCatalogVersions.$inferSelect | null,
  model: typeof generationModelVersions.$inferSelect,
): number | null {
  if (
    price === null ||
    request.inputTokens === null ||
    request.outputTokens === null ||
    price.inputCostMicros === null ||
    price.outputCostMicros === null
  ) {
    return null
  }
  if (model.capabilities.cacheReadTokens && request.cacheReadTokens === null) return null
  if (model.capabilities.cacheWriteTokens && request.cacheWriteTokens === null) return null
  const cacheRead = request.cacheReadTokens ?? 0
  const cacheWrite = request.cacheWriteTokens ?? 0
  const uncachedInput = Math.max(0, request.inputTokens - cacheRead - cacheWrite)
  if (cacheRead > 0 && price.cacheReadCostMicros === null) return null
  if (cacheWrite > 0 && price.cacheWriteCostMicros === null) return null
  return Math.ceil(
    (uncachedInput * price.inputCostMicros +
      request.outputTokens * price.outputCostMicros +
      cacheRead * (price.cacheReadCostMicros ?? 0) +
      cacheWrite * (price.cacheWriteCostMicros ?? 0)) /
      price.unitTokens,
  )
}

function safeProviderError(error: unknown): { category: string; code: string; message: string } {
  if (error instanceof DOMException && error.name === 'AbortError') {
    return {
      category: 'cancelled',
      code: 'REQUEST_ABORTED',
      message: '调用被上游取消，结果状态未知',
    }
  }
  const record = error && typeof error === 'object' ? (error as Record<string, unknown>) : {}
  const status = Number(record.statusCode ?? record.status ?? 0)
  if (status === 429)
    return { category: 'rate_limit', code: 'PROVIDER_RATE_LIMIT', message: 'Provider 限流' }
  if (status >= 500)
    return {
      category: 'provider_unavailable',
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Provider 暂时不可用',
    }
  if (error instanceof TypeError)
    return {
      category: 'provider_unavailable',
      code: 'NETWORK_ERROR',
      message: 'Provider 网络连接失败',
    }
  if (/timeout|timed out/iu.test(error instanceof Error ? error.message : '')) {
    return { category: 'timeout', code: 'PROVIDER_TIMEOUT', message: 'Provider 调用超时' }
  }
  return {
    category: 'unknown',
    code: 'PROVIDER_ERROR',
    message: 'Provider 调用失败，原始响应未保存',
  }
}

export function createSchemeProviderInvocationObserver(
  frozen: FrozenSchemeTurnModel,
  context: { conversationId: string; turnId: string; environment: GovernanceEnvironment },
  fallbackState: FallbackState,
): SchemeProviderInvocationObserver {
  const hasPersistentTurn = z.uuid().safeParse(context.turnId).success
  return {
    async start(input) {
      const rootCallId = randomUUID()
      const compiled = input.input.compiledRequest
      const promptVersionId = compiled?.provenance.promptVersionId ?? frozen.prompt.versionId
      const inputHash = input.inputHash ?? compiled?.inputHash ?? stableGenerationHash(input.input)
      const renderedPromptHash =
        input.renderedPromptHash ??
        compiled?.renderedPromptHash ??
        stableGenerationHash({
          agentConfigurationHash: frozen.prompt.configurationHash,
          input: input.input,
        })
      const startedAt = new Date()
      const callKind =
        input.kind === 'repair' ? 'repair' : fallbackState.lastFailedCallId ? 'fallback' : 'initial'
      const parentCallId = input.parentProviderCallIds.at(-1) ?? null
      const fallbackOfCallId = callKind === 'fallback' ? fallbackState.lastFailedCallId : null
      return {
        rootCallId,
        kind: callKind,
        parentCallId,
        fallbackOfCallId,
        startedAt,
        inputHash,
        renderedPromptHash,
        promptBundleVersionId: promptVersionId,
        promptVersionId: `${promptVersionId}:interaction-${input.kind === 'repair' ? 'repair' : 'task'}`,
        systemPolicyVersion:
          compiled?.provenance.platformPolicy.version ?? frozen.prompt.systemPolicyVersion,
        expectedSchemaVersion: compiled?.responseSchemaVersion ?? frozen.prompt.outputSchemaVersion,
        requestCallIds: new Map<string, string>(),
        requestStartedAt: new Map<string, Date>(),
        requestTimings: new Map(),
        providerCallIds: [],
        costs: [],
      } satisfies ObserverContext
    },
    async requestStarted(rawContext, request) {
      const observer = asObserverContext(rawContext)
      const providerCallId = request.attempt === 1 ? observer.rootCallId : randomUUID()
      const startedAt = new Date()
      const previousCallId = observer.providerCallIds.at(-1) ?? observer.parentCallId
      observer.requestCallIds.set(request.sdkCallId, providerCallId)
      observer.requestStartedAt.set(request.sdkCallId, startedAt)
      observer.providerCallIds.push(providerCallId)
      const providerCall = {
        id: providerCallId,
        sourceType: 'scheme_turn',
        sourceId: `${context.conversationId}:${context.turnId}`,
        conversationId: context.conversationId,
        turnId: context.turnId,
        operation: 'scheme_chat',
        callKind: request.attempt === 1 ? observer.kind : 'tool_loop',
        attempt: request.attempt,
        parentCallId: request.attempt === 1 ? observer.parentCallId : previousCallId,
        fallbackOfCallId: observer.fallbackOfCallId,
        provider: frozen.provider.code,
        model: request.model,
        providerVersionId: frozen.provider.id,
        modelVersionId: frozen.model.id,
        routingPolicyVersionId: null,
        governedPromptBundleVersionId: null,
        priceCatalogVersionId: frozen.price?.id ?? null,
        systemPolicyVersion: observer.systemPolicyVersion,
        promptVersionId: observer.promptVersionId,
        promptBundleVersionId: observer.promptBundleVersionId,
        renderedPromptHash: observer.renderedPromptHash,
        expectedSchemaVersion: observer.expectedSchemaVersion,
        metadata: {
          environment: context.environment,
          explicitModelSelectionHash: stableGenerationHash(frozen.selection),
        },
        startedAt,
      } satisfies typeof generationProviderCalls.$inferInsert
      if (hasPersistentTurn) {
        await recordConversationTraceProviderRequest({
          turnTraceId: context.turnId,
          callKey: `provider:${request.sdkCallId}`,
          kind: observer.kind === 'repair' ? 'repair' : 'assistant_generation',
          title: observer.kind === 'repair' ? '模型修复请求' : `Assistant Step ${request.attempt}`,
          summary: request.attempt === 1 ? '模型正在处理本轮请求' : '模型继续处理工具结果',
          request: request.snapshot ?? {
            inputHash: observer.inputHash,
            renderedPromptHash: observer.renderedPromptHash,
          },
          providerCall,
        })
      } else {
        await db.insert(generationProviderCalls).values(providerCall)
      }
    },
    async requestCompleted(rawContext, request) {
      const observer = asObserverContext(rawContext)
      const providerCallId = observer.requestCallIds.get(request.sdkCallId)
      const startedAt = observer.requestStartedAt.get(request.sdkCallId)
      if (!providerCallId || !startedAt) {
        throw new Error('Provider request completion does not match a started call')
      }
      const cost = actualCostMicros(request, frozen.price, frozen.model)
      const completedAt = new Date()
      const timing = observer.requestTimings.get(request.sdkCallId)
      const technical = {
        status: 'succeeded',
        supplierRequestId: request.supplierRequestId,
        model: request.model,
        inputTokens: request.inputTokens,
        outputTokens: request.outputTokens,
        cacheReadTokens: request.cacheReadTokens,
        cacheWriteTokens: request.cacheWriteTokens,
        reasoningTokens: request.reasoningTokens,
        costMicros: cost,
        costCurrency: frozen.price?.currency ?? null,
        costSource: cost === null ? 'unknown' : 'estimated',
        latencyMs: Math.max(0, Math.round(request.latencyMs)),
        responseHeadersMs: timing?.responseHeadersMs ?? null,
        firstContentMs: timing?.firstContentMs ?? null,
        finishReason: request.finishReason,
        completedAt,
      } as const
      if (hasPersistentTurn) {
        try {
          await recordConversationTraceProviderResponse({
            providerCallId,
            response: request.snapshot ?? { finishReason: request.finishReason },
            summary:
              request.finishReason === 'tool-calls' ? '模型请求调用受控工具' : '模型返回了本步结果',
            technical,
          })
        } catch {
          await markConversationTraceIncomplete({
            providerCallId,
            summary: '模型响应已返回，但轨迹保存不完整',
          })
          throw new TracePersistenceError('Conversation trace response persistence failed')
        }
      } else {
        await db
          .update(generationProviderCalls)
          .set(technical)
          .where(
            and(
              eq(generationProviderCalls.id, providerCallId),
              eq(generationProviderCalls.status, 'running'),
            ),
          )
      }
      observer.costs.push(cost)
    },
    async requestTiming(rawContext, timing) {
      const observer = asObserverContext(rawContext)
      const { sdkCallId, ...arrived } = timing
      observer.requestTimings.set(sdkCallId, {
        ...observer.requestTimings.get(sdkCallId),
        ...arrived,
      })
    },
    async toolStarted(rawContext, event) {
      if (!hasPersistentTurn) return
      try {
        await recordConversationTraceToolCall({
          turnTraceId: context.turnId,
          callId: `${asObserverContext(rawContext).rootCallId}:${event.callId}`,
          toolName: event.toolName,
          toolInput: event.input,
        })
      } catch {
        await markConversationTurnTraceIncomplete(context.turnId)
        throw new TracePersistenceError('Conversation trace tool request persistence failed')
      }
    },
    async toolCompleted(rawContext, event) {
      if (!hasPersistentTurn) return
      try {
        await recordConversationTraceToolResult({
          turnTraceId: context.turnId,
          callId: `${asObserverContext(rawContext).rootCallId}:${event.callId}`,
          toolName: event.toolName,
          toolOutput: event.output,
          failed: event.failed,
        })
      } catch {
        await markConversationTurnTraceIncomplete(context.turnId)
        throw new TracePersistenceError('Conversation trace tool response persistence failed')
      }
    },
    async complete(rawContext, _invocation) {
      const observer = asObserverContext(rawContext)
      const aggregateCost = observer.costs.some((cost) => cost === null)
        ? null
        : observer.costs.reduce<number>((sum, cost) => sum + (cost ?? 0), 0)
      return { providerCallIds: observer.providerCallIds, costMicros: aggregateCost }
    },
    async fail(rawContext, error) {
      if (error instanceof TracePersistenceError) return
      const observer = asObserverContext(rawContext)
      const safe = safeProviderError(error)
      const errorRecord =
        error && typeof error === 'object' ? (error as Record<string, unknown>) : {}
      const hasProviderStatus = Number(errorRecord.statusCode ?? errorRecord.status ?? 0) > 0
      fallbackState.lastFailedCallId = observer.rootCallId
      const activeCallId = observer.providerCallIds.at(-1)
      if (activeCallId) {
        const activeSdkCallId = [...observer.requestCallIds].find(
          ([, providerCallId]) => providerCallId === activeCallId,
        )?.[0]
        const timing = activeSdkCallId ? observer.requestTimings.get(activeSdkCallId) : undefined
        const technical = {
          status: hasProviderStatus ? 'failed' : 'unknown',
          responseHeadersMs: timing?.responseHeadersMs ?? null,
          firstContentMs: timing?.firstContentMs ?? null,
          errorCategory: safe.category,
          errorCode: safe.code,
          errorMessage: safe.message,
          errorRetryable: ['timeout', 'rate_limit', 'provider_unavailable'].includes(safe.category),
          completedAt: new Date(),
        } as const
        if (hasPersistentTurn) {
          await recordConversationTraceProviderFailure({
            providerCallId: activeCallId,
            response: { error: safe },
            summary: safe.message,
            technical,
          })
        } else {
          await db
            .update(generationProviderCalls)
            .set(technical)
            .where(
              and(
                eq(generationProviderCalls.id, activeCallId),
                eq(generationProviderCalls.status, 'running'),
              ),
            )
        }
      }
    },
  }
}

function providerFor(
  frozen: FrozenSchemeTurnModel,
  observer: SchemeProviderInvocationObserver,
): SchemeDesignAgentProvider {
  const secret = providerApiKey(frozen.provider.encryptedApiKey)
  const config: SchemeAgentProviderConfig = {
    baseUrl: frozen.provider.baseUrl,
    apiKey: secret,
    model: frozen.model.supplierModelId,
    providerName: frozen.provider.code,
    timeoutMs: frozen.selection.timeoutMs,
    maxToolRounds: Math.min(4, Math.max(0, frozen.selection.maxRequests - 1)),
    maxRequests: frozen.selection.maxRequests,
    maxOutputTokens: frozen.selection.maxOutputTokens,
    ...(frozen.selection.temperatureBasisPoints !== null
      ? { temperature: frozen.selection.temperatureBasisPoints / 10_000 }
      : {}),
    promptGovernance: {
      systemPolicyVersion: frozen.prompt.systemPolicyVersion,
      taskPromptVersion: `${frozen.prompt.versionId}:task`,
      repairPromptVersion: `${frozen.prompt.versionId}:repair`,
      outputSchemaVersion: frozen.prompt.outputSchemaVersion,
      promptBundleVersionId: frozen.prompt.versionId,
      taskPromptTemplate: frozen.prompt.taskPromptTemplate,
      repairPromptTemplate: frozen.prompt.repairPromptTemplate,
      variableAllowlist: frozen.prompt.variableAllowlist,
      repairVariableAllowlist: frozen.prompt.repairVariableAllowlist,
    },
  }
  if (frozen.provider.protocol === 'anthropic') {
    return new AnthropicSchemeAgentProvider(config, fetch, undefined, observer)
  }
  if (frozen.provider.protocol === 'openai-responses') {
    return new OpenAiResponsesSchemeAgentProvider(config, fetch, undefined, observer)
  }
  if (frozen.provider.protocol === 'openai-compatible') {
    return new OpenAiCompatibleSchemeAgentProvider(config, fetch, undefined, observer)
  }
  throw new ContentServiceError('Mock Provider 不能作为受治理真实方案 Chat 路由', 'INVALID_STATE')
}

export function fallbackCategory(
  error: unknown,
): 'timeout' | 'rate_limit' | 'provider_unavailable' | null {
  if (error instanceof z.ZodError || error instanceof ContentServiceError) return null
  const safe = safeProviderError(error)
  return ['timeout', 'rate_limit', 'provider_unavailable'].includes(safe.category)
    ? (safe.category as 'timeout' | 'rate_limit' | 'provider_unavailable')
    : null
}

export async function createSelectedSchemeAgentProvider(input: {
  environment: GovernanceEnvironment
  conversationId: string
  turnId: string
  modelVersionId: string
  /** The Turn's message, so a Turn that resumes a paused Objective runs under its configuration. */
  text?: string
}): Promise<{
  provider: SchemeDesignAgentProvider
  modelSelection: FrozenSchemeTurnModel['selection']
}> {
  const frozen = await resolveExplicitSchemeTurnModel({
    environment: input.environment,
    conversationId: input.conversationId,
    modelVersionId: input.modelVersionId,
    text: input.text,
  })
  if (frozen.provider.protocol === 'mock') {
    return { provider: new MockSchemeAgentProvider(), modelSelection: frozen.selection }
  }
  const fallbackState: FallbackState = { lastFailedCallId: null }
  return {
    provider: providerFor(
      frozen,
      createSchemeProviderInvocationObserver(frozen, input, fallbackState),
    ),
    modelSelection: frozen.selection,
  }
}
