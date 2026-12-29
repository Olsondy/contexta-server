import { createDeterministicFakeWav } from '@/lib/fakes/deterministic-audio'
import type { StoredObject } from '@/modules/object-storage'

export { createDeterministicFakeWav } from '@/lib/fakes/deterministic-audio'
export type { ObjectStorageProvider } from '@/modules/object-storage'
export { FakeObjectStorageProvider } from '@/modules/object-storage'

export type TtsSynthesisRequest = {
  requestId: string
  text: string
  phonetic?: string
  language: 'en'
  voiceIdentity?: { providerCode: string; voiceCode: string; voiceVersionId: string }
  voiceCode: string
  synthesisModel?: string | null
  /** Validated private reference, loaded using the frozen identity and hash. */
  referenceAudio?: string
  /**
   * Which generation of this slot is being requested, starting at 0. A provider
   * that can reproduce varied output uses it to return another result in the same
   * voice; a provider that cannot simply ignores it.
   */
  take?: number
}

export type TtsSynthesisResult = {
  bytes: Uint8Array
  mimeType: 'audio/wav' | 'audio/mpeg'
  durationMs: number
  providerRequestId: string
  startedAt: string
  completedAt: string
  latencyMs: number
  usage: {
    inputCharacters: number
    inputBytes: number
    providerReportedTextBytes: number | null
  }
}

export interface TtsProvider {
  readonly adapterKey: string
  readonly providerCode: string
  synthesize(
    request: TtsSynthesisRequest,
    options?: { signal?: AbortSignal },
  ): Promise<TtsSynthesisResult>
}

export type StoredAudioObject = StoredObject & {
  bucketRole: 'media'
  mimeType: 'audio/wav' | 'audio/mpeg'
}

export class FakeTtsProvider implements TtsProvider {
  readonly adapterKey = 'fake'
  readonly providerCode: string

  constructor(providerCode = 'contexta-fake-tts') {
    this.providerCode = providerCode
  }

  async synthesize(
    request: TtsSynthesisRequest,
    options?: { signal?: AbortSignal },
  ): Promise<TtsSynthesisResult> {
    if (options?.signal?.aborted) throw new Error('Fake TTS request was cancelled')
    const now = new Date().toISOString()
    return {
      bytes: createDeterministicFakeWav(request.requestId, 24_000),
      mimeType: 'audio/wav',
      durationMs: 240,
      providerRequestId: `fake-${request.requestId.slice(0, 16)}`,
      startedAt: now,
      completedAt: now,
      latencyMs: 0,
      usage: {
        inputCharacters: [...request.text].length,
        inputBytes: Buffer.byteLength(request.text, 'utf8'),
        providerReportedTextBytes: null,
      },
    }
  }
}
