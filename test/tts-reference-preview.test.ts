import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ContentServiceError } from '@/modules/content/service-contracts'
import { TtsProviderError } from '@/modules/content/tts/provider-error'
import { previewTtsReference } from '@/modules/content/tts/reference-preview'
import { referencePreviewText } from '@/modules/content/tts/reference-preview-contract'

const mocks = vi.hoisted(() => ({
  synthesize: vi.fn(),
  connection: vi.fn(),
  reference: vi.fn(),
  audit: vi.fn(),
  options: vi.fn(),
}))
vi.mock('@/modules/content/tts/cloud-speech-provider', () => ({
  CloudSpeechProvider: class {
    constructor(options: unknown) {
      mocks.options(options)
    }
    synthesize = mocks.synthesize
  },
}))
vi.mock('@/modules/content/tts/governance-service', () => ({
  loadTtsPreviewConnection: mocks.connection,
}))
vi.mock('@/modules/content/tts/reference-audio', () => ({ loadTtsReference: mocks.reference }))
vi.mock('@/modules/audit/service', () => ({ appendAuditLog: mocks.audit }))

const actor = { adminUserId: 'admin', role: 'admin' as const }
const referenceId = '11111111-1111-4111-8111-111111111111'
const providerId = '22222222-2222-4222-8222-222222222222'
const input = {
  presetId: 'mimo',
  referenceAssetId: referenceId,
  confirmed: true,
  credentials: 'test-preview-key',
}
const audio = {
  bytes: new Uint8Array([1, 2]),
  mimeType: 'audio/wav',
  durationMs: 1000,
  providerRequestId: 'vendor-request',
  latencyMs: 20,
  usage: { inputCharacters: referencePreviewText.length },
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.reference.mockResolvedValue({
    asset: { id: referenceId, sha256: 'a'.repeat(64) },
    dataUri: 'data:audio/wav;base64,reference',
  })
  mocks.connection.mockResolvedValue({
    adapterKey: 'mimo-tts',
    providerCode: 'saved-service',
    credentials: 'stored-key',
    baseUrl: 'https://api.xiaomimimo.com/v1',
  })
  mocks.synthesize.mockResolvedValue(audio)
})

describe('reference clone preview', () => {
  it('uses current unsaved credentials and the uploaded reference for exactly one synthesis', async () => {
    const signal = new AbortController().signal
    await expect(previewTtsReference(input, actor, signal)).resolves.toEqual(audio)
    expect(mocks.connection).not.toHaveBeenCalled()
    expect(mocks.options).toHaveBeenCalledWith(
      expect.objectContaining({
        credentials: input.credentials,
        baseUrl: 'https://api.xiaomimimo.com/v1',
      }),
    )
    expect(mocks.reference).toHaveBeenCalledWith(referenceId)
    expect(mocks.synthesize).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        text: referencePreviewText,
        synthesisModel: 'mimo-v2.5-tts-voiceclone',
        referenceAudio: 'data:audio/wav;base64,reference',
      }),
      { signal },
    )
    expect(mocks.audit).toHaveBeenCalledTimes(2)
    expect(mocks.audit).toHaveBeenLastCalledWith(
      actor,
      expect.objectContaining({
        action: 'tts.reference_preview.completed',
        metadata: expect.objectContaining({ providerRequestId: 'vendor-request' }),
      }),
    )
    expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain(input.credentials)
    expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain('base64')
  })

  it('uses saved credentials for an existing connection without requiring activation', async () => {
    await previewTtsReference(
      { ...input, providerVersionId: providerId, credentials: undefined },
      actor,
    )
    expect(mocks.connection).toHaveBeenCalledWith(providerId, actor)
    expect(mocks.options).toHaveBeenCalledWith(
      expect.objectContaining({ credentials: 'stored-key' }),
    )
    expect(mocks.synthesize).toHaveBeenCalledOnce()
  })

  it.each([false, undefined])(
    'rejects requests without fee confirmation (%s)',
    async (confirmed) => {
      await expect(previewTtsReference({ ...input, confirmed }, actor)).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      })
      expect(mocks.synthesize).not.toHaveBeenCalled()
      expect(mocks.reference).not.toHaveBeenCalled()
    },
  )

  it.each(['qwen', 'local', 'tencent', 'iflytek', 'unknown'])(
    'rejects services without immediate reference preview: %s',
    async (presetId) => {
      await expect(previewTtsReference({ ...input, presetId }, actor)).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      })
      expect(mocks.synthesize).not.toHaveBeenCalled()
    },
  )

  it('rejects a missing key before reading the reference or calling the vendor', async () => {
    await expect(
      previewTtsReference({ ...input, credentials: undefined }, actor),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    expect(mocks.reference).not.toHaveBeenCalled()
    expect(mocks.synthesize).not.toHaveBeenCalled()
  })

  it('rejects another provider adapter even if the caller claims MiMo', async () => {
    mocks.connection.mockResolvedValue({ adapterKey: 'qwen-audio-tts' })
    await expect(
      previewTtsReference({ ...input, providerVersionId: providerId }, actor),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
    expect(mocks.synthesize).not.toHaveBeenCalled()
  })

  it('does not call the vendor if the stored connection is deleted or outdated', async () => {
    mocks.connection.mockRejectedValue(new ContentServiceError('请刷新后重试', 'INVALID_STATE'))
    await expect(
      previewTtsReference({ ...input, providerVersionId: providerId }, actor),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
    expect(mocks.synthesize).not.toHaveBeenCalled()
  })

  it('does not call the vendor if the reference fails its integrity check', async () => {
    mocks.reference.mockRejectedValue(new ContentServiceError('参考音频校验失败', 'INVALID_STATE'))
    await expect(previewTtsReference(input, actor)).rejects.toMatchObject({ code: 'INVALID_STATE' })
    expect(mocks.synthesize).not.toHaveBeenCalled()
  })

  it('records a failed attempt without automatically retrying a potentially billed call', async () => {
    const error = new TtsProviderError({
      message: 'unavailable',
      category: 'timeout',
      code: 'TTS_RESPONSE_UNCONFIRMED',
      retryable: true,
    })
    mocks.synthesize.mockRejectedValue(error)
    await expect(previewTtsReference(input, actor)).rejects.toBe(error)
    expect(mocks.synthesize).toHaveBeenCalledOnce()
    expect(mocks.audit).toHaveBeenLastCalledWith(
      actor,
      expect.objectContaining({
        action: 'tts.reference_preview.failed',
        metadata: expect.objectContaining({ errorCode: error.code }),
      }),
    )
  })

  it('requires administrator permission before loading any connection or reference', async () => {
    await expect(previewTtsReference(input, { ...actor, role: 'publisher' })).rejects.toMatchObject(
      {
        code: 'INSUFFICIENT_PERMISSION',
      },
    )
    expect(mocks.connection).not.toHaveBeenCalled()
    expect(mocks.reference).not.toHaveBeenCalled()
    expect(mocks.synthesize).not.toHaveBeenCalled()
  })
})
