import { describe, expect, it, vi } from 'vitest'
import {
  assertIflytekBaseUrl,
  buildIflytekAuthorization,
  IflytekWebApiTtsProvider,
  inspectMp3,
  parseIflytekFrames,
  TtsProviderError,
} from '@/modules/content/tts/iflytek-webapi-provider'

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

function response(input: {
  audio?: Uint8Array
  status: 1 | 2
  code?: number
  sid?: string
  ced?: string
}): string {
  return JSON.stringify({
    code: input.code ?? 0,
    message: input.code ? 'redacted supplier error' : 'success',
    sid: input.sid ?? 'tts_fixture_request',
    data: {
      ...(input.audio ? { audio: Buffer.from(input.audio).toString('base64') } : {}),
      status: input.status,
      ced: input.ced ?? '16',
    },
  })
}

describe('iFLYTEK WebAPI TTS Provider', () => {
  it('builds both documented authentication modes without changing the official endpoint', () => {
    const apiPassword = buildIflytekAuthorization({
      baseUrl: 'wss://tts-api.xfyun.cn/v2/tts',
      credentials: {
        authType: 'api-password',
        appId: 'fixture-app',
        apiPassword: 'fixture-password',
      },
      now: new Date('2026-09-15T04:00:00.000Z'),
    })
    expect(apiPassword).toEqual({
      url: 'wss://tts-api.xfyun.cn/v2/tts',
      headers: { 'x-api-key': 'fixture-password' },
    })

    const hmac = buildIflytekAuthorization({
      baseUrl: 'wss://tts-api.xfyun.cn/v2/tts',
      credentials: {
        authType: 'hmac-sha256',
        appId: 'fixture-app',
        apiKey: 'fixture-api-key',
        apiSecret: 'fixture-api-secret',
      },
      now: new Date('2026-09-15T04:00:00.000Z'),
    })
    const signedUrl = new URL(hmac.url)
    expect(hmac.headers).toEqual({})
    expect(signedUrl.origin + signedUrl.pathname).toBe('wss://tts-api.xfyun.cn/v2/tts')
    expect(signedUrl.searchParams.get('date')).toBe('Tue, 15 Sep 2026 04:00:00 GMT')
    expect(signedUrl.searchParams.get('host')).toBe('tts-api.xfyun.cn')
    const authorization = Buffer.from(
      signedUrl.searchParams.get('authorization') ?? '',
      'base64',
    ).toString('utf8')
    expect(authorization).toContain('api_key="fixture-api-key"')
    expect(authorization).toContain('headers="host date request-line"')
    expect(authorization).toContain('signature="')
    expect(authorization).not.toContain('fixture-api-secret')
  })

  it('rejects non-official endpoints before credentials could be sent', () => {
    expect(() => assertIflytekBaseUrl('wss://example.com/v2/tts')).toThrow('必须使用官方')
    expect(() =>
      assertIflytekBaseUrl('wss://tts-api.xfyun.cn/v2/tts?authorization=copied'),
    ).toThrow('必须使用官方')
  })

  it('maps normalized English text and the frozen supplier voice to one MP3 request', async () => {
    const audio = mp3Fixture()
    const transport = vi.fn(async (input: { payload: string }) => {
      const payload = JSON.parse(input.payload)
      expect(payload).toMatchObject({
        common: { app_id: 'fixture-app' },
        business: {
          aue: 'lame',
          sfl: 1,
          auf: 'audio/L16;rate=16000',
          vcn: 'fixture-british-voice',
          tte: 'UTF8',
        },
        data: { status: 2 },
      })
      expect(Buffer.from(payload.data.text, 'base64').toString('utf8')).toBe('Café\nreading.')
      return [
        response({ audio: audio.subarray(0, 417), status: 1, ced: '8' }),
        response({ audio: audio.subarray(417), status: 2, ced: '15' }),
      ]
    })
    const provider = new IflytekWebApiTtsProvider({
      providerCode: 'iflytek-fixture',
      baseUrl: 'wss://tts-api.xfyun.cn/v2/tts',
      credentials: JSON.stringify({
        authType: 'api-password',
        appId: 'fixture-app',
        apiPassword: 'fixture-password',
      }),
      transport,
    })
    const result = await provider.synthesize({
      requestId: 'fixture-call',
      text: '  Cafe\u0301\r\nreading.  ',
      language: 'en',
      voiceCode: 'fixture-british-voice',
    })
    expect(transport).toHaveBeenCalledOnce()
    expect(result.mimeType).toBe('audio/mpeg')
    expect(result.providerRequestId).toBe('tts_fixture_request')
    expect(result.bytes).toEqual(audio)
    expect(result.durationMs).toBeGreaterThan(0)
    expect(result.usage).toEqual({
      inputCharacters: 13,
      inputBytes: 14,
      providerReportedTextBytes: 15,
    })
  })

  it.each([
    [11202, 'rate_limited', true],
    [11201, 'quota_exhausted', false],
    [11200, 'authentication', false],
    [10200, 'timeout', true],
    [11503, 'unavailable', true],
    [10163, 'invalid_request', false],
  ] as const)('maps supplier error %i to a stable category', (code, category, retryable) => {
    try {
      parseIflytekFrames([response({ code, status: 2 })])
      throw new Error('Expected provider error')
    } catch (error) {
      expect(error).toBeInstanceOf(TtsProviderError)
      expect(error).toMatchObject({
        code: `IFLYTEK_${code}`,
        category,
        retryable,
        supplierRequestId: 'tts_fixture_request',
      })
      expect(String(error)).not.toContain('redacted supplier error')
    }
  })

  it('rejects incomplete or structurally invalid MP3 responses', () => {
    expect(() => parseIflytekFrames([response({ audio: mp3Fixture(), status: 1 })])).toThrow(
      '未完整结束',
    )
    expect(() =>
      parseIflytekFrames([response({ audio: Buffer.from('not-mp3'), status: 2 })]),
    ).toThrow('无法通过媒体校验')
    expect(inspectMp3(mp3Fixture())).toMatchObject({ frameCount: 2 })
  })

  it('does not expose credentials or signed URLs from unexpected transport failures', async () => {
    const provider = new IflytekWebApiTtsProvider({
      providerCode: 'iflytek-fixture',
      baseUrl: 'wss://tts-api.xfyun.cn/v2/tts',
      credentials: JSON.stringify({
        authType: 'api-password',
        appId: 'fixture-app',
        apiPassword: 'never-expose-this-password',
      }),
      async transport(input) {
        throw new Error(`transport rejected ${input.url} with ${input.headers['x-api-key']}`)
      },
    })

    await expect(
      provider.synthesize({
        requestId: 'fixture-secret-error',
        text: 'Safe error.',
        language: 'en',
        voiceCode: 'fixture-american-voice',
      }),
    ).rejects.toMatchObject({
      code: 'IFLYTEK_UNKNOWN',
      message: '讯飞 TTS 调用发生未知错误',
      retryable: false,
    })
    await expect(
      provider.synthesize({
        requestId: 'fixture-secret-error',
        text: 'Safe error.',
        language: 'en',
        voiceCode: 'fixture-american-voice',
      }),
    ).rejects.not.toThrow(/never-expose-this-password|authorization=/u)
  })
})
