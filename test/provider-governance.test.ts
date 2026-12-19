import { describe, expect, it } from 'vitest'
import { cliBridgeBaseUrl, inspectCliBridge } from '@/modules/content/generation/cli-bridge-client'
import {
  normalizeProviderBaseUrl,
  promptBundleVersionInputSchema,
  templateVariables,
} from '@/modules/content/generation/governance-contracts'

describe('provider governance contracts', () => {
  it('normalizes provider endpoints without allowing embedded credentials or query secrets', () => {
    expect(normalizeProviderBaseUrl('https://provider.example/v1///')).toBe(
      'https://provider.example/v1',
    )
    expect(() => normalizeProviderBaseUrl('https://user:key@provider.example/v1')).toThrow(
      /不能包含凭证/u,
    )
    expect(() => normalizeProviderBaseUrl('https://provider.example/v1?key=secret')).toThrow(
      /不能包含凭证/u,
    )
  })

  it('extracts only declared template placeholders and keeps Prompt input strict', () => {
    expect(templateVariables('{{ message }} / {{conversation}} / {{ message }}')).toEqual([
      'message',
      'conversation',
      'message',
    ])
    const parsed = promptBundleVersionInputSchema.safeParse({
      code: 'scheme-chat',
      operation: 'scheme_chat',
      taskPromptTemplate: '{{message}} {{conversation}}',
      repairPromptTemplate: '{{candidate}} {{errors}}',
      variableAllowlist: ['message', 'conversation'],
      repairVariableAllowlist: ['candidate', 'errors'],
      inputSchemaVersion: 'scheme-agent-input.v1',
      outputSchemaVersion: 'scheme-agent-analysis.v1',
      maxRepairAttempts: 1,
      unexpected: 'not allowed',
    })
    expect(parsed.success).toBe(false)
  })
})

describe('CLI Bridge connection checks', () => {
  const connection = { baseUrl: 'http://127.0.0.1:3103', apiKey: 'bridge-test-key' }
  it('accepts loopback and private origins only', () => {
    expect(cliBridgeBaseUrl(connection.baseUrl)).toBe(connection.baseUrl)
    expect(cliBridgeBaseUrl('https://192.168.4.20:3103/')).toBe('https://192.168.4.20:3103')
    for (const endpoint of [
      'https://4.4.4.4',
      'https://example.com',
      'http://localhost/private',
      'http://user@localhost',
      'http://localhost?t=1',
    ]) {
      expect(() => cliBridgeBaseUrl(endpoint)).toThrow()
    }
  })

  it('distinguishes a missing CLI, refused account, invalid token and unreachable service', async () => {
    for (const [status, errorCode] of [
      [403, 'CLI_BRIDGE_UPSTREAM_REFUSED'],
      [401, 'CLI_BRIDGE_TOKEN_INVALID'],
      [503, 'CLI_BRIDGE_CLI_UNAVAILABLE'],
    ] as const) {
      await expect(
        inspectCliBridge(connection, async () =>
          Response.json(
            {
              engine: 'codex',
              authMode: 'cli-login',
              cliVersion: null,
              upstreamIdentity: 'account',
              readiness: 'cli_unavailable',
            },
            { status },
          ),
        ),
      ).resolves.toMatchObject({ status: 'failed', errorCode })
    }
    await expect(
      inspectCliBridge(connection, async () => {
        throw new TypeError('socket closed')
      }),
    ).resolves.toMatchObject({ status: 'failed', errorCode: 'CLI_BRIDGE_UNREACHABLE' })
  })
})
