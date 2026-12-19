import { describe, expect, it, vi } from 'vitest'
import { TtsProviderError } from '@/modules/content/tts/provider-error'
import {
  assertTencentCloudTtsBaseUrl,
  buildTencentCloudTextToVoiceRequest,
  mapTencentCloudTtsError,
  parseTencentCloudTtsCredentials,
  TencentCloudTtsProvider,
  tencentCloudTtsCredentialsHint,
} from '@/modules/content/tts/tencent-cloud-tts-provider'

function mp3Fixture(frameCount = 2): Buffer {
  const frameLength = 417
  return Buffer.concat(
    Array.from({ length: frameCount }, () => {
      const frame = Buffer.alloc(frameLength)
      frame.set([0xff, 0xfb, 0x90, 0x00], 0)
      return frame
    }),
  )
}

const credentials = JSON.stringify({
  secretId: 'AKID-fixture-secret-id',
  secretKey: 'fixture-secret-key',
  region: 'ap-guangzhou',
})

describe('Tencent Cloud TTS Provider', () => {
  it('accepts only the official endpoint and structured credentials', () => {
    expect(assertTencentCloudTtsBaseUrl('https://tts.tencentcloudapi.com')).toBe(
      'https://tts.tencentcloudapi.com',
    )
    expect(parseTencentCloudTtsCredentials(credentials)).toEqual({
      secretId: 'AKID-fixture-secret-id',
      secretKey: 'fixture-secret-key',
      region: 'ap-guangzhou',
    })
    expect(tencentCloudTtsCredentialsHint(credentials)).toBe('t-id')

    expect(() => assertTencentCloudTtsBaseUrl('https://example.com')).toThrow('必须使用官方')
    expect(() =>
      assertTencentCloudTtsBaseUrl('https://tts.tencentcloudapi.com?SecretId=copied'),
    ).toThrow('必须使用官方')
    expect(() => parseTencentCloudTtsCredentials('{"secretId":"short"}')).toThrow('凭证字段不完整')
  })

  it('maps normalized English text and a numeric VoiceType to TextToVoice', async () => {
    const audio = mp3Fixture()
    const transport = vi.fn(async (input) => {
      expect(input.endpoint).toBe('https://tts.tencentcloudapi.com')
      expect(input.credentials).toMatchObject({
        secretId: 'AKID-fixture-secret-id',
        region: 'ap-guangzhou',
      })
      expect(input.request).toEqual({
        Text: 'Café\nreading.',
        SessionId: 'fixture-call',
        VoiceType: 101016,
        PrimaryLanguage: 2,
        SampleRate: 16000,
        Codec: 'mp3',
        Volume: 0,
        Speed: 0,
        ModelType: 1,
        EnableSubtitle: false,
      })
      return {
        Audio: audio.toString('base64'),
        SessionId: 'fixture-call',
        RequestId: 'tencent-request-id',
      }
    })
    const provider = new TencentCloudTtsProvider({
      providerCode: 'tencent-cloud-fixture',
      baseUrl: 'https://tts.tencentcloudapi.com',
      credentials,
      transport,
    })

    const result = await provider.synthesize({
      requestId: 'fixture-call',
      text: '  Cafe\u0301\r\nreading.  ',
      language: 'en',
      voiceCode: '101016',
    })

    expect(transport).toHaveBeenCalledOnce()
    expect(result).toMatchObject({
      mimeType: 'audio/mpeg',
      providerRequestId: 'tencent-request-id',
      usage: {
        inputCharacters: 13,
        inputBytes: 14,
        providerReportedTextBytes: null,
      },
    })
    expect(result.bytes).toEqual(audio)
    expect(result.durationMs).toBeGreaterThan(0)
  })

  it('rejects invalid VoiceType and text over the synchronous English limit', () => {
    const baseRequest = {
      requestId: 'fixture-call',
      text: 'Voice test.',
      language: 'en' as const,
      voiceCode: '101016',
    }
    expect(() =>
      buildTencentCloudTextToVoiceRequest({ ...baseRequest, voiceCode: 'female-en' }),
    ).toThrow('数字 VoiceType')
    expect(() =>
      buildTencentCloudTextToVoiceRequest({ ...baseRequest, text: 'a'.repeat(501) }),
    ).toThrow('1-500')
  })

  it.each([
    ['LimitExceeded.AccessLimit', 'rate_limited', true],
    ['UnsupportedOperation.PkgExhausted', 'quota_exhausted', false],
    ['AuthFailure.SecretIdNotFound', 'authentication', false],
    ['RequestTimeout', 'timeout', true],
    ['InternalError.Error', 'unavailable', true],
    ['InvalidParameterValue.VoiceType', 'invalid_request', false],
    ['Unexpected.SupplierError', 'unknown', false],
  ] as const)('maps supplier error %s to a stable category', (code, category, retryable) => {
    const error = Object.assign(new Error('supplier detail must remain private'), {
      code,
      requestId: 'supplier-request-id',
    })
    const mapped = mapTencentCloudTtsError(error)
    expect(mapped).toBeInstanceOf(TtsProviderError)
    expect(mapped).toMatchObject({
      category,
      retryable,
      supplierRequestId: 'supplier-request-id',
    })
    expect(mapped.code).toMatch(/^TENCENT_CLOUD_/u)
    expect(mapped.message).not.toContain('supplier detail')
  })

  it('rejects invalid audio without exposing credentials or supplier messages', async () => {
    const provider = new TencentCloudTtsProvider({
      providerCode: 'tencent-cloud-fixture',
      baseUrl: 'https://tts.tencentcloudapi.com',
      credentials,
      async transport() {
        return {
          Audio: Buffer.from('not-mp3').toString('base64'),
          RequestId: 'tencent-request-id',
        }
      },
    })
    await expect(
      provider.synthesize({
        requestId: 'fixture-invalid-audio',
        text: 'Safe error.',
        language: 'en',
        voiceCode: '101016',
      }),
    ).rejects.toMatchObject({
      code: 'TENCENT_CLOUD_MP3_INVALID',
      category: 'invalid_response',
      retryable: false,
    })
  })
})
