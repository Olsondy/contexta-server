'use client'

import { createManualTtsForRevisionAction } from '@/app/dashboard/actions/tts'
import { AlertConfirmButton } from '@/components/action-buttons'
import { TtsExecutionSummary, ttsExecutionReady } from '@/components/tts-execution-summary'
import type { TtsAccentRequirement } from '@/modules/content/generation/tts-capabilities'
import type { ActiveTtsExecutionPreview } from '@/modules/content/tts/contracts'

type Scope =
  // Every slot the revision still lacks, or every slot it has.
  | { kind: 'fill_missing' }
  | { kind: 'replace_all'; needsReplacement: boolean }
  // The named slots only, whether or not they already have audio. `replacesAudio` is false when
  // none of them has audio yet, so the confirmation offers to generate rather than to replace.
  | { kind: 'slots'; slotInstanceKeys: string[]; label: string; replacesAudio: boolean }

function copy(scope: Scope) {
  if (scope.kind === 'fill_missing') {
    return {
      trigger: '补全音频',
      title: '补全当前版本音频？',
      description: '补全缺失、失败或文本已变化的音频，保留已有有效音频。',
      confirm: '开始补全',
    }
  }
  if (scope.kind === 'replace_all') {
    return {
      trigger: scope.needsReplacement ? '重新生成全部音频' : '替换全部音频',
      title: '替换当前内容音频？',
      description: '为当前文本重新生成全部音频，保留历史音频记录。',
      confirm: '确认替换',
    }
  }
  const count = scope.slotInstanceKeys.length
  if (!scope.replacesAudio) {
    return {
      trigger: scope.label,
      title: count === 1 ? '生成这条音频？' : `生成所选的 ${count} 条音频？`,
      description: '只生成所选音频，其余音频保持不变。',
      confirm: '开始生成',
    }
  }
  return {
    trigger: scope.label,
    title: count === 1 ? '替换这条音频？' : `替换所选的 ${count} 条音频？`,
    description: '只重新生成所选音频，其余音频保持不变，历史音频记录保留。',
    confirm: '确认替换',
  }
}

/**
 * Generates or replaces audio of one revision using the accent voices configured in system parameters (ADR 0118).
 */
export function RevisionTtsGenerationButton({
  wordId,
  revisionId,
  scope,
  requiredAccents,
  execution,
  triggerSize = 'default',
  disabled = false,
}: {
  wordId: string
  revisionId: string
  scope: Scope
  requiredAccents: TtsAccentRequirement[]
  execution: ActiveTtsExecutionPreview
  triggerSize?: 'default' | 'sm'
  disabled?: boolean
}) {
  const replace = scope.kind !== 'fill_missing'
  // Generating audio a slot never had is not destructive and needs no voice warning.
  const replacesAudio = scope.kind === 'slots' ? scope.replacesAudio : replace
  const text = copy(scope)
  return (
    <AlertConfirmButton
      action={createManualTtsForRevisionAction.bind(
        null,
        wordId,
        revisionId,
        replace ? 'replace' : 'fill_missing',
      )}
      triggerLabel={text.trigger}
      title={text.title}
      description={text.description}
      confirmLabel={text.confirm}
      triggerVariant="outline"
      triggerSize={triggerSize}
      triggerDisabled={disabled}
      confirmVariant={replacesAudio ? 'destructive' : 'default'}
      confirmDisabled={!ttsExecutionReady(execution, requiredAccents)}
    >
      {scope.kind === 'slots'
        ? scope.slotInstanceKeys.map((slot) => (
            <input key={slot} type="hidden" name="slotInstanceKey" value={slot} />
          ))
        : null}
      <div className="space-y-3">
        <TtsExecutionSummary execution={execution} requiredAccents={requiredAccents} />
        {replacesAudio && execution.mode === 'service' && !execution.takeAware ? (
          <p className="text-sm text-muted-foreground">
            该语音服务对相同的文本和音色总是生成相同的音频，需要不同的结果时请先在系统参数修改口音音色。
          </p>
        ) : null}
      </div>
    </AlertConfirmButton>
  )
}
