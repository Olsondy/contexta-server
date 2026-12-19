import { describe, expect, it, vi } from 'vitest'
import {
  saysOfficialClientsOnly,
  sendMinimalProviderCall,
} from '@/modules/content/generation/provider-minimal-call'

const officialOnlyBody = JSON.stringify({
  error: { message: 'This account only allows Codex official clients', type: 'forbidden' },
})

function call(
  protocol: 'openai-compatible' | 'openai-responses' | 'anthropic',
  fetcher: typeof fetch,
) {
  return sendMinimalProviderCall({
    protocol,
    baseUrl: 'https://relay.example/v1',
    apiKey: 'server-only-key',
    supplierModelId: 'gpt-test',
    fetcher,
  })
}

describe('minimal provider call', () => {
  it.each([
    ['openai-compatible', 'https://relay.example/v1/chat/completions', 'max_tokens', 1],
    ['openai-responses', 'https://relay.example/v1/responses', 'max_output_tokens', 16],
    ['anthropic', 'https://relay.example/v1/messages', 'max_tokens', 1],
  ] as const)(
    'sends one %s request with the smallest output limit',
    async (protocol, url, field, limit) => {
      const fetcher = vi.fn<typeof fetch>(
        async () => new Response(officialOnlyBody, { status: 403 }),
      )
      await expect(call(protocol, fetcher)).resolves.toEqual({
        outcome: 'unauthorized',
        httpStatus: 403,
        officialClientOnly: true,
      })
      expect(fetcher).toHaveBeenCalledTimes(1)
      const [requestUrl, init] = fetcher.mock.calls[0] ?? []
      expect(String(requestUrl)).toBe(url)
      const body = JSON.parse(String(init?.body))
      expect(body.model).toBe('gpt-test')
      expect(body[field]).toBe(limit)
      if (protocol === 'openai-responses') expect(body.store).toBe(false)
    },
  )

  it('separates an invalid key from a client-only refusal', async () => {
    await expect(
      call(
        'openai-compatible',
        async () =>
          new Response(JSON.stringify({ error: { message: 'Incorrect API key provided' } }), {
            status: 401,
          }),
      ),
    ).resolves.toEqual({ outcome: 'unauthorized', httpStatus: 401, officialClientOnly: false })
  })

  it('treats other failures as saying nothing about the key', async () => {
    await expect(
      call('openai-compatible', async () => new Response('busy', { status: 429 })),
    ).resolves.toEqual({ outcome: 'failed', httpStatus: 429 })
    await expect(
      call('openai-compatible', async () => {
        throw new TypeError('fetch failed')
      }),
    ).resolves.toEqual({ outcome: 'failed', httpStatus: null })
  })

  it('accepts a successful answer', async () => {
    await expect(
      call('openai-compatible', async () =>
        Response.json({
          id: 'chatcmpl-1',
          object: 'chat.completion',
          created: 1,
          model: 'gpt-test',
          choices: [
            { index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'length' },
          ],
          usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
        }),
      ),
    ).resolves.toEqual({ outcome: 'succeeded' })
  })

  it('recognises the wording relays use for client-only accounts', () => {
    expect(saysOfficialClientsOnly(officialOnlyBody)).toBe(true)
    expect(saysOfficialClientsOnly('Only official clients are allowed')).toBe(true)
    expect(saysOfficialClientsOnly('{"error":"invalid api key"}')).toBe(false)
    expect(saysOfficialClientsOnly(undefined)).toBe(false)
  })
})
