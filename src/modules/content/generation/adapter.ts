import type { GenerationInput } from '@/modules/content/generation/contracts'
import type { GenerationValidationError } from '@/modules/content/generation/validation'
import type { ThinkingOverride } from './thinking-modes'

export const providerOperations = ['content_generate', 'content_repair'] as const

export type ProviderOperation = (typeof providerOperations)[number]

export type ProviderContentInput = {
  word: Pick<GenerationInput['word'], 'lemma' | 'normalizedLemma' | 'selectedSenseHints'>
  scheme: Pick<GenerationInput['scheme'], 'goal' | 'targetPurposes' | 'contentRules'>
  approvedContexts: Array<
    Pick<GenerationInput['approvedContexts'][number], 'type' | 'body' | 'licenseBasis'>
  >
}

export type ProviderGenerationRequest = {
  callId: string
  operation: ProviderOperation
  providerVersionId: string
  modelVersionId: string
  protocol: 'openai-compatible' | 'openai-responses' | 'anthropic' | 'cli-bridge' | 'mock'
  model: string
  temperature: number
  timeoutMs: number
  maxOutputTokens: number
  /** Frozen with the batch; absent leaves the thinking level to the model. */
  thinking?: ThinkingOverride
  expectedSchema: 'generated-content.v1'
  systemPolicy: { version: string; content: string }
  prompt: { versionId: string; content: string }
  input:
    | { contentInput: ProviderContentInput }
    | {
        contentInput: ProviderContentInput
        originalCandidate: unknown
        validationErrors: GenerationValidationError[]
      }
}

export type ProviderGenerateOptions = {
  signal?: AbortSignal
}

export type ProviderTokenUsage = {
  inputTokens: number | null
  outputTokens: number | null
  cacheTokens: number | null
  cacheReadTokens: number | null
  cacheWriteTokens: number | null
  /** Part of outputTokens; null when the supplier did not report it. */
  reasoningTokens: number | null
}

export type ProviderGenerationResult = {
  value: unknown
  provider: string
  model: string
  supplierRequestId: string | null
  finishReason: string | null
  usage: ProviderTokenUsage
  billedCostMicros: number | null
  billedCurrency: string | null
  costSource: 'provider_reported' | 'estimated' | 'unknown'
  priceCatalogVersionId: string | null
  startedAt: string
  completedAt: string
  latencyMs: number
  /** Milliseconds from the call start; absent when the Provider path does not measure it. */
  responseHeadersMs?: number | null
  firstContentMs?: number | null
  metadata: Record<string, string | number | boolean | null>
  /** Public answer text as the model wrote it; never reasoning, headers or credentials. */
  responseText?: string | null
  syntaxRepairCount?: number
}

export type ProviderErrorCategory =
  | 'timeout'
  | 'rate_limited'
  | 'unavailable'
  | 'invalid_response'
  | 'rejected'
  | 'cancelled'
  | 'unknown'

export class ProviderGenerationError extends Error {
  readonly category: ProviderErrorCategory
  readonly retryable: boolean
  readonly supplierRequestId: string | null
  readonly responseHeadersMs: number | null
  /**
   * The request never reached the Provider (connection refused, unknown host, no route), so no
   * tokens were spent. Only `unavailable` errors carry it; the Worker defers such a Run instead of
   * spending a retry attempt (ADR 0116 §9).
   */
  readonly unreachable: boolean

  constructor(input: {
    message: string
    category: ProviderErrorCategory
    retryable: boolean
    supplierRequestId?: string | null
    responseHeadersMs?: number | null
    unreachable?: boolean
  }) {
    super(input.message)
    this.name = 'ProviderGenerationError'
    this.category = input.category
    this.retryable = input.retryable
    this.supplierRequestId = input.supplierRequestId ?? null
    this.responseHeadersMs = input.responseHeadersMs ?? null
    this.unreachable = input.category === 'unavailable' && input.unreachable === true
  }
}

export interface ContentGenerationAdapter {
  generate(
    request: ProviderGenerationRequest,
    options: ProviderGenerateOptions,
  ): Promise<ProviderGenerationResult>
}
