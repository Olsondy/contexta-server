import Link from 'next/link'
import type { TtsAccentRequirement } from '@/modules/content/generation/tts-capabilities'
import type { ActiveTtsExecutionPreview } from '@/modules/content/tts/contracts'
import { accentVoicesSettingsPath } from '@/modules/system-parameters/registry'

const accentLabels: Record<TtsAccentRequirement, string> = {
  american: '美式英语',
  british: '英式英语',
}

const allAccents: readonly TtsAccentRequirement[] = ['american', 'british']

/**
 * Whether a new task for these accents can be created with the current settings (ADR 0118).
 * Without known accents, any usable voice is enough; the server skips the rest.
 */
export function ttsExecutionReady(
  execution: ActiveTtsExecutionPreview,
  requiredAccents: readonly TtsAccentRequirement[] = allAccents,
): boolean {
  if (execution.mode === 'fake') return true
  if (execution.mode === 'unavailable') return false
  return requiredAccents.some((accent) => execution.voices[accent])
}

/**
 * Shows which service and voices a new audio task will use. Nothing here is chosen per task:
 * the voices are configured in system parameters. Leave
 * `requiredAccents` out when the selection's accents are not known up front.
 */
export function TtsExecutionSummary({
  execution,
  requiredAccents,
}: {
  execution: ActiveTtsExecutionPreview
  requiredAccents?: readonly TtsAccentRequirement[]
}) {
  if (execution.mode === 'fake') {
    return <p className="text-sm text-muted-foreground">将使用模拟音频（非真实语音）。</p>
  }
  if (execution.mode === 'unavailable') {
    return (
      <p className="text-sm text-destructive" role="alert">
        当前没有启用的语音服务，请在「模型厂商 / 语音模型」中启用。
      </p>
    )
  }
  const accents = [...new Set(requiredAccents ?? allAccents)]
  const ready = ttsExecutionReady(execution, accents)
  return (
    <div className="grid gap-2 text-sm">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-muted-foreground">语音服务</dt>
        <dd className="wrap-anywhere">{execution.providerName}</dd>
        {accents.map((accent) => (
          <div key={accent} className="contents">
            <dt className="text-muted-foreground">{accentLabels[accent]}</dt>
            <dd className="wrap-anywhere">
              {execution.voices[accent] ?? <span className="text-warning">无可用音色</span>}
            </dd>
          </div>
        ))}
      </dl>
      {ready ? null : (
        <p className="text-destructive" role="alert">
          请在
          <Link className="underline" href={accentVoicesSettingsPath}>
            系统参数 · 口音音色
          </Link>
          设置所需音色。
        </p>
      )}
    </div>
  )
}
