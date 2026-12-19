import { APICallError, generateText } from 'ai'
import { createGovernedLanguageModel } from '@/modules/content/generation/llm-model'

export type MinimalCallProtocol = 'openai-compatible' | 'openai-responses' | 'anthropic'

export type MinimalProviderCallResult =
  | { outcome: 'succeeded' }
  | { outcome: 'unauthorized'; httpStatus: 401 | 403; officialClientOnly: boolean }
  | { outcome: 'failed'; httpStatus: number | null }

/**
 * The smallest output limit each protocol accepts. The Responses API rejects a limit below 16;
 * the chat and Anthropic Messages protocols accept 1.
 */
export const MINIMAL_CALL_MAX_OUTPUT_TOKENS: Record<MinimalCallProtocol, number> = {
  'openai-compatible': 1,
  'openai-responses': 16,
  anthropic: 1,
}

const MINIMAL_CALL_PROMPT = 'Reply with OK.'

// Relays that only serve official clients say so in the error body, for example
// "This account only allows Codex official clients".
const OFFICIAL_CLIENT_ONLY_PATTERN = /\bofficial\s+(?:[\w-]+\s+){0,2}clients?\b/iu

export function saysOfficialClientsOnly(responseBody: string | undefined): boolean {
  return Boolean(responseBody && OFFICIAL_CLIENT_ONLY_PATTERN.test(responseBody))
}

/**
 * Sends one real generation request with the smallest output limit, so a connection check can
 * tell a usable key from one whose model list works but whose calls are refused (ADR 0116 §10).
 * Only the HTTP status and whether the upstream names official clients are read from a failure;
 * the answer text is discarded.
 */
export async function sendMinimalProviderCall(input: {
  protocol: MinimalCallProtocol
  baseUrl: string
  apiKey: string
  supplierModelId: string
  fetcher?: typeof fetch
  signal?: AbortSignal
}): Promise<MinimalProviderCallResult> {
  try {
    await generateText({
      model: createGovernedLanguageModel({
        protocol: input.protocol,
        baseUrl: input.baseUrl,
        apiKey: input.apiKey,
        providerName: 'connection-check',
        model: input.supplierModelId,
        ...(input.fetcher ? { fetcher: input.fetcher } : {}),
      }),
      prompt: MINIMAL_CALL_PROMPT,
      maxOutputTokens: MINIMAL_CALL_MAX_OUTPUT_TOKENS[input.protocol],
      maxRetries: 0,
      abortSignal: input.signal,
      ...(input.protocol === 'openai-responses'
        ? { providerOptions: { openai: { store: false } } }
        : {}),
    })
    return { outcome: 'succeeded' }
  } catch (error) {
    if (APICallError.isInstance(error)) {
      const status = error.statusCode ?? null
      if (status === 401 || status === 403) {
        return {
          outcome: 'unauthorized',
          httpStatus: status,
          officialClientOnly: saysOfficialClientsOnly(error.responseBody),
        }
      }
      return { outcome: 'failed', httpStatus: status }
    }
    // Timeouts, network errors and unreadable answers say nothing about the key.
    return { outcome: 'failed', httpStatus: null }
  }
}
