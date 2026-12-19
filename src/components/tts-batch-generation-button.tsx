'use client'

import { AudioLines } from 'lucide-react'
import { createManualTtsJobAction } from '@/app/dashboard/actions/tts'
import { AlertConfirmButton } from '@/components/action-buttons'
import { TtsExecutionSummary, ttsExecutionReady } from '@/components/tts-execution-summary'
import type { TtsAccentRequirement } from '@/modules/content/generation/tts-capabilities'
import type { ActiveTtsExecutionPreview } from '@/modules/content/tts/contracts'

/**
 * Fills missing or outdated audio for several content revisions with the active service and its
 * voices configured in system parameters (ADR 0118).
 */
export function TtsBatchGenerationButton({
  revisionIds,
  triggerLabel,
  triggerSize = 'sm',
  requiredAccents,
  execution,
}: {
  revisionIds: string[]
  triggerLabel: string
  triggerSize?: 'default' | 'sm'
  requiredAccents: TtsAccentRequirement[]
  execution: ActiveTtsExecutionPreview
}) {
  return (
    <AlertConfirmButton
      action={createManualTtsJobAction}
      triggerLabel={triggerLabel}
      triggerIcon={
        triggerSize === 'default' ? (
          <AudioLines aria-hidden="true" data-icon="inline-start" />
        ) : undefined
      }
      title={`为 ${revisionIds.length} 个词条补全音频？`}
      description="只生成缺失、失败或文本已变化的音频，已有的有效音频保留。生成需要一些时间，进行中页面会自动更新。"
      confirmLabel="开始生成"
      triggerVariant="outline"
      triggerSize={triggerSize}
      confirmVariant="default"
      confirmDisabled={!ttsExecutionReady(execution, requiredAccents)}
    >
      {revisionIds.map((revisionId) => (
        <input key={revisionId} type="hidden" name="revisionIds" value={revisionId} />
      ))}
      <TtsExecutionSummary execution={execution} requiredAccents={requiredAccents} />
    </AlertConfirmButton>
  )
}
