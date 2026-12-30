import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const algorithm = 'aes-256-gcm'
const envelopeVersion = 'v1'

export class ProviderSecretError extends Error {
  override readonly name = 'ProviderSecretError'
}

function encryptionKey(rawKey = process.env.PROVIDER_SECRET_ENCRYPTION_KEY): Buffer {
  if (!rawKey) {
    throw new ProviderSecretError('系统尚未配置供应商密钥加密主密钥，请联系运维完成初始化')
  }
  const key = Buffer.from(rawKey, 'base64')
  if (
    key.length !== 32 ||
    key.toString('base64').replace(/=+$/u, '') !== rawKey.replace(/=+$/u, '')
  ) {
    throw new ProviderSecretError('供应商密钥加密主密钥格式不正确，必须是 32 字节 Base64 值')
  }
  return key
}

export function createProviderSecretCodec(context: string) {
  const authenticationContext = Buffer.from(context, 'utf8')
  function encrypt(apiKey: string, rawKey?: string): string {
    const iv = randomBytes(12)
    const cipher = createCipheriv(algorithm, encryptionKey(rawKey), iv)
    cipher.setAAD(authenticationContext)
    const ciphertext = Buffer.concat([cipher.update(apiKey, 'utf8'), cipher.final()])
    const authenticationTag = cipher.getAuthTag()
    return [
      envelopeVersion,
      iv.toString('base64url'),
      authenticationTag.toString('base64url'),
      ciphertext.toString('base64url'),
    ].join('.')
  }

  function decrypt(envelope: string, rawKey?: string): string {
    const [version, encodedIv, encodedTag, encodedCiphertext, extra] = envelope.split('.')
    if (
      version !== envelopeVersion ||
      !encodedIv ||
      !encodedTag ||
      !encodedCiphertext ||
      extra !== undefined
    ) {
      throw new ProviderSecretError('供应商密钥密文格式不正确')
    }
    try {
      const decipher = createDecipheriv(
        algorithm,
        encryptionKey(rawKey),
        Buffer.from(encodedIv, 'base64url'),
      )
      decipher.setAAD(authenticationContext)
      decipher.setAuthTag(Buffer.from(encodedTag, 'base64url'))
      return Buffer.concat([
        decipher.update(Buffer.from(encodedCiphertext, 'base64url')),
        decipher.final(),
      ]).toString('utf8')
    } catch (error) {
      if (error instanceof ProviderSecretError) throw error
      throw new ProviderSecretError('供应商密钥无法解密，请检查系统加密主密钥')
    }
  }

  return { encrypt, decrypt }
}

export const { encrypt: encryptProviderApiKey, decrypt: decryptProviderApiKey } =
  createProviderSecretCodec('contexta:generation-provider-api-key:v1')

export function providerApiKeyHint(apiKey: string): string {
  return apiKey.slice(-4)
}
