import { describe, expect, it } from 'vitest'
import { IflytekWebApiTtsProvider } from '@/modules/content/tts/iflytek-webapi-provider'

const enabled = process.env.IFLYTEK_TTS_SMOKE === 'true'

describe.skipIf(!enabled)('iFLYTEK TTS real smoke', () => {
  it('synthesizes one explicitly authorized English voice and reports consumed input', async () => {
    const credentials = process.env.IFLYTEK_TTS_SMOKE_CREDENTIALS
    const voiceCode = process.env.IFLYTEK_TTS_SMOKE_VOICE_ID
    if (!credentials || !voiceCode) {
      throw new Error(
        'IFLYTEK_TTS_SMOKE_CREDENTIALS and IFLYTEK_TTS_SMOKE_VOICE_ID are required when IFLYTEK_TTS_SMOKE=true',
      )
    }
    const result = await new IflytekWebApiTtsProvider({
      providerCode: 'iflytek-smoke',
      baseUrl: 'wss://tts-api.xfyun.cn/v2/tts',
      credentials,
    }).synthesize({
      requestId: 'iflytek-real-smoke',
      text: 'Context makes meaning clear.',
      language: 'en',
      voiceCode,
    })
    expect(result.mimeType).toBe('audio/mpeg')
    expect(result.bytes.byteLength).toBeGreaterThan(0)
    expect(result.durationMs).toBeGreaterThan(0)
    console.info('iFLYTEK TTS smoke usage', {
      supplierRequestId: result.providerRequestId,
      latencyMs: result.latencyMs,
      ...result.usage,
    })
  })
})
