// Input + output across one word's execution, including its bounded Repair.
// Only new proposals freeze this default; existing snapshots remain immutable.
export const DEFAULT_GENERATION_MAX_TOTAL_TOKENS = 500_000

export type GenerationScopeCallUsage = {
  status: string
  inputTokens: number | null
  outputTokens: number | null
  metadata: Record<string, unknown>
}

export type GenerationScopeReservation = {
  reservedTokens: number
  maxTokens: number
}

function nonNegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null
}

function reservedValue(call: GenerationScopeCallUsage, key: string): number {
  return nonNegativeInteger(call.metadata[key]) ?? 0
}

export function estimateProviderRequestTokens(request: {
  maxOutputTokens: number
  systemPolicy: { content: string }
  prompt: { content: string }
  input: unknown
}): number {
  const serializedInput = JSON.stringify(request.input)
  const inputBytes = Buffer.byteLength(
    `${request.systemPolicy.content}${request.prompt.content}${serializedInput}`,
    'utf8',
  )
  return request.maxOutputTokens + Math.ceil(inputBytes / 4)
}

/**
 * Whether a call came back with a response. Calls lost to a timeout, a dropped connection or a
 * worker restart return nothing, so they do not use up the generate-and-repair call budget;
 * the job attempt limit bounds them instead.
 */
export function generationCallAnswered(call: GenerationScopeCallUsage): boolean {
  return call.status === 'succeeded' || call.outputTokens !== null
}

/**
 * Whether a call could not connect to its Provider at all. Such a call spent nothing, so it uses
 * no tokens and no attempt; the Run is deferred until the Provider answers again.
 */
export function generationCallUnreachable(
  call: Pick<GenerationScopeCallUsage, 'metadata'>,
): boolean {
  return call.metadata.providerUnreachable === true
}

export function generationCallTokenUsage(call: GenerationScopeCallUsage): number {
  if (generationCallUnreachable(call)) return 0
  return call.inputTokens !== null && call.outputTokens !== null
    ? call.inputTokens + call.outputTokens
    : reservedValue(call, 'reservedTokens')
}

// Deferral waits start where TTS waits for its unreachable provider (30 s), then double for
// every further unreachable call in a row, up to 5 minutes. There is no deferral limit: the
// Run stays pending with its reason until the Provider answers or the Batch is cancelled.
export const PROVIDER_UNREACHABLE_DEFER_BASE_MS = 30_000
export const PROVIDER_UNREACHABLE_DEFER_MAX_MS = 5 * 60_000

export function providerUnreachableDeferralMs(consecutiveUnreachableCalls: number): number {
  const doublings = Math.max(0, Math.min(consecutiveUnreachableCalls - 1, 10))
  return Math.min(
    PROVIDER_UNREACHABLE_DEFER_MAX_MS,
    PROVIDER_UNREACHABLE_DEFER_BASE_MS * 2 ** doublings,
  )
}

export function generationScopeTokenLimitExceeded(
  calls: GenerationScopeCallUsage[],
  reservation: GenerationScopeReservation,
): boolean {
  const usedTokens = calls.reduce((total, call) => total + generationCallTokenUsage(call), 0)
  return usedTokens + reservation.reservedTokens > reservation.maxTokens
}
