import { createHash, randomUUID } from 'node:crypto'
import type {
  ContentGenerationAdapter,
  ProviderContentInput,
  ProviderGenerateOptions,
  ProviderGenerationRequest,
  ProviderGenerationResult,
  ProviderOperation,
} from '@/modules/content/generation/adapter'
import { ProviderGenerationError } from '@/modules/content/generation/adapter'
import type { ContentPackageV2 } from '@/modules/content/generation/content-package-v2'
import {
  buildContentModulesV2,
  compileContentPackageV2,
} from '@/modules/content/generation/content-package-v2-adapter'
import {
  type ContentGenerationExecutionSnapshot,
  type GeneratedContentOutput,
  type GenerationInput,
  generatedContentOutputSchema,
} from '@/modules/content/generation/contracts'
import {
  SENSE_ALLOCATION_HEADING,
  senseQuestionCounts,
} from '@/modules/content/generation/creation-card'
import { estimateProviderRequestTokens } from '@/modules/content/generation/execution-limits'
import type { GenerationValidationError } from '@/modules/content/generation/validation'
import {
  canonicalizeGeneratedContentCandidate,
  senseAllocationErrors,
  validateGeneratedContentCandidate,
} from '@/modules/content/generation/validation'
import {
  balanceAnswerPositions,
  qualityGateErrors,
} from '@/modules/content/quality/generation-gate'

export type GenerationStage = 'content'

export type GenerationExecutionLimitCode = 'CALL_LIMIT_EXCEEDED' | 'TOKEN_LIMIT_EXCEEDED'

export class GenerationExecutionLimitError extends Error {
  readonly code: GenerationExecutionLimitCode
  readonly stage: GenerationStage

  constructor(code: GenerationExecutionLimitCode) {
    super(`Generation run limit exceeded: ${code}`)
    this.name = 'GenerationExecutionLimitError'
    this.code = code
    this.stage = 'content'
  }
}

export type GenerationUsageBaseline = {
  /** Calls that came back with a response; capped by `maxCalls`. */
  callCount: number
  /** Calls lost to timeouts, disconnects or restarts; capped by the job attempt limit. */
  unansweredCallCount: number
  totalTokens: number
  totalCostMicros: number
}

export type RecordedProviderCall = {
  request: ProviderGenerationRequest
  result: ProviderGenerationResult
}

export type StageRunnerCallbacks = {
  onStageStarted?: (stage: GenerationStage) => Promise<void> | void
  onProviderCallStarted?: (
    request: ProviderGenerationRequest,
    options?: ProviderGenerateOptions,
  ) => Promise<void> | void
  onProviderCall?: (call: RecordedProviderCall) => Promise<void> | void
  onProviderCallFailed?: (
    request: ProviderGenerationRequest,
    error: unknown,
  ) => Promise<void> | void
  /** Reported for a call whose candidate failed validation or was syntax-repaired locally. */
  onProviderCallDiagnostics?: (diagnostics: {
    callId: string
    responseText: string | null
    validationErrors: GenerationValidationError[]
  }) => Promise<void> | void
  onStageSucceeded?: (
    stage: GenerationStage,
    output: GeneratedContentOutput,
    repairCount: number,
  ) => Promise<void> | void
  onStageFailed?: (
    stage: GenerationStage,
    errors: GenerationValidationError[],
    repairCount: number,
  ) => Promise<void> | void
}

export type GenerationStagesResult =
  | { status: 'succeeded'; package: ContentPackageV2; calls: RecordedProviderCall[] }
  | {
      status: 'failed'
      stage: GenerationStage
      errors: GenerationValidationError[]
      calls: RecordedProviderCall[]
    }

export function stableGenerationCallId(input: {
  runId: string
  attempt: number
  operation: ProviderOperation
}): string {
  const bytes = createHash('sha256')
    .update(`${input.runId}:${input.attempt}:${input.operation}`)
    .digest()
    .subarray(0, 16)
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function providerContentInput(input: ContentGenerationExecutionSnapshot): ProviderContentInput {
  return {
    word: {
      lemma: input.word.lemma,
      normalizedLemma: input.word.normalizedLemma,
      selectedSenseHints: input.word.selectedSenseHints,
    },
    scheme: {
      goal: input.scheme.goal,
      targetPurposes: input.scheme.targetPurposes,
      contentRules: input.scheme.contentRules,
    },
    approvedContexts: input.approvedContexts.map((context) => ({
      type: context.type,
      body: context.body,
      licenseBasis: context.licenseBasis,
    })),
  }
}

const repairQuestionTypeLabels = {
  readingSingleChoice: '阅读理解单选',
  vocabularySingleChoice: '语境词汇单选',
  readingTrueFalse: '阅读理解判断',
  vocabularyTrueFalse: '语境词汇判断',
} as const

/**
 * Restates the frozen targets a repair must keep and limits it to the reported places, so fixing
 * one error does not rewrite parts that already passed. Every value comes from this word's scheme
 * and candidate; nothing here is an example word.
 */
function repairRequirements(
  rules: GenerationInput['scheme']['contentRules'],
  taskPrompt: string,
  candidate: GeneratedContentOutput | null,
  errors: GenerationValidationError[],
): string {
  const blueprint = rules.questionBlueprint
  const types = Object.keys(repairQuestionTypeLabels) as Array<keyof typeof blueprint>
  const total = types.reduce((sum, type) => sum + blueprint[type], 0)
  const lines = [
    `- 题型配比：${types.map((type) => `${repairQuestionTypeLabels[type]} ${blueprint[type]} 题`).join('、')}，共 ${total} 题，position 从 1 连续到 ${total}。`,
    `- 主阅读：${rules.anchorReading.minWords}–${rules.anchorReading.maxWords} 个英文词（不要贴着上限），${rules.anchorReading.minParagraphs}–${rules.anchorReading.maxParagraphs} 段。`,
  ]
  const senses = [...(candidate?.lexical.senses ?? [])].sort((a, b) => a.position - b.position)
  if (taskPrompt.includes(SENSE_ALLOCATION_HEADING) && senses.length > 0) {
    const counts = senseQuestionCounts(
      blueprint.vocabularySingleChoice + blueprint.vocabularyTrueFalse,
      senses.length,
    )
    lines.push(
      `- 词汇题义项分配：${senses.map((sense, index) => `senseKey ${sense.senseKey} 考 ${counts[index] ?? 0} 题`).join('、')}。`,
    )
  }
  const questions = new Set<number>()
  const areas = new Set<string>()
  for (const error of errors) {
    const question = /questions(?:\[|\.)(\d+)/u.exec(error.path)
    if (question) questions.add(Number(question[1]) + 1)
    else if (/^(?:exercise\.)?questions$/u.test(error.path)) areas.add('题型或义项配比涉及的题')
    else if (/^(?:exercise\.)?anchorReading/u.test(error.path)) areas.add('主阅读')
    else if (/^(?:lexical|senses)/u.test(error.path)) areas.add('词义与例句')
    else areas.add(error.path || '整体结构')
  }
  const scope = [
    ...(questions.size ? [`第 ${[...questions].sort((a, b) => a - b).join('、')} 题`] : []),
    ...areas,
  ]
  // Only what the errors leave alone is kept verbatim; naming a reported area here would forbid
  // the very fix the errors ask for.
  const kept = [
    '其他题目',
    ...(areas.has('主阅读') ? [] : ['主阅读']),
    ...(areas.has('词义与例句') ? [] : ['词义内容']),
  ]
  const keptText =
    kept.length > 1 ? `${kept.slice(0, -1).join('、')}和${kept.at(-1)}` : (kept[0] ?? '')
  lines.push(
    `- 本次只改：${scope.join('；') || '列出的错误字段'}。未列出的${keptText}逐字保留原值，不改写、不调换顺序、不重新生成。`,
  )
  return `修正后必须同时满足以下冻结要求（全部来自本词方案）：\n${lines.join('\n')}`
}

export function renderContentRepairPrompt(
  template: string,
  taskPrompt: string,
  candidate: unknown,
  errors: GenerationValidationError[],
  rules: GenerationInput['scheme']['contentRules'],
): string {
  const values = { candidate, errors }
  const parsedCandidate = generatedContentOutputSchema.safeParse(candidate)
  const referenceGuide = parsedCandidate.success
    ? parsedCandidate.data.lexical.senses.map((sense) => ({
        senseKey: sense.senseKey,
        definitionZh: sense.definitionZh,
        examples: sense.examples.map((example) => ({
          sentence: example.sentence,
          translationZh: example.translationZh,
        })),
      }))
    : null
  const rendered = template.replace(
    /\{\{\s*([a-zA-Z][a-zA-Z0-9]*)\s*\}\}/gu,
    (_match, key: string) => {
      if (key !== 'candidate' && key !== 'errors') {
        throw new Error(`Content Repair Prompt 使用了未注册变量：${key}`)
      }
      return JSON.stringify(values[key])
    },
  )
  if (/\{\{[^}]+\}\}/u.test(rendered)) {
    throw new Error('Content Repair Prompt 包含无法渲染的变量')
  }
  return [
    `原始任务与冻结输入：\n${taskPrompt}`,
    `修正指令：\n${rendered}`,
    ...(referenceGuide ? [`允许逐字引用的 lexical 清单：\n${JSON.stringify(referenceGuide)}`] : []),
    `修正时必须执行以下确定性复核：
- 不要保留任何已列错字段的旧值；返回完整对象后重新检查全部字段。
- anchorReading.wordCount 必须用 paragraphs 合并后按空白分词重新计算；阅读正文和段落数仍须落在冻结 Scheme 区间内。
- targetOccurrences 的 paragraph 从 1 开始，只保留正文确实含当前 normalizedLemma 的段落，text 逐字写 normalizedLemma。
- 每道题的 context.targetText 逐字写 normalizedLemma；vocabulary_in_context 题的 context.text 必须实际包含该完整单词，reading_comprehension 题的语境默认不需要出现目标词，只有话题本来就会提到它时才写，不要为了凑目标词加入与上下文无关的句子；每题语境必须唯一。
- 每道 vocabulary_in_context 题（包括 true_false 判断题）都必须携带 senseKey 和 learningSupport；senseKey 必须逐字复制 lexical.senses 中存在的值，learningSupport 的 definitionZh、example 和 additionalMeanings 必须逐字复制同一 lexical 对象，不得改写。
- reading_comprehension 题不得包含 learningSupport；evidence.quote 必须逐字摘自本题 context.text。
- 不要生成、评估或输出学习优先级；该判断由运营人员独立维护。`,
    repairRequirements(
      rules,
      taskPrompt,
      parsedCandidate.success ? parsedCandidate.data : null,
      errors,
    ),
  ].join('\n\n')
}

function requestFor(input: {
  generationInput: ContentGenerationExecutionSnapshot
  operation: ProviderOperation
  candidate?: unknown
  errors?: GenerationValidationError[]
  callId?: string
}): ProviderGenerationRequest {
  const repair = input.operation === 'content_repair'
  const routing = input.generationInput.routingSnapshot.content
  const promptSnapshot = input.generationInput.promptSnapshot.content
  const promptVersionId = repair
    ? promptSnapshot.repairPromptVersionId
    : promptSnapshot.taskPromptVersionId
  if (!promptVersionId) {
    throw new Error('Content Repair Prompt 未冻结，不能创建修正请求')
  }
  return {
    callId: input.callId ?? randomUUID(),
    operation: input.operation,
    providerVersionId: input.generationInput.execution.providerVersionId,
    modelVersionId: input.generationInput.execution.modelVersionId,
    protocol: input.generationInput.execution.providerProtocol,
    model: routing.model,
    temperature: routing.temperature,
    timeoutMs: routing.timeoutMs,
    maxOutputTokens: routing.maxOutputTokens,
    ...(routing.thinking ? { thinking: routing.thinking } : {}),
    expectedSchema: 'generated-content.v1',
    systemPolicy: {
      version: input.generationInput.execution.platformPolicyVersion,
      content: input.generationInput.promptTemplates.systemPolicy,
    },
    prompt: {
      versionId: promptVersionId,
      content: repair
        ? renderContentRepairPrompt(
            input.generationInput.promptTemplates.repair,
            input.generationInput.promptTemplates.task,
            input.candidate,
            input.errors ?? [],
            input.generationInput.scheme.contentRules,
          )
        : input.generationInput.promptTemplates.task,
    },
    input: repair
      ? {
          contentInput: providerContentInput(input.generationInput),
          originalCandidate: input.candidate,
          validationErrors: input.errors ?? [],
        }
      : { contentInput: providerContentInput(input.generationInput) },
  }
}

function totalOrNull(values: Array<number | null>): number | null {
  return values.some((value) => value === null)
    ? null
    : values.reduce<number>((sum, value) => sum + (value ?? 0), 0)
}

export async function runGenerationStages(
  input: ContentGenerationExecutionSnapshot,
  provider: ContentGenerationAdapter,
  options: {
    signal?: AbortSignal
    shutdownSignal?: AbortSignal
    callbacks?: StageRunnerCallbacks
    resumeContent?: GeneratedContentOutput
    previousUsage?: GenerationUsageBaseline
    createCallId?: (operation: ProviderOperation) => string
  } = {},
): Promise<GenerationStagesResult> {
  const providerSignal = AbortSignal.any(
    [options.signal, options.shutdownSignal].filter((signal): signal is AbortSignal =>
      Boolean(signal),
    ),
  )
  const calls: RecordedProviderCall[] = []
  const previousUsage = options.previousUsage ?? {
    callCount: 0,
    unansweredCallCount: 0,
    totalTokens: 0,
    totalCostMicros: 0,
  }
  const callProvider = async (request: ProviderGenerationRequest): Promise<unknown> => {
    if (
      previousUsage.callCount + calls.length >= input.routingSnapshot.maxCalls ||
      previousUsage.unansweredCallCount >= input.routingSnapshot.executionPolicy.maxJobAttempts
    ) {
      throw new GenerationExecutionLimitError('CALL_LIMIT_EXCEEDED')
    }
    const settledTokens = calls.reduce(
      (total, call) =>
        total +
        (call.result.usage.inputTokens !== null && call.result.usage.outputTokens !== null
          ? call.result.usage.inputTokens + call.result.usage.outputTokens
          : estimateProviderRequestTokens(call.request)),
      0,
    )
    const requestInputTokens = estimateProviderRequestTokens({ ...request, maxOutputTokens: 0 })
    const availableOutputTokens =
      input.routingSnapshot.maxTotalTokens -
      previousUsage.totalTokens -
      settledTokens -
      requestInputTokens
    if (availableOutputTokens <= 0) {
      throw new GenerationExecutionLimitError('TOKEN_LIMIT_EXCEEDED')
    }
    const budgetedRequest =
      availableOutputTokens < request.maxOutputTokens
        ? { ...request, maxOutputTokens: availableOutputTokens }
        : request
    if (providerSignal.aborted) {
      throw new ProviderGenerationError({
        message: 'Content generation was cancelled before the Provider call',
        category: 'cancelled',
        retryable: false,
      })
    }
    await options.callbacks?.onProviderCallStarted?.(budgetedRequest, { signal: providerSignal })
    let completionRecorded = false
    try {
      const result = await provider.generate(budgetedRequest, { signal: providerSignal })
      const call = { request: budgetedRequest, result }
      calls.push(call)
      await options.callbacks?.onProviderCall?.(call)
      completionRecorded = true
      const route = input.routingSnapshot.content
      // Proxies may report a canonical model name instead of the requested alias.
      // Keep both identities in the recorded call; the frozen request stays authoritative.
      if (result.provider !== route.provider) {
        throw new ProviderGenerationError({
          message: 'Provider returned an identity that differs from the frozen route',
          category: 'rejected',
          retryable: false,
          supplierRequestId: result.supplierRequestId,
        })
      }
      if (options.signal?.aborted) {
        throw new ProviderGenerationError({
          message: 'Content generation was cancelled after the Provider call was metered',
          category: 'cancelled',
          retryable: false,
          supplierRequestId: result.supplierRequestId,
        })
      }
      return result.value
    } catch (error) {
      if (error instanceof GenerationExecutionLimitError) throw error
      if (!completionRecorded)
        await options.callbacks?.onProviderCallFailed?.(budgetedRequest, error)
      throw error
    }
  }

  const gateErrors = (
    result: ReturnType<typeof validateGeneratedContentCandidate>,
  ): GenerationValidationError[] => {
    if (!result.success) return []
    const senseErrors = senseAllocationErrors(result.data, input)
    try {
      const modules = buildContentModulesV2(input, result.data.lexical, result.data.exercise)
      return [...qualityGateErrors(input.word.lemma, modules), ...senseErrors]
    } catch {
      // A package that cannot be built fails at the real compile step below.
      return senseErrors
    }
  }

  const reportDiagnostics = async (errors: GenerationValidationError[]) => {
    const call = calls.at(-1)
    if (!call || (errors.length === 0 && !call.result.syntaxRepairCount)) return
    await options.callbacks?.onProviderCallDiagnostics?.({
      callId: call.request.callId,
      responseText: call.result.responseText ?? null,
      validationErrors: errors,
    })
  }

  let output: GeneratedContentOutput
  let repairCount = 0
  if (options.resumeContent) {
    const canonicalResume = canonicalizeGeneratedContentCandidate(options.resumeContent, input)
    const resumed = validateGeneratedContentCandidate(canonicalResume, input)
    if (!resumed.success)
      return { status: 'failed', stage: 'content', errors: resumed.errors, calls }
    output = balanceAnswerPositions(resumed.data, input)
  } else {
    await options.callbacks?.onStageStarted?.('content')
    let candidate = await callProvider(
      requestFor({
        generationInput: input,
        operation: 'content_generate',
        callId: options.createCallId?.('content_generate'),
      }),
    )
    candidate = canonicalizeGeneratedContentCandidate(candidate, input)
    let validation = validateGeneratedContentCandidate(candidate, input)
    let problems = [...validation.errors, ...gateErrors(validation)]
    await reportDiagnostics(problems)
    if (
      problems.length > 0 &&
      problems.every((error) => error.repairable) &&
      input.promptSnapshot.content.repairPromptVersionId &&
      input.routingSnapshot.executionPolicy.maxRepairAttemptsPerStage > 0
    ) {
      repairCount = 1
      const beforeRepair = validation
      candidate = await callProvider(
        requestFor({
          generationInput: input,
          operation: 'content_repair',
          candidate,
          errors: problems,
          callId: options.createCallId?.('content_repair'),
        }),
      )
      candidate = canonicalizeGeneratedContentCandidate(candidate, input)
      validation = validateGeneratedContentCandidate(candidate, input)
      problems = [...validation.errors, ...gateErrors(validation)]
      await reportDiagnostics(problems)
      // A repair asked only for quality fixes must not cost an already valid draft: keep the
      // original, which is saved and graded with its remaining quality findings.
      if (!validation.success && beforeRepair.success) validation = beforeRepair
    }
    if (!validation.success) {
      await options.callbacks?.onStageFailed?.('content', validation.errors, repairCount)
      return { status: 'failed', stage: 'content', errors: validation.errors, calls }
    }
    output = balanceAnswerPositions(validation.data, input)
    await options.callbacks?.onStageSucceeded?.('content', output, repairCount)
  }

  let packageValue: ContentPackageV2
  try {
    packageValue = compileContentPackageV2({
      generationInput: input,
      lexical: output.lexical,
      exercise: output.exercise,
      usage: {
        providerCallIds: calls.map((call) => call.request.callId),
        contentRepairCount: repairCount,
        totalInputTokens: totalOrNull(calls.map((call) => call.result.usage.inputTokens)),
        totalOutputTokens: totalOrNull(calls.map((call) => call.result.usage.outputTokens)),
        totalCacheTokens: totalOrNull(calls.map((call) => call.result.usage.cacheTokens)),
        totalCostMicros: totalOrNull(calls.map((call) => call.result.billedCostMicros)),
        totalLatencyMs: calls.reduce((sum, call) => sum + call.result.latencyMs, 0),
      },
    })
  } catch (error) {
    // Validated content that still cannot be sealed into a package is a deterministic defect:
    // fail the run instead of letting the Worker crash and leave the Job running.
    const errors: GenerationValidationError[] = [
      {
        code: 'CONTENT_PACKAGE_INVALID',
        path: '',
        message: `内容通过校验但无法组装成内容包：${error instanceof Error ? error.message : String(error)}`,
        repairable: false,
      },
    ]
    await options.callbacks?.onStageFailed?.('content', errors, repairCount)
    return { status: 'failed', stage: 'content', errors, calls }
  }
  return { status: 'succeeded', package: packageValue, calls }
}
