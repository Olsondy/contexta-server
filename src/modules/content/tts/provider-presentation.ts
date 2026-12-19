import type { TtsJobSummary } from './contracts'
import { speechPresetForAdapter } from './speech-presets'

/** Resolve the historical service name; never substitute the currently active service. */
export function ttsJobProviderName(job: Pick<TtsJobSummary, 'execution' | 'providerName'>): string {
  const execution = job.execution
  if (
    (execution?.schemaVersion === 'tts-execution-snapshot.v3' ||
      execution?.schemaVersion === 'tts-execution-snapshot.v4') &&
    execution.provider.displayName?.trim()
  )
    return execution.provider.displayName
  if (job.providerName?.trim()) return job.providerName
  if (!execution) return '未选择语音服务'
  if (execution.provider.adapterKey === 'fake') return '模拟语音服务'
  return speechPresetForAdapter(execution.provider.adapterKey)?.name ?? '历史语音服务'
}
