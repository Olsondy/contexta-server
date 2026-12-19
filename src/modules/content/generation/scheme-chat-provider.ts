import { type ModelMessage, stepCountIs, streamText, tool } from 'ai'
import { z } from 'zod'
import { agentTurnModelOutputSchema } from '@/modules/content/generation/agent-turn-prompt'
import { createGovernedLanguageModel } from '@/modules/content/generation/llm-model'
import {
  contentOperationsFactLabel,
  presentContentOperationsFact,
  presentGenerationTaskStatus,
} from '@/modules/content/generation/operator-presentation'
import {
  type SchemeAgentToolActivity,
  type SchemeAgentToolExecutor,
  type SchemeAgentToolName,
  type SchemeAgentTrace,
  type SchemeDesignAgentProvider,
  type SchemeDesignAgentProviderInput,
  type SchemeDesignAgentProviderResult,
  schemeAgentAnalysisSchema,
  schemeAgentTraceSchema,
  schemeIntentFactsSchema,
} from '@/modules/content/generation/scheme-chat-contracts'

export type {
  SchemeAgentProvider,
  SchemeAgentProviderInput,
  SchemeAgentProviderResult,
  SchemeAgentToolActivity,
  SchemeAgentToolExecutor,
  SchemeAgentToolName,
  SchemeAgentTrace,
  SchemeAgentTurnTrace,
  SchemeDesignAgentProvider,
  SchemeDesignAgentProviderInput,
  SchemeDesignAgentProviderResult,
} from '@/modules/content/generation/scheme-chat-contracts'

export const SCHEME_AGENT_SYSTEM_POLICY_VERSION = 'scheme-agent-system-policy.v4'
export const SCHEME_AGENT_SYSTEM_POLICY_SAFETY_SUMMARY =
  '限制为受控方案设计；禁止密钥、发布、任意工具、官方内容与隐藏推理输出。'
const SCHEME_AGENT_TASK_PROMPT_VERSION = 'scheme-agent-intent.v2'
const SCHEME_AGENT_REPAIR_PROMPT_VERSION = 'scheme-agent-analysis-repair.v1'
const SCHEME_AGENT_ANALYSIS_SCHEMA_VERSION = 'scheme-agent-analysis.v2'

type SchemeAgentProtocol = 'openai-compatible' | 'openai-responses' | 'anthropic'

export type SchemeAgentProviderConfig = {
  baseUrl: string
  apiKey: string
  model: string
  providerName: string
  timeoutMs: number
  maxToolRounds: number
  maxRequests?: number
  maxOutputTokens?: number
  temperature?: number
  promptGovernance?: {
    systemPolicyVersion: string
    taskPromptVersion: string
    repairPromptVersion: string
    outputSchemaVersion: string
    promptBundleVersionId: string
    taskPromptTemplate: string
    repairPromptTemplate: string
    variableAllowlist: string[]
    repairVariableAllowlist: string[]
  }
}

export type SchemeProviderInvocation = {
  provider: string
  model: string
  requests: Array<{
    supplierRequestId: string | null
    model: string
    inputTokens: number | null
    outputTokens: number | null
    cacheReadTokens: number | null
    cacheWriteTokens: number | null
    finishReason: string | null
  }>
  inputTokens: number | null
  outputTokens: number | null
  latencyMs: number
}

export type SchemeProviderInvocationObserver = {
  start(input: {
    kind: 'initial' | 'repair'
    input: SchemeDesignAgentProviderInput
    parentProviderCallIds: string[]
    inputHash?: string
    renderedPromptHash?: string
  }): Promise<unknown>
  requestStarted(
    context: unknown,
    request: { sdkCallId: string; model: string; attempt: number; snapshot?: unknown },
  ): Promise<void>
  requestCompleted(
    context: unknown,
    request: {
      sdkCallId: string
      supplierRequestId: string | null
      model: string
      inputTokens: number | null
      outputTokens: number | null
      cacheReadTokens: number | null
      cacheWriteTokens: number | null
      finishReason: string | null
      latencyMs: number
      snapshot?: unknown
    },
  ): Promise<void>
  /** Reports when a request's response headers or first content chunk arrive, in ms from its start. */
  requestTiming?(
    context: unknown,
    timing: { sdkCallId: string; responseHeadersMs?: number; firstContentMs?: number },
  ): Promise<void>
  toolStarted?(
    context: unknown,
    event: { callId: string; toolName: string; input: unknown },
  ): Promise<void>
  toolCompleted?(
    context: unknown,
    event: { callId: string; toolName: string; output: unknown; failed: boolean },
  ): Promise<void>
  complete(
    context: unknown,
    invocation: SchemeProviderInvocation,
  ): Promise<{ providerCallIds: string[]; costMicros: number | null }>
  fail(context: unknown, error: unknown): Promise<void>
}

type ProviderInvocation = {
  text: string
  provider: string
  model: string
  requestIds: string[]
  inputTokens: number | null
  outputTokens: number | null
  requests: SchemeProviderInvocation['requests']
  latencyMs: number
}

const emptyToolInputSchema = z.strictObject({})
const factsToolInputSchema = z.strictObject({ facts: schemeIntentFactsSchema })
const queryToolInputSchema = z.strictObject({
  query: z.string().trim().min(1).max(500).optional(),
  targetId: z.uuid().optional(),
})

const toolDescriptions: Record<SchemeAgentToolName, string> = {
  get_content_standard: '读取当前可用内容标准及其必需和可选内容模块。',
  list_content_capabilities: '列出当前代码中已注册、可由方案启用的内容能力。',
  get_scheme_context: '读取当前方案及会话中已经确认的业务事实；新建方案时可能为空。',
  validate_scheme_draft: '按固定 Schema 和业务规则校验方案事实，不写数据库。',
  create_scheme_proposal:
    '仅在事实完整且校验通过后创建等待人工确认的方案 Proposal；不会批准或激活。',
  get_wordbook_summary: '按名称、编码或 ID 查询一个词本的受控摘要。',
  get_content_statistics: '按当前授权范围统计词条与 Revision 状态数量。',
  get_task_summary: '按名称、ID 或自然语言引用查询生成任务状态摘要。',
}

const toolInputSchemas: Record<SchemeAgentToolName, z.ZodType> = {
  get_content_standard: emptyToolInputSchema,
  list_content_capabilities: emptyToolInputSchema,
  get_scheme_context: emptyToolInputSchema,
  validate_scheme_draft: factsToolInputSchema,
  create_scheme_proposal: factsToolInputSchema,
  get_wordbook_summary: queryToolInputSchema,
  get_content_statistics: queryToolInputSchema,
  get_task_summary: queryToolInputSchema,
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, stableValue(item)]),
  )
}

async function sha256(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(stableValue(value)))
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function publicModelContent(content: readonly unknown[]): unknown[] {
  return content.filter((part) => {
    if (!part || typeof part !== 'object' || !('type' in part)) return true
    const type = String(part.type)
    return type !== 'reasoning' && type !== 'reasoning-file'
  })
}

function isTracePersistenceError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'tracePersistenceFailed' in error &&
      error.tracePersistenceFailed === true,
  )
}

async function traceFor(
  input: SchemeDesignAgentProviderInput,
  result: {
    provider: string
    model: string
    requestIds: string[]
    inputTokens: number | null
    outputTokens: number | null
    costMicros: number | null
    latencyMs: number
    repairPromptVersion?: string
    providerCallIds?: string[]
    promptGovernance?: SchemeAgentProviderConfig['promptGovernance']
  },
): Promise<SchemeAgentTrace> {
  return schemeAgentTraceSchema.parse({
    schemaVersion: 'scheme-agent-trace.v1',
    provider: result.provider,
    model: result.model,
    requestIds: result.requestIds,
    ...(result.providerCallIds?.length ? { providerCallIds: result.providerCallIds } : {}),
    systemPolicyVersion:
      input.compiledRequest?.provenance.platformPolicy.version ??
      result.promptGovernance?.systemPolicyVersion ??
      SCHEME_AGENT_SYSTEM_POLICY_VERSION,
    taskPromptVersion: input.compiledRequest
      ? `${input.compiledRequest.provenance.promptVersionId}:interaction-task`
      : (result.promptGovernance?.taskPromptVersion ?? SCHEME_AGENT_TASK_PROMPT_VERSION),
    ...(result.repairPromptVersion
      ? {
          repairPromptVersion: input.compiledRequest
            ? `${input.compiledRequest.provenance.promptVersionId}:interaction-repair`
            : (result.promptGovernance?.repairPromptVersion ?? result.repairPromptVersion),
        }
      : {}),
    outputSchemaVersion:
      input.compiledRequest?.responseSchemaVersion ??
      result.promptGovernance?.outputSchemaVersion ??
      SCHEME_AGENT_ANALYSIS_SCHEMA_VERSION,
    inputHash: await sha256(input),
    renderedPromptHash:
      input.compiledRequest?.renderedPromptHash ??
      (await sha256({
        systemPolicyVersion:
          result.promptGovernance?.systemPolicyVersion ?? SCHEME_AGENT_SYSTEM_POLICY_VERSION,
        taskPromptVersion:
          result.promptGovernance?.taskPromptVersion ?? SCHEME_AGENT_TASK_PROMPT_VERSION,
        promptBundleVersionId: result.promptGovernance?.promptBundleVersionId,
        input,
      })),
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
    costMicros: result.costMicros,
    latencyMs: result.latencyMs,
  })
}

function parseJsonContent(content: string): unknown {
  const trimmed = content.trim()
  return JSON.parse(
    trimmed
      .replace(/^```(?:json)?\s*/iu, '')
      .replace(/\s*```$/u, '')
      .trim(),
  )
}

function configuredAnalysis(content: string, input: SchemeDesignAgentProviderInput) {
  const raw = parseJsonContent(content)
  if (!input.compiledRequest) return schemeAgentAnalysisSchema.parse(raw)
  const output = agentTurnModelOutputSchema.parse(raw)
  const facts: Record<string, unknown> = {}
  const suggestions: Array<{ fieldId: string; value: string; reason: string }> = []
  const assignFact = (factId: string, value: unknown) => {
    switch (factId) {
      case 'learningGoal':
        facts.goal = value
        return
      case 'questionDistribution':
        facts.questionBlueprint = value
        return
      case 'readingLength':
        if (value && typeof value === 'object') {
          facts.readingMinWords = (value as { min?: unknown }).min
          facts.readingMaxWords = (value as { max?: unknown }).max
        }
        return
      case 'learningScenes':
        facts.scenes = value
        return
      case 'targetWords':
      case 'requestedWordCount':
      case 'selectionCriteria':
      case 'questionsPerWord':
      case 'difficulty':
      case 'analysisDepth':
      case 'optionalModules':
        facts[factId] = value
        return
    }
  }
  for (const observation of output.factObservations) {
    if (observation.kind === 'explicit') {
      assignFact(observation.factId, observation.value)
      continue
    }
    suggestions.push({
      fieldId: observation.factId,
      value:
        presentContentOperationsFact(observation.factId, observation.value) ?? '请根据实际需要填写',
      reason: '根据你刚才描述的内容整理',
    })
  }
  return schemeAgentAnalysisSchema.parse({
    intent: 'content_generate',
    responseText: output.responseText,
    facts,
    suggestions,
    unsupportedRequests: output.unsupportedRequests,
  })
}

function toolSummary(name: SchemeAgentToolName): string {
  const labels: Record<SchemeAgentToolName, string> = {
    get_content_standard: '核对内容要求',
    list_content_capabilities: '确认可处理的内容类型',
    get_scheme_context: '读取已确认的信息',
    validate_scheme_draft: '检查方案是否完整',
    create_scheme_proposal: '整理待确认方案',
    get_wordbook_summary: '查询词本',
    get_content_statistics: '统计内容状态',
    get_task_summary: '查询任务进度',
  }
  return labels[name]
}

function factsSummary(facts: Record<string, unknown> | undefined): string {
  const keys = Object.keys(facts ?? {}).filter((key) => facts?.[key] != null)
  if (keys.length === 0) return '暂无已确认信息'
  return keys.flatMap((key) => contentOperationsFactLabel(key) ?? []).join('、')
}

function publicToolResult(
  name: SchemeAgentToolName,
  result: Record<string, unknown>,
): string | undefined {
  if (name === 'get_content_standard') {
    const standard = result.standard as
      | { standardKey?: string; titleZh?: string; descriptionZh?: string }
      | undefined
    if (!standard) return '暂时无法读取这类内容的具体要求。'
    return `${standard.titleZh ?? '内容要求'}：${standard.descriptionZh ?? '已核对当前要求。'}`
  }
  if (name === 'list_content_capabilities') {
    const capabilities = Array.isArray(result.capabilities)
      ? (result.capabilities as Array<{ titleZh?: string; schemaVersion?: string }>)
      : []
    const titles = capabilities
      .map((capability) => capability.titleZh)
      .filter((value): value is string => Boolean(value))
    return `当前可以处理：${titles.join('、') || '暂无可用内容类型'}`
  }
  if (name === 'get_scheme_context') {
    const scheme = result.scheme as
      | {
          name?: string
          latestVersion?: number | null
          facts?: Record<string, unknown>
        }
      | null
      | undefined
    if (!scheme) return '当前还没有已确认的方案，将从本次需求开始整理。'
    return `当前方案：${scheme.name ?? '未命名'}；已确认：${factsSummary(scheme.facts)}`
  }
  if (name === 'validate_scheme_draft') {
    if (result.valid === true) return '内容要求已经完整，可以整理方案。'
    const missing = Array.isArray(result.missing)
      ? (result.missing as string[])
          .flatMap((factId) => contentOperationsFactLabel(factId) ?? [])
          .join('、')
      : '必要字段不完整'
    const issues = Array.isArray(result.issues)
      ? (result.issues as Array<{ path?: string; message?: string }>)
          .map((issue) => issue.message)
          .filter(Boolean)
          .join('、')
      : ''
    return `还需要补充：${missing}${issues ? `；${issues}` : ''}`
  }
  if (name === 'create_scheme_proposal') {
    return '方案已经整理完成，等待你确认。'
  }
  if (name === 'get_wordbook_summary') {
    if (result.status === 'ambiguous') return '匹配到多个词本，需要补充更准确的名称或编码。'
    if (result.status === 'not_found') return '没有找到匹配的词本。'
    const wordbook = result.wordbook as
      | { name?: string; code?: string; memberCount?: number; archived?: boolean }
      | undefined
    return wordbook
      ? `${wordbook.name ?? wordbook.code ?? '词本'}：${wordbook.memberCount ?? 0} 个成员${wordbook.archived ? '，已归档' : ''}`
      : '已查询词本摘要。'
  }
  if (name === 'get_content_statistics') {
    const stats = result.statistics as
      | { words?: number; draft?: number; inReview?: number; approved?: number }
      | undefined
    return stats
      ? `词条 ${stats.words ?? 0}；草稿 ${stats.draft ?? 0}；待审核 ${stats.inReview ?? 0}；已审核 ${stats.approved ?? 0}`
      : '已查询内容统计。'
  }
  if (name === 'get_task_summary') {
    if (result.status === 'not_found') return '没有找到匹配的生成任务。'
    const task = result.task as
      | { name?: string; status?: string; total?: number; succeeded?: number; failed?: number }
      | undefined
    return task
      ? `${task.name ?? '生成任务'}：${presentGenerationTaskStatus(task.status)}，共 ${task.total ?? 0} 项，已完成 ${task.succeeded ?? 0} 项，未完成 ${task.failed ?? 0} 项`
      : '已查询任务状态。'
  }
  return undefined
}

function aiSdkTools(
  executor: SchemeAgentToolExecutor,
  activities: SchemeAgentToolActivity[],
  onActivity: ((activity: SchemeAgentToolActivity) => Promise<void> | void) | undefined,
  startedAt: number,
  allowedToolNames?: readonly SchemeAgentToolName[],
  trace?: {
    started(event: { callId: string; toolName: string; input: unknown }): Promise<void>
    completed(event: {
      callId: string
      toolName: string
      output: unknown
      failed: boolean
    }): Promise<void>
  },
) {
  let callSequence = 0
  let eventSequence = 0
  const publish = async (activity: SchemeAgentToolActivity) => {
    activities.push(activity)
    await onActivity?.(activity)
  }
  const execute =
    (name: SchemeAgentToolName) =>
    async (input: unknown): Promise<Record<string, unknown>> => {
      const summary = toolSummary(name)
      const callId = `${name}:${++callSequence}`
      const callStartedAt = Date.now()
      await publish({
        callId,
        sequence: ++eventSequence,
        tool: name,
        status: 'started',
        summary,
        offsetMs: callStartedAt - startedAt,
      })
      await trace?.started({ callId, toolName: name, input })
      try {
        const result = await executor.execute(name, input)
        const completedAt = Date.now()
        const resultSummary = publicToolResult(name, result)
        await publish({
          callId,
          sequence: ++eventSequence,
          tool: name,
          status: 'completed',
          summary,
          offsetMs: completedAt - startedAt,
          durationMs: completedAt - callStartedAt,
          ...(resultSummary ? { result: resultSummary } : {}),
        })
        await trace?.completed({ callId, toolName: name, output: result, failed: false })
        return result
      } catch (error) {
        if (isTracePersistenceError(error)) throw error
        const failedAt = Date.now()
        await publish({
          callId,
          sequence: ++eventSequence,
          tool: name,
          status: 'failed',
          summary: `${summary}失败。`,
          result: '暂时无法完成这一步，请稍后重试。',
          offsetMs: failedAt - startedAt,
          durationMs: failedAt - callStartedAt,
        })
        const result = {
          error: 'TOOL_UNAVAILABLE',
          message: '工具暂时不可用',
        }
        await trace?.completed({ callId, toolName: name, output: result, failed: true })
        return result
      }
    }

  const registered = {
    get_content_standard: tool({
      description: toolDescriptions.get_content_standard,
      inputSchema: emptyToolInputSchema,
      execute: execute('get_content_standard'),
    }),
    list_content_capabilities: tool({
      description: toolDescriptions.list_content_capabilities,
      inputSchema: emptyToolInputSchema,
      execute: execute('list_content_capabilities'),
    }),
    get_scheme_context: tool({
      description: toolDescriptions.get_scheme_context,
      inputSchema: emptyToolInputSchema,
      execute: execute('get_scheme_context'),
    }),
    validate_scheme_draft: tool({
      description: toolDescriptions.validate_scheme_draft,
      inputSchema: factsToolInputSchema,
      execute: execute('validate_scheme_draft'),
    }),
    create_scheme_proposal: tool({
      description: toolDescriptions.create_scheme_proposal,
      inputSchema: factsToolInputSchema,
      execute: execute('create_scheme_proposal'),
    }),
    get_wordbook_summary: tool({
      description: toolDescriptions.get_wordbook_summary,
      inputSchema: queryToolInputSchema,
      execute: execute('get_wordbook_summary'),
    }),
    get_content_statistics: tool({
      description: toolDescriptions.get_content_statistics,
      inputSchema: queryToolInputSchema,
      execute: execute('get_content_statistics'),
    }),
    get_task_summary: tool({
      description: toolDescriptions.get_task_summary,
      inputSchema: queryToolInputSchema,
      execute: execute('get_task_summary'),
    }),
  }
  if (!allowedToolNames) return registered
  const allowed = new Set(allowedToolNames)
  return Object.fromEntries(
    Object.entries(registered).filter(([name]) => allowed.has(name as SchemeAgentToolName)),
  ) as Partial<typeof registered>
}

function addNullable(left: number | null, right: number | null): number | null {
  return left === null || right === null ? null : left + right
}

/** Text, reasoning or tool-call output counts as content; stream bookkeeping does not. */
function isContentChunk(chunk: { type: string; text?: string }): boolean {
  if (chunk.type === 'text-delta') return Boolean(chunk.text)
  return [
    'reasoning-start',
    'reasoning-delta',
    'tool-input-start',
    'tool-input-delta',
    'tool-call',
  ].includes(chunk.type)
}

class AiSdkSchemeDesignAgentProvider implements SchemeDesignAgentProvider {
  readonly kind = 'provider' as const
  readonly supportsConfigurableFacts = true as const

  constructor(
    private readonly protocol: SchemeAgentProtocol,
    private readonly config: SchemeAgentProviderConfig,
    private readonly fetcher: typeof fetch = fetch,
    private readonly streamer: typeof streamText = streamText,
    private readonly observer?: SchemeProviderInvocationObserver,
  ) {}

  private taskPolicy(input: SchemeDesignAgentProviderInput): string {
    if (input.compiledRequest) return input.compiledRequest.system
    throw new Error('Scheme Agent requires a frozen compiled Prompt Pack request')
  }

  private repairPolicy(
    invalidResponse: string,
    error: unknown,
    input: SchemeDesignAgentProviderInput,
  ): string {
    const repairPrompt = input.compiledRequest?.repairPrompt
    if (!repairPrompt) throw new Error('Scheme Agent repair requires a frozen Prompt Pack')
    const issues =
      error instanceof z.ZodError
        ? error.issues.slice(0, 12).map((issue) => ({
            path: issue.path.join('.') || 'root',
            message: issue.message,
          }))
        : [{ path: 'root', message: '响应不是有效 JSON' }]
    const variables: Record<string, unknown> = { candidate: invalidResponse, errors: issues }
    const template = repairPrompt.template
    const allowlist = repairPrompt.variableAllowlist
    return template.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/gu, (_match, name: string) =>
      allowlist.includes(name) ? JSON.stringify(variables[name] ?? null) : '[VARIABLE_NOT_ALLOWED]',
    )
  }

  private async invoke(
    messages: ModelMessage[],
    tools: ReturnType<typeof aiSdkTools> | undefined,
    systemText: string,
    observerContext: unknown,
    signal?: AbortSignal,
  ): Promise<ProviderInvocation> {
    const startedAt = Date.now()
    const requestKeys: string[] = []
    const requestStartedAt = new Map<string, number>()
    const reportedTimings = new Set<string>()
    let streamError: unknown
    const reportTiming = async (kind: 'responseHeadersMs' | 'firstContentMs') => {
      const requestKey = requestKeys.at(-1)
      const requestStart = requestKey ? requestStartedAt.get(requestKey) : undefined
      if (!requestKey || requestStart === undefined) return
      if (reportedTimings.has(`${requestKey}:${kind}`)) return
      reportedTimings.add(`${requestKey}:${kind}`)
      await this.observer?.requestTiming?.(observerContext, {
        sdkCallId: requestKey,
        [kind]: Math.max(0, Date.now() - requestStart),
      })
    }
    const timedFetch: typeof fetch = async (input, init) => {
      const response = await this.fetcher(input, init)
      await reportTiming('responseHeadersMs')
      return response
    }
    if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
    const result = this.streamer({
      model: createGovernedLanguageModel({
        protocol: this.protocol,
        baseUrl: this.config.baseUrl,
        apiKey: this.config.apiKey,
        providerName: this.config.providerName,
        model: this.config.model,
        fetcher: timedFetch,
      }),
      system: systemText,
      messages,
      ...(tools ? { tools, toolOrder: Object.keys(tools) as Array<keyof typeof tools> } : {}),
      toolChoice: tools ? 'auto' : 'none',
      stopWhen: stepCountIs(this.config.maxToolRounds + 1),
      maxRetries: 0,
      maxOutputTokens: this.config.maxOutputTokens ?? 4_096,
      ...(this.config.temperature !== undefined ? { temperature: this.config.temperature } : {}),
      ...(this.protocol === 'openai-responses'
        ? { providerOptions: { openai: { store: false } } }
        : {}),
      // AI SDK logs raw provider errors by default. Contexta surfaces only its
      // own bounded fallback and sanitized trace instead.
      onError: ({ error }) => {
        streamError = error
      },
      onChunk: async ({ chunk }) => {
        if (isContentChunk(chunk)) await reportTiming('firstContentMs')
      },
      onStepStart: async (event) => {
        const requestKey = `${event.callId}:${event.stepNumber}`
        requestKeys.push(requestKey)
        requestStartedAt.set(requestKey, Date.now())
        await this.observer?.requestStarted(observerContext, {
          sdkCallId: requestKey,
          model: event.modelId,
          attempt: event.stepNumber + 1,
          snapshot: {
            instructions: event.instructions ?? systemText,
            messages: event.messages ?? messages,
            tools: tools
              ? Object.keys(tools).map((name) => ({
                  name,
                  description: toolDescriptions[name as SchemeAgentToolName],
                  inputSchema: z.toJSONSchema(toolInputSchemas[name as SchemeAgentToolName]),
                }))
              : [],
            settings: {
              toolChoice: tools ? 'auto' : 'none',
              maxOutputTokens: this.config.maxOutputTokens ?? 4_096,
              temperature: this.config.temperature ?? null,
              timeoutMs: this.config.timeoutMs,
            },
          },
        })
      },
      abortSignal: signal,
      timeout: this.config.timeoutMs,
    })
    const [text, usage, steps] = await Promise.all([result.text, result.usage, result.steps])
    for (const step of steps) {
      const requestKey = `${step.callId}:${step.stepNumber}`
      if (!requestStartedAt.has(requestKey)) continue
      await this.observer?.requestCompleted(observerContext, {
        sdkCallId: requestKey,
        supplierRequestId: step.response.id || null,
        model: step.response.modelId || step.model.modelId,
        inputTokens: step.usage.inputTokens ?? null,
        outputTokens: step.usage.outputTokens ?? null,
        cacheReadTokens: step.usage.inputTokenDetails.cacheReadTokens ?? null,
        cacheWriteTokens: step.usage.inputTokenDetails.cacheWriteTokens ?? null,
        finishReason: step.finishReason ?? null,
        latencyMs: step.performance.responseTimeMs,
        snapshot: {
          text: 'text' in step ? step.text : null,
          content: 'content' in step ? publicModelContent(step.content) : null,
          toolCalls: 'toolCalls' in step ? step.toolCalls : [],
          toolResults: 'toolResults' in step ? step.toolResults : [],
          finishReason: step.finishReason ?? null,
        },
      })
    }
    // streamText can resolve with earlier steps after a later model request fails.
    // Finalize completed requests before analyze() fails the trailing started call.
    if (requestKeys.length > steps.length) {
      throw (
        streamError ??
        new Error('Scheme Agent Provider request started but returned no result step')
      )
    }
    const finalStep = steps.at(-1)
    if (!finalStep) throw new Error('Scheme Agent Provider returned no result step')
    return {
      text,
      provider: this.config.providerName,
      model: finalStep.response.modelId || finalStep.model.modelId,
      requestIds: steps.map((step) => step.response.id).filter(Boolean),
      inputTokens: usage.inputTokens ?? null,
      outputTokens: usage.outputTokens ?? null,
      requests: steps.map((step) => ({
        supplierRequestId: step.response.id || null,
        model: step.response.modelId || step.model.modelId,
        inputTokens: step.usage?.inputTokens ?? null,
        outputTokens: step.usage?.outputTokens ?? null,
        cacheReadTokens: step.usage?.inputTokenDetails?.cacheReadTokens ?? null,
        cacheWriteTokens: step.usage?.inputTokenDetails?.cacheWriteTokens ?? null,
        finishReason: step.finishReason ?? null,
      })),
      latencyMs: Date.now() - startedAt,
    }
  }

  async analyze(
    input: SchemeDesignAgentProviderInput,
    toolExecutor: SchemeAgentToolExecutor,
    signal?: AbortSignal,
    onActivity?: (activity: SchemeAgentToolActivity) => Promise<void> | void,
  ): Promise<SchemeDesignAgentProviderResult> {
    const startedAt = Date.now()
    const activities: SchemeAgentToolActivity[] = []
    if (!input.compiledRequest) {
      throw new Error('Scheme Agent requires a frozen compiled Prompt Pack request')
    }
    const messages: ModelMessage[] = input.compiledRequest.messages
    const taskPolicy = this.taskPolicy(input)
    const firstObserverContext = await this.observer?.start({
      kind: 'initial',
      input,
      parentProviderCallIds: [],
      ...(input.compiledRequest
        ? {
            inputHash: input.compiledRequest.inputHash,
            renderedPromptHash: input.compiledRequest.renderedPromptHash,
          }
        : {}),
    })
    let first: ProviderInvocation
    let firstObserved = { providerCallIds: [] as string[], costMicros: null as number | null }
    try {
      first = await this.invoke(
        messages,
        aiSdkTools(
          toolExecutor,
          activities,
          onActivity,
          startedAt,
          input.compiledRequest?.allowedTools.filter((name) =>
            Object.hasOwn(toolDescriptions, name),
          ) as SchemeAgentToolName[] | undefined,
          {
            started: async (event) => {
              await this.observer?.toolStarted?.(firstObserverContext, event)
            },
            completed: async (event) => {
              await this.observer?.toolCompleted?.(firstObserverContext, event)
            },
          },
        ),
        taskPolicy,
        firstObserverContext,
        signal,
      )
      if (this.observer && firstObserverContext !== undefined) {
        firstObserved = await this.observer.complete(firstObserverContext, first)
      }
    } catch (error) {
      if (this.observer && firstObserverContext !== undefined) {
        await this.observer.fail(firstObserverContext, error)
      }
      throw error
    }
    let final = first
    let repairAttempted = false
    let analysis: z.infer<typeof schemeAgentAnalysisSchema>
    try {
      analysis = configuredAnalysis(first.text, input)
    } catch (error) {
      repairAttempted = true
      if (first.requests.length >= (this.config.maxRequests ?? Number.POSITIVE_INFINITY)) {
        throw error
      }
      const repairMessage = this.repairPolicy(first.text, error, input)
      const repairSystem = input.compiledRequest.system
      const repairObserverContext = await this.observer?.start({
        kind: 'repair',
        input,
        parentProviderCallIds: firstObserved.providerCallIds,
        inputHash: await sha256(repairMessage),
        renderedPromptHash: await sha256({ system: repairSystem, messages: [repairMessage] }),
      })
      let repaired: ProviderInvocation
      let repairObserved = { providerCallIds: [] as string[], costMicros: null as number | null }
      try {
        repaired = await this.invoke(
          [{ role: 'user', content: repairMessage }],
          undefined,
          repairSystem,
          repairObserverContext,
          signal,
        )
        if (this.observer && repairObserverContext !== undefined) {
          repairObserved = await this.observer.complete(repairObserverContext, repaired)
        }
      } catch (repairError) {
        if (this.observer && repairObserverContext !== undefined) {
          await this.observer.fail(repairObserverContext, repairError)
        }
        throw repairError
      }
      final = {
        ...repaired,
        requestIds: [...first.requestIds, ...repaired.requestIds],
        inputTokens: addNullable(first.inputTokens, repaired.inputTokens),
        outputTokens: addNullable(first.outputTokens, repaired.outputTokens),
        requests: [...first.requests, ...repaired.requests],
        latencyMs: first.latencyMs + repaired.latencyMs,
      }
      firstObserved = {
        providerCallIds: [...firstObserved.providerCallIds, ...repairObserved.providerCallIds],
        costMicros: addNullable(firstObserved.costMicros, repairObserved.costMicros),
      }
      analysis = configuredAnalysis(repaired.text, input)
    }
    const usage = {
      inputTokens: final.inputTokens,
      outputTokens: final.outputTokens,
      costMicros: firstObserved.costMicros,
    }
    return {
      analysis,
      ...(input.compiledRequest
        ? { agentTurnOutput: agentTurnModelOutputSchema.parse(parseJsonContent(final.text)) }
        : {}),
      activities,
      provider: final.provider,
      model: final.model,
      requestIds: final.requestIds,
      usage,
      trace: await traceFor(input, {
        provider: final.provider,
        model: final.model,
        requestIds: final.requestIds,
        ...usage,
        latencyMs: Date.now() - startedAt,
        providerCallIds: firstObserved.providerCallIds,
        promptGovernance: this.config.promptGovernance,
        ...(repairAttempted
          ? {
              repairPromptVersion:
                this.config.promptGovernance?.repairPromptVersion ??
                SCHEME_AGENT_REPAIR_PROMPT_VERSION,
            }
          : {}),
      }),
    }
  }
}

export class OpenAiCompatibleSchemeAgentProvider extends AiSdkSchemeDesignAgentProvider {
  constructor(
    config: SchemeAgentProviderConfig,
    fetcher: typeof fetch = fetch,
    streamer: typeof streamText = streamText,
    observer?: SchemeProviderInvocationObserver,
  ) {
    super('openai-compatible', config, fetcher, streamer, observer)
  }
}

export class OpenAiResponsesSchemeAgentProvider extends AiSdkSchemeDesignAgentProvider {
  constructor(
    config: SchemeAgentProviderConfig,
    fetcher: typeof fetch = fetch,
    streamer: typeof streamText = streamText,
    observer?: SchemeProviderInvocationObserver,
  ) {
    super('openai-responses', config, fetcher, streamer, observer)
  }
}

export class AnthropicSchemeAgentProvider extends AiSdkSchemeDesignAgentProvider {
  constructor(
    config: SchemeAgentProviderConfig,
    fetcher: typeof fetch = fetch,
    streamer: typeof streamText = streamText,
    observer?: SchemeProviderInvocationObserver,
  ) {
    super('anthropic', config, fetcher, streamer, observer)
  }
}

export class MockSchemeAgentProvider implements SchemeDesignAgentProvider {
  readonly kind = 'mock' as const
  readonly supportsConfigurableFacts = true as const

  async analyze(
    input: SchemeDesignAgentProviderInput,
    tools: SchemeAgentToolExecutor,
    _signal?: AbortSignal,
    onActivity?: (activity: SchemeAgentToolActivity) => Promise<void> | void,
  ): Promise<SchemeDesignAgentProviderResult> {
    const provider = 'mock'
    const model = 'deterministic-scheme-agent-v1'
    const usage = { inputTokens: 0, outputTokens: 0, costMicros: 0 }
    const startedAt = Date.now()
    const queryTool =
      /(?:词本|wordbook).*(?:信息|多少|查询|查看)|(?:查询|查看).*(?:词本|wordbook)/iu.test(
        input.message,
      )
        ? ('get_wordbook_summary' as const)
        : /(?:词条|内容).*(?:多少|统计|数量)|(?:统计|多少).*(?:词条|内容)/iu.test(input.message)
          ? ('get_content_statistics' as const)
          : /(?:任务|批次).*(?:状态|进度|失败|完成)|(?:查询|查看).*(?:任务|批次)/iu.test(
                input.message,
              )
            ? ('get_task_summary' as const)
            : null
    const selectedTool = queryTool ?? 'get_content_standard'
    const callId = `${selectedTool}:1`
    const startedActivity: SchemeAgentToolActivity = {
      callId,
      sequence: 1,
      tool: selectedTool,
      status: 'started',
      summary: toolSummary(selectedTool),
      offsetMs: 0,
    }
    await onActivity?.(startedActivity)
    const toolResult = await tools.execute(selectedTool, queryTool ? { query: input.message } : {})
    const resultSummary = publicToolResult(selectedTool, toolResult)
    const completedActivity: SchemeAgentToolActivity = {
      callId,
      sequence: 2,
      tool: selectedTool,
      status: 'completed',
      summary: toolSummary(selectedTool),
      ...(resultSummary ? { result: resultSummary } : {}),
      offsetMs: Date.now() - startedAt,
      durationMs: Date.now() - startedAt,
    }
    await onActivity?.(completedActivity)
    const requestedWordCount = input.message.match(/(\d{1,3})\s*(?:个|词|words?)/iu)?.[1]
    const analysis = schemeAgentAnalysisSchema.parse({
      intent:
        queryTool === 'get_wordbook_summary'
          ? 'wordbook_inspect'
          : queryTool === 'get_content_statistics'
            ? 'content_stats'
            : queryTool === 'get_task_summary'
              ? 'task_inspect'
              : 'content_generate',
      responseText: queryTool
        ? (resultSummary ?? '受控查询已完成。')
        : '当前内容运营助手使用 Mock 理解器，仅用于本地协议联调。',
      facts: {
        ...(!queryTool ? { schemeName: input.message.slice(0, 120) } : {}),
        ...(!queryTool && requestedWordCount
          ? {
              requestedWordCount: Number(requestedWordCount),
              selectionCriteria: input.message.slice(0, 2_000),
            }
          : {}),
      },
      suggestions: input.pendingClarification?.questions
        .filter((question) => question.id === 'goal')
        .flatMap((question) => question.suggestions.slice(0, 1)),
      unsupportedRequests: [],
    })
    return {
      analysis,
      activities: [startedActivity, completedActivity],
      provider,
      model,
      requestIds: [],
      usage,
      trace: await traceFor(input, {
        provider,
        model,
        requestIds: [],
        ...usage,
        latencyMs: 0,
      }),
    }
  }
}
