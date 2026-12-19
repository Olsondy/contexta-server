import { describe, expect, it } from 'vitest'
import type { TtsExecutionSnapshot } from '@/modules/content/tts/contracts'
import { ttsJobProviderName } from '@/modules/content/tts/provider-presentation'

const old: TtsExecutionSnapshot = {
  schemaVersion: 'tts-execution-snapshot.v2',
  provider: {
    adapterKey: 'contexta-tts-provider',
    providerCode: 'local-gpu-qwen',
    providerVersionId: '11111111-1111-4111-8111-111111111111',
  },
  voices: [],
  storage: { adapterKey: 'fake' },
}
describe('historical speech service names', () => {
  it('uses the name resolved from the exact historical configuration version', () => {
    expect(
      ttsJobProviderName({ execution: old, providerName: '本地 GPU 语音服务（Qwen3-TTS）' }),
    ).toBe('本地 GPU 语音服务（Qwen3-TTS）')
  })
  it('uses the local preset label when old configuration metadata is unavailable', () => {
    expect(ttsJobProviderName({ execution: old })).toBe('本地语音服务')
  })
  it('prefers the original snapshot name over a later metadata name', () => {
    const execution = {
      ...old,
      schemaVersion: 'tts-execution-snapshot.v3',
      provider: { ...old.provider, displayName: '原始服务名称' },
      voices: [],
    } as TtsExecutionSnapshot
    expect(ttsJobProviderName({ execution, providerName: '另一个名称' })).toBe('原始服务名称')
  })
  it('does not invent a provider for an unconfigured failed task', () => {
    expect(ttsJobProviderName({ execution: null })).toBe('未选择语音服务')
  })
})
