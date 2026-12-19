import { describe, expect, it } from 'vitest'
import {
  decryptProviderApiKey,
  encryptProviderApiKey,
  providerApiKeyHint,
} from '@/modules/content/generation/provider-secret'

const encryptionKey = Buffer.alloc(32, 7).toString('base64')

describe('provider API key encryption', () => {
  it('round-trips without storing the plaintext in the envelope', () => {
    const apiKey = 'sk-provider-secret-value'
    const encrypted = encryptProviderApiKey(apiKey, encryptionKey)

    expect(encrypted).toMatch(/^v1\.[^.]+\.[^.]+\.[^.]+$/u)
    expect(encrypted).not.toContain(apiKey)
    expect(decryptProviderApiKey(encrypted, encryptionKey)).toBe(apiKey)
    expect(providerApiKeyHint(apiKey)).toBe('alue')
  })

  it('rejects decryption with a different master key', () => {
    const encrypted = encryptProviderApiKey('anthropic-secret', encryptionKey)
    const wrongKey = Buffer.alloc(32, 9).toString('base64')

    expect(() => decryptProviderApiKey(encrypted, wrongKey)).toThrow(
      '供应商密钥无法解密，请检查系统加密主密钥',
    )
  })
})
