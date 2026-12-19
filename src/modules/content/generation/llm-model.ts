import { createAnthropic } from '@ai-sdk/anthropic'
import { createOpenAI } from '@ai-sdk/openai'
import type { LanguageModel } from 'ai'

export type GovernedLlmProtocol = 'openai-compatible' | 'openai-responses' | 'anthropic'

function anthropicBaseUrl(baseUrl: string): string {
  const normalized = baseUrl.replace(/\/$/u, '')
  if (normalized.endsWith('/v1/messages')) return normalized.slice(0, -'/messages'.length)
  return normalized.endsWith('/v1') ? normalized : `${normalized}/v1`
}

function openAiBaseUrl(
  baseUrl: string,
  protocol: 'openai-compatible' | 'openai-responses',
): string {
  const normalized = baseUrl.replace(/\/$/u, '')
  const endpoint = protocol === 'openai-responses' ? '/responses' : '/chat/completions'
  return normalized.endsWith(endpoint) ? normalized.slice(0, -endpoint.length) : normalized
}

export function createGovernedLanguageModel(input: {
  protocol: GovernedLlmProtocol
  baseUrl: string
  apiKey: string
  providerName: string
  model: string
  fetcher?: typeof fetch
}): LanguageModel {
  const fetcher = input.fetcher ?? fetch
  if (input.protocol === 'anthropic') {
    const provider = createAnthropic({
      apiKey: input.apiKey,
      baseURL: anthropicBaseUrl(input.baseUrl),
      fetch: fetcher,
      name: input.providerName,
    })
    return provider(input.model)
  }
  const provider = createOpenAI({
    apiKey: input.apiKey,
    baseURL: openAiBaseUrl(input.baseUrl, input.protocol),
    fetch: fetcher,
    name: input.providerName,
  })
  return input.protocol === 'openai-responses'
    ? provider.responses(input.model)
    : provider.chat(input.model)
}
