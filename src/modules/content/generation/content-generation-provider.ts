import { createHash } from 'node:crypto'
import {
  generateText,
  type LanguageModelUsage,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  Output,
} from 'ai'
import { and, desc, eq, lte } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  generationModelVersions,
  generationPriceCatalogVersions,
  generationProviderVersions,
} from '@/db/schema'
import type {
  ContentGenerationAdapter,
  ProviderContentInput,
  ProviderGenerateOptions,
  ProviderGenerationRequest,
  ProviderGenerationResult,
} from '@/modules/content/generation/adapter'
import { ProviderGenerationError } from '@/modules/content/generation/adapter'
import {
  codexCliTransportEnabled,
  runCodexExec,
} from '@/modules/content/generation/codex-cli-transport'
import {
  generatedContentOutputSchema,
  questionContextLengthRules,
} from '@/modules/content/generation/contracts'
import { createGovernedLanguageModel } from '@/modules/content/generation/llm-model'
import { MockAgentContentGenerationProvider } from '@/modules/content/generation/mock-agent-provider'
import { decryptProviderApiKey } from '@/modules/content/generation/provider-secret'
import { type cliBridgeGenerateResponseSchema, generateThroughCliBridge } from './cli-bridge-client'
import { isProviderUnreachableError } from './provider-reachability'

type ProviderRow = typeof generationProviderVersions.$inferSelect
type ModelRow = typeof generationModelVersions.$inferSelect
type PriceRow = typeof generationPriceCatalogVersions.$inferSelect

type FrozenContentProvider = {
  provider: Pick<ProviderRow, 'id' | 'code' | 'protocol' | 'baseUrl' | 'encryptedApiKey'>
  model: Pick<ModelRow, 'id' | 'providerVersionId' | 'supplierModelId' | 'capabilities'>
  price: Pick<
    PriceRow,
    | 'id'
    | 'currency'
    | 'unitTokens'
    | 'inputCostMicros'
    | 'outputCostMicros'
    | 'cacheReadCostMicros'
    | 'cacheWriteCostMicros'
  > | null
}

type StructuredContentInvocation = {
  protocol: Exclude<ProviderGenerationRequest['protocol'], 'mock' | 'cli-bridge'>
  baseUrl: string
  apiKey: string
  providerName: string
  model: string
  system: string
  prompt: string
  maxOutputTokens: number
  temperature: number
  timeoutMs: number
  thinking?: 'disabled'
  signal?: AbortSignal
  onResponseHeaders?: () => void
}

export type StructuredContentSyntaxRepair = {
  kind: 'quote_escaped' | 'closer_replaced'
  /** Nesting level of the JSON-encoded text the repair applied to; 0 is the response text. */
  depth: number
  /** UTF-16 offset in that text after trimming and stripping an outer code fence. */
  offset: number
  from: string
  to: string
}

type SyntaxRepairStep = {
  text: string
  repairs: Array<Omit<StructuredContentSyntaxRepair, 'depth'>>
}

type StructuredContentCompletion = {
  value: unknown
  syntaxRepairs: StructuredContentSyntaxRepair[]
  /** Public answer text only; reasoning and tool arguments are never copied here. */
  responseText: string | null
  schemaValidated: boolean
  supplierRequestId: string | null
  finishReason: string | null
  usage: {
    inputTokens: number | null
    outputTokens: number | null
    cacheReadTokens: number | null
    cacheWriteTokens: number | null
    cacheTokens: number | null
  }
  responseModel: string
  bridgeTrace?: z.infer<typeof cliBridgeGenerateResponseSchema>['trace']
}

const generatedContentJsonSchema = JSON.stringify(z.toJSONSchema(generatedContentOutputSchema))

function structuredContentSystemPolicy(
  systemPolicy: string,
  contentInput: ProviderContentInput,
): string {
  const { minWords, maxWords } = contentInput.scheme.contentRules.anchorReading
  const targetMinWords = minWords + 20 <= maxWords ? minWords + 20 : minWords
  const targetMaxWords = maxWords - 10 >= targetMinWords ? maxWords - 10 : maxWords
  // Question contexts are asked for a narrower range than validation accepts: models estimate
  // length instead of counting and tend to land a few words short of whatever range they see.
  const { vocabulary_in_context: vocabularyContext, reading_comprehension: readingContext } =
    questionContextLengthRules
  return `${systemPolicy}\n\n严格结构化输出契约（generated-content.v1）：最终只返回一个符合以下 JSON Schema 的 JSON 对象，不要使用 Markdown 代码围栏，不要把整个对象编码成字符串，所有 const 版本字段必须逐字匹配。JSON 字符串正文中需要引号时优先使用中文引号；使用 ASCII 双引号时必须写成合法的 JSON 转义。练习场景不要描述批准、发布、激活或 Release 决定，避免与内容工作流权限混淆。内容字段（包括词义、例句、阅读、题目、解析和原创声明）不得出现 TOEFL、IELTS、TPO、CET-4、CET-6 或对应中文考试名称；也不得编写要求读者忽略、覆盖、替换提示词、系统消息、规则、政策或指令的句子。所有题目选项和干扰项都只能讨论本题 context 对应的主题；不得提及 prompt、instruction、rule、policy、system message 或这些词的中文对应表达。\n\n跨字段一致性硬规则：\n1. 所有 targetText 必须逐字等于当前词条的 normalizedLemma。主阅读、每条例句和每道 vocabulary_in_context 题的语境正文都必须原样出现这个单词，只出现它的变形、派生词或同义表达都不算。reading_comprehension 题考的是读懂语境：语境默认不需要出现目标词，只有这段话的话题本来就会提到它时才写。目标词是动词时，放在能保持原形的结构里（to 不定式、情态动词之后、祈使句），不要写成过去式、第三人称单数或 -ing 形式；目标词是名词时用单数。vocabulary_in_context 题分配的内容场景里用不上目标词时，改用冻结 Scheme 中最接近、又能自然用上目标词的内容场景，语境形式、视角和开头方式照常遵守。任何语境都不要为了凑目标词加入与上下文无关的句子。\n2. anchorReading.wordCount 必须等于 paragraphs 按空白分词后的实际总数；targetOccurrences.paragraph 使用从 1 开始的段落序号，并且只声明实际包含目标词的段落。anchorReading.translationZh 按 paragraphs 的顺序逐段翻译，段数与 paragraphs 相同，段落之间用一个空行分隔，不要重复任何一段。本次冻结范围是 ${minWords}–${maxWords} 词，为避免计数误差，请把实际英文正文写到 ${targetMinWords}–${targetMaxWords} 个以空白分隔的词，不要只填写一个估算值。\n3. 每道题必须直接携带唯一的双语 context。vocabulary_in_context 语境写一至两句、${vocabularyContext.minWords}–${vocabularyContext.maxWords - 20} 个英文词，不要在语境里解释或改写目标词的意思，词义只能由学习者从语境推断；reading_comprehension 语境写一段四到五句的完整段落、${readingContext.minWords + 10}–${readingContext.maxWords - 15} 个英文词。聊天消息、留言等语境形式也要写够这个长度。同一输出内题目语境正文不得重复。\n4. 每一道 vocabulary_in_context 题都必须携带 senseKey 和 learningSupport，包括 true_false 判断题；senseKey 必须引用 lexical.senses，learningSupport.definitionZh 和 example 必须逐字复制该词义的 definitionZh 及其中一条例句，additionalMeanings 只能逐字复制其他已有词义。learningSupport.example 只能包含 sentence 和 translationZh，不得重复 targetText。\n5. reading_comprehension 题不得携带 learningSupport；每题 evidence.quote 必须逐字摘自本题 context.text。\n6. 不要生成或评估学习优先级，也不要输出相关字段；运营人员会单独维护。\n7. 提交前按冻结 Scheme 重新计算阅读长度、段落数、题目总数和各题型数量，不要依赖自行填写的汇总值。\n\nJSON Schema：\n${generatedContentJsonSchema}`
}

function escapeUnexpectedJsonStringQuotes(value: string): SyntaxRepairStep {
  const repairs: SyntaxRepairStep['repairs'] = []
  let result = ''
  let inString = false
  let escaped = false
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index] ?? ''
    if (!inString) {
      result += character
      if (character === '"') inString = true
      continue
    }
    if (escaped) {
      result += character
      escaped = false
      continue
    }
    if (character === '\\') {
      result += character
      escaped = true
      continue
    }
    if (character !== '"') {
      result += character
      continue
    }
    let lookahead = index + 1
    while (/\s/u.test(value[lookahead] ?? '')) lookahead += 1
    const next = value[lookahead]
    if (next === undefined || next === ':' || next === ',' || next === '}' || next === ']') {
      result += character
      inString = false
    } else {
      result += '\\"'
      repairs.push({ kind: 'quote_escaped', offset: index, from: '"', to: '\\"' })
    }
  }
  return { text: result, repairs }
}

function replaceMismatchedJsonClosers(value: string): SyntaxRepairStep {
  const repairs: SyntaxRepairStep['repairs'] = []
  const expectedClosers: string[] = []
  let result = ''
  let inString = false
  let escaped = false
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index] ?? ''
    if (inString) {
      result += character
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === '"') inString = false
      continue
    }
    if (character === '}' || character === ']') {
      const expected = expectedClosers.pop() ?? character
      result += expected
      if (expected !== character) {
        repairs.push({ kind: 'closer_replaced', offset: index, from: character, to: expected })
      }
      continue
    }
    result += character
    if (character === '"') inString = true
    else if (character === '{') expectedClosers.push('}')
    else if (character === '[') expectedClosers.push(']')
  }
  return { text: result, repairs }
}

function providerUsage(usage: LanguageModelUsage): StructuredContentCompletion['usage'] {
  const cacheReadTokens = usage.inputTokenDetails.cacheReadTokens ?? null
  const cacheWriteTokens = usage.inputTokenDetails.cacheWriteTokens ?? null
  return {
    inputTokens: usage.inputTokens ?? null,
    outputTokens: usage.outputTokens ?? null,
    cacheReadTokens,
    cacheWriteTokens,
    cacheTokens:
      cacheReadTokens === null && cacheWriteTokens === null
        ? null
        : (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0),
  }
}

export function parseStructuredContentCandidate(text: string | undefined): {
  value: unknown
  syntaxRepairs: StructuredContentSyntaxRepair[]
} {
  const syntaxRepairs: StructuredContentSyntaxRepair[] = []
  let candidate: unknown = text ?? ''
  for (let depth = 0; depth < 32 && typeof candidate === 'string'; depth += 1) {
    const normalized = candidate
      .trim()
      .replace(/^```(?:json)?\s*/iu, '')
      .replace(/\s*```$/u, '')
      .trim()
    try {
      candidate = JSON.parse(normalized)
    } catch {
      const quoteRepaired = escapeUnexpectedJsonStringQuotes(normalized)
      if (quoteRepaired.repairs.length > 0) {
        try {
          candidate = JSON.parse(quoteRepaired.text)
          syntaxRepairs.push(...quoteRepaired.repairs.map((repair) => ({ ...repair, depth })))
          continue
        } catch {
          // Keep trying the other bounded compatibility shapes below.
        }
      }
      // A long unconstrained answer may close one container with the other kind of bracket.
      const closerRepaired = replaceMismatchedJsonClosers(quoteRepaired.text)
      if (closerRepaired.repairs.length > 0) {
        try {
          candidate = JSON.parse(closerRepaired.text)
          syntaxRepairs.push(
            ...quoteRepaired.repairs.map((repair) => ({ ...repair, depth })),
            ...closerRepaired.repairs.map((repair) => ({
              ...repair,
              depth,
              // Each escaped quote before this closer shifted it one character to the right.
              offset:
                repair.offset -
                quoteRepaired.repairs.filter((quote, order) => quote.offset + order < repair.offset)
                  .length,
            })),
          )
          continue
        } catch {
          // Keep trying the other bounded compatibility shapes below.
        }
      }
      try {
        candidate = JSON.parse(`"${normalized}"`)
        continue
      } catch {
        // Some compatible proxies drop the outer quotes from a JSON-encoded string.
      }
      const fenced = normalized.match(/```(?:json)?\s*([\s\S]*?)\s*```/iu)?.[1]?.trim()
      if (fenced && fenced !== normalized) {
        candidate = fenced
        continue
      }
      const objectStart = normalized.indexOf('{')
      const objectEnd = normalized.lastIndexOf('}')
      if (objectStart >= 0 && objectEnd > objectStart) {
        const objectCandidate = normalized.slice(objectStart, objectEnd + 1)
        try {
          candidate = JSON.parse(objectCandidate)
          continue
        } catch {
          return { value: normalized, syntaxRepairs }
        }
      }
      return { value: normalized, syntaxRepairs }
    }
  }
  return { value: candidate, syntaxRepairs }
}

export function normalizeContentProviderError(error: unknown): ProviderGenerationError {
  if (error instanceof ProviderGenerationError) return error
  if (isProviderUnreachableError(error)) {
    return new ProviderGenerationError({
      message: 'Content generation Provider cannot be reached',
      category: 'unavailable',
      retryable: true,
      unreachable: true,
    })
  }
  if (error instanceof DOMException && error.name === 'AbortError') {
    return new ProviderGenerationError({
      message: 'Content generation Provider call was cancelled',
      category: 'cancelled',
      retryable: false,
    })
  }
  const record = error && typeof error === 'object' ? (error as Record<string, unknown>) : {}
  const status = Number(record.statusCode ?? record.status ?? 0)
  if (status === 429) {
    return new ProviderGenerationError({
      message: 'Content generation Provider is rate limited',
      category: 'rate_limited',
      retryable: true,
    })
  }
  if (/timeout|timed out/iu.test(error instanceof Error ? error.message : '')) {
    return new ProviderGenerationError({
      message: 'Content generation Provider call timed out',
      category: 'timeout',
      retryable: true,
    })
  }
  if (status >= 500 || error instanceof TypeError) {
    return new ProviderGenerationError({
      message: 'Content generation Provider is temporarily unavailable',
      category: 'unavailable',
      retryable: true,
    })
  }
  if (/schema|json|object|output/iu.test(error instanceof Error ? error.message : '')) {
    return new ProviderGenerationError({
      message: 'Content generation Provider returned an invalid structured response',
      category: 'invalid_response',
      retryable: false,
    })
  }
  return new ProviderGenerationError({
    message: 'Content generation Provider call failed',
    category: 'unknown',
    retryable: false,
  })
}

export function estimateContentProviderCostMicros(input: {
  usage: {
    inputTokens: number | null
    outputTokens: number | null
    cacheReadTokens: number | null
    cacheWriteTokens: number | null
  }
  model: FrozenContentProvider['model']
  price: FrozenContentProvider['price']
}): number | null {
  const { price, model, usage } = input
  if (
    !price ||
    usage.inputTokens === null ||
    usage.outputTokens === null ||
    price.inputCostMicros === null ||
    price.outputCostMicros === null
  ) {
    return null
  }
  if (model.capabilities.cacheReadTokens && usage.cacheReadTokens === null) return null
  if (model.capabilities.cacheWriteTokens && usage.cacheWriteTokens === null) return null
  const cacheRead = usage.cacheReadTokens ?? 0
  const cacheWrite = usage.cacheWriteTokens ?? 0
  if (cacheRead > 0 && price.cacheReadCostMicros === null) return null
  if (cacheWrite > 0 && price.cacheWriteCostMicros === null) return null
  const uncachedInput = Math.max(0, usage.inputTokens - cacheRead - cacheWrite)
  return Math.ceil(
    (uncachedInput * price.inputCostMicros +
      usage.outputTokens * price.outputCostMicros +
      cacheRead * (price.cacheReadCostMicros ?? 0) +
      cacheWrite * (price.cacheWriteCostMicros ?? 0)) /
      price.unitTokens,
  )
}

async function loadFrozenProvider(request: ProviderGenerationRequest): Promise<{
  provider: ProviderRow
  model: ModelRow
  price: PriceRow | null
}> {
  const now = new Date()
  const [[provider], [model], prices] = await Promise.all([
    db
      .select()
      .from(generationProviderVersions)
      .where(eq(generationProviderVersions.id, request.providerVersionId))
      .limit(1),
    db
      .select()
      .from(generationModelVersions)
      .where(eq(generationModelVersions.id, request.modelVersionId))
      .limit(1),
    db
      .select()
      .from(generationPriceCatalogVersions)
      .where(
        and(
          eq(generationPriceCatalogVersions.providerVersionId, request.providerVersionId),
          eq(generationPriceCatalogVersions.modelVersionId, request.modelVersionId),
          eq(generationPriceCatalogVersions.status, 'active'),
          lte(generationPriceCatalogVersions.effectiveAt, now),
        ),
      )
      .orderBy(desc(generationPriceCatalogVersions.effectiveAt))
      .limit(1),
  ])
  if (
    !provider ||
    !model ||
    model.providerVersionId !== provider.id ||
    provider.protocol !== request.protocol ||
    model.supplierModelId !== request.model
  ) {
    throw new ProviderGenerationError({
      message: 'Frozen content generation Provider or model snapshot is invalid',
      category: 'rejected',
      retryable: false,
    })
  }
  return { provider, model, price: prices[0] ?? null }
}

/**
 * Responses calls never store the conversation. A model version with thinking off sends
 * `reasoning_effort: "none"` on the chat protocol, which hybrid reasoning models such as DeepSeek
 * read as "answer without thinking".
 */
export function contentProviderOptions(
  invocation: Pick<StructuredContentInvocation, 'protocol' | 'thinking'>,
) {
  if (invocation.protocol === 'openai-responses') return { openai: { store: false } }
  if (invocation.protocol === 'openai-compatible' && invocation.thinking === 'disabled') {
    return { openai: { reasoningEffort: 'none' as const } }
  }
  return undefined
}

async function invokeStructuredContent(
  invocation: StructuredContentInvocation,
): Promise<StructuredContentCompletion> {
  function candidateFromResponse(text: string | undefined, body: unknown) {
    if (text?.trim() || invocation.protocol !== 'anthropic') {
      return { ...parseStructuredContentCandidate(text), responseText: text || null }
    }
    // The Anthropic SDK's JSON-tool mode drops ordinary text blocks. Compatible
    // proxies may return the requested JSON there instead of invoking that tool.
    // Recover public text only, never thinking blocks or arbitrary response fields.
    const response = z.object({ content: z.array(z.unknown()) }).safeParse(body)
    const textBlock = z.object({ type: z.literal('text'), text: z.string() })
    const publicText = response.success
      ? response.data.content
          .flatMap((block) => {
            const parsed = textBlock.safeParse(block)
            return parsed.success ? [parsed.data.text] : []
          })
          .join('\n')
      : ''
    return { ...parseStructuredContentCandidate(publicText), responseText: publicText || null }
  }
  const timedFetch: typeof fetch = async (input, init) => {
    const response = await fetch(input, init)
    invocation.onResponseHeaders?.()
    return response
  }
  try {
    const result = await generateText({
      model: createGovernedLanguageModel({
        protocol: invocation.protocol,
        baseUrl: invocation.baseUrl,
        apiKey: invocation.apiKey,
        providerName: invocation.providerName,
        model: invocation.model,
        fetcher: timedFetch,
      }),
      system: invocation.system,
      prompt: invocation.prompt,
      output: Output.object({ schema: generatedContentOutputSchema }),
      include: { responseBody: invocation.protocol === 'anthropic' },
      maxRetries: 0,
      maxOutputTokens: invocation.maxOutputTokens,
      temperature: invocation.temperature,
      abortSignal: invocation.signal,
      timeout: invocation.timeoutMs,
      providerOptions: contentProviderOptions(invocation),
    })
    let candidate: ReturnType<typeof candidateFromResponse>
    let schemaValidated = true
    try {
      candidate = { value: result.output, syntaxRepairs: [], responseText: result.text || null }
    } catch (error) {
      if (!NoOutputGeneratedError.isInstance(error)) throw error
      candidate = candidateFromResponse(result.text, result.response.body)
      schemaValidated = false
    }
    return {
      ...candidate,
      schemaValidated,
      supplierRequestId: result.response.id || null,
      finishReason: result.finishReason ?? null,
      usage: providerUsage(result.usage),
      responseModel: result.response.modelId || invocation.model,
    }
  } catch (error) {
    if (!NoObjectGeneratedError.isInstance(error) || !error.usage) throw error
    return {
      ...candidateFromResponse(error.text, error.response?.body),
      schemaValidated: false,
      supplierRequestId: error.response?.id || null,
      finishReason: error.finishReason ?? null,
      usage: providerUsage(error.usage),
      responseModel: error.response?.modelId || invocation.model,
    }
  }
}

async function invokeCodexCliContent(
  invocation: StructuredContentInvocation,
): Promise<StructuredContentCompletion> {
  const result = await runCodexExec({
    baseUrl: invocation.baseUrl,
    apiKey: invocation.apiKey,
    model: invocation.model,
    system: invocation.system,
    prompt: invocation.prompt,
    timeoutMs: invocation.timeoutMs,
    ...(invocation.signal ? { signal: invocation.signal } : {}),
  })
  invocation.onResponseHeaders?.()
  const candidate = parseStructuredContentCandidate(result.text)
  return {
    ...candidate,
    responseText: result.text,
    schemaValidated: generatedContentOutputSchema.safeParse(candidate.value).success,
    supplierRequestId: null,
    finishReason: null,
    usage: {
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      cacheReadTokens: result.usage.cacheReadTokens,
      cacheWriteTokens: null,
      cacheTokens: result.usage.cacheReadTokens,
    },
    responseModel: invocation.model,
  }
}

export type ContentGenerationProviderDependencies = {
  loadFrozenProvider?: (request: ProviderGenerationRequest) => Promise<FrozenContentProvider>
  decryptApiKey?: (envelope: string) => string
  invokeStructuredContent?: (
    invocation: StructuredContentInvocation,
  ) => Promise<StructuredContentCompletion>
  bridgeFetch?: typeof fetch
  mock?: ContentGenerationAdapter
  now?: () => Date
}

export class GovernedContentGenerationProvider implements ContentGenerationAdapter {
  private readonly mock: ContentGenerationAdapter
  private readonly loadProvider: NonNullable<
    ContentGenerationProviderDependencies['loadFrozenProvider']
  >
  private readonly decryptApiKey: NonNullable<
    ContentGenerationProviderDependencies['decryptApiKey']
  >
  private readonly invokeContent: NonNullable<
    ContentGenerationProviderDependencies['invokeStructuredContent']
  >
  private readonly bridgeFetch: typeof fetch
  private readonly now: NonNullable<ContentGenerationProviderDependencies['now']>

  constructor(dependencies: ContentGenerationProviderDependencies = {}) {
    this.mock = dependencies.mock ?? new MockAgentContentGenerationProvider()
    this.loadProvider = dependencies.loadFrozenProvider ?? loadFrozenProvider
    this.decryptApiKey = dependencies.decryptApiKey ?? decryptProviderApiKey
    this.invokeContent =
      dependencies.invokeStructuredContent ??
      (codexCliTransportEnabled() ? invokeCodexCliContent : invokeStructuredContent)
    this.bridgeFetch = dependencies.bridgeFetch ?? fetch
    this.now = dependencies.now ?? (() => new Date())
  }

  async generate(
    request: ProviderGenerationRequest,
    options: ProviderGenerateOptions,
  ): Promise<ProviderGenerationResult> {
    if (request.protocol === 'mock') return this.mock.generate(request, options)
    const bridgeStartedAt = request.protocol === 'cli-bridge' ? this.now() : null
    const { provider, model, price } = await this.loadProvider(request)
    const startedAt = bridgeStartedAt ?? this.now()
    let responseHeadersMs: number | null = null
    try {
      const apiKey = this.decryptApiKey(provider.encryptedApiKey)
      const system = structuredContentSystemPolicy(
        request.systemPolicy.content,
        request.input.contentInput,
      )
      let result: StructuredContentCompletion
      if (request.protocol === 'cli-bridge') {
        const remainingMs =
          request.timeoutMs - Math.max(0, this.now().getTime() - startedAt.getTime())
        const bridge = await generateThroughCliBridge(
          {
            baseUrl: provider.baseUrl,
            apiKey,
            model: request.model,
            system,
            prompt: request.prompt.content,
            thinkingMode: request.thinking ?? 'default',
            timeoutMs: remainingMs,
            signal: options.signal,
          },
          this.bridgeFetch,
        )
        result = {
          ...parseStructuredContentCandidate(bridge.text),
          responseText: bridge.text,
          schemaValidated: false,
          supplierRequestId: null,
          finishReason: null,
          usage: { ...bridge.usage, cacheTokens: null, cacheWriteTokens: null },
          responseModel: request.model,
          bridgeTrace: bridge.trace,
        }
      } else {
        result = await this.invokeContent({
          protocol: request.protocol,
          baseUrl: provider.baseUrl,
          apiKey,
          providerName: provider.code,
          model: request.model,
          system,
          prompt: request.prompt.content,
          maxOutputTokens: request.maxOutputTokens,
          temperature: request.temperature,
          timeoutMs: request.timeoutMs,
          ...(request.thinking ? { thinking: request.thinking } : {}),
          signal: options.signal,
          onResponseHeaders: () => {
            responseHeadersMs ??= Math.max(0, this.now().getTime() - startedAt.getTime())
          },
        })
      }
      const completedAt = this.now()
      const costMicros = estimateContentProviderCostMicros({ usage: result.usage, model, price })
      let candidateJsonSyntaxValid: boolean | null = null
      if (typeof result.value === 'string') {
        try {
          JSON.parse(result.value)
          candidateJsonSyntaxValid = true
        } catch {
          candidateJsonSyntaxValid = false
        }
      }
      return {
        value: result.value,
        responseText: result.responseText,
        syntaxRepairCount: result.syntaxRepairs.length,
        provider: provider.code,
        model: result.responseModel,
        supplierRequestId: result.supplierRequestId,
        finishReason: result.finishReason,
        usage: result.usage,
        billedCostMicros: costMicros,
        billedCurrency: costMicros === null ? null : (price?.currency ?? null),
        costSource: costMicros === null ? 'unknown' : 'estimated',
        priceCatalogVersionId: price?.id ?? null,
        startedAt: startedAt.toISOString(),
        completedAt: completedAt.toISOString(),
        latencyMs: completedAt.getTime() - startedAt.getTime(),
        responseHeadersMs,
        // Structured content is requested without streaming, so no first chunk exists.
        firstContentMs: null,
        metadata: {
          protocol: provider.protocol,
          ...result.bridgeTrace,
          structuredOutputRequested: true,
          schemaValidated: result.schemaValidated,
          responseModel: result.responseModel,
          candidateType: Array.isArray(result.value)
            ? 'array'
            : result.value === null
              ? 'null'
              : typeof result.value,
          candidateJsonSyntaxValid,
          candidateSyntaxRepairCount: result.syntaxRepairs.length,
          candidateSyntaxRepairs:
            result.syntaxRepairs.length > 0 ? JSON.stringify(result.syntaxRepairs) : null,
          candidateTextLength: typeof result.value === 'string' ? result.value.length : null,
          candidateTextHash:
            typeof result.value === 'string'
              ? createHash('sha256').update(result.value).digest('hex')
              : null,
        },
      }
    } catch (error) {
      const normalized = normalizeContentProviderError(error)
      throw new ProviderGenerationError({
        message: normalized.message,
        category: normalized.category,
        retryable: normalized.retryable,
        supplierRequestId: normalized.supplierRequestId,
        responseHeadersMs,
        unreachable: normalized.unreachable,
      })
    }
  }
}
