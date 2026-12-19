'use client'

import { TtsExecutionSummary, ttsExecutionReady } from '@/components/tts-execution-summary'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import {
  type TtsAudioKindSummary,
  type TtsContentSlotKey,
  ttsContentSlotLabels,
} from '@/modules/content/generation/tts-capabilities'
import type { ActiveTtsExecutionPreview } from '@/modules/content/tts/contracts'

/** The chosen kinds that exist in scope, and whether a job for them can be created. */
export function replaceKindSelection(
  summary: TtsAudioKindSummary,
  chosen: readonly TtsContentSlotKey[],
  execution: ActiveTtsExecutionPreview,
) {
  const kinds = summary.filter((kind) => chosen.includes(kind.slotKey))
  const accents = [...new Set(kinds.flatMap((kind) => kind.accents))]
  return {
    slotKeys: kinds.map((kind) => kind.slotKey),
    accents,
    ready: kinds.length > 0 && ttsExecutionReady(execution, accents),
  }
}

export function TtsReplaceKindFields({
  summary,
  value,
  onValueChange,
  execution,
}: {
  summary: TtsAudioKindSummary
  value: readonly TtsContentSlotKey[]
  onValueChange: (next: TtsContentSlotKey[]) => void
  execution: ActiveTtsExecutionPreview
}) {
  const selection = replaceKindSelection(summary, value, execution)
  return (
    <>
      <FieldSet>
        <FieldLegend variant="label">音频</FieldLegend>
        <FieldGroup data-slot="checkbox-group">
          {summary.map((kind) => {
            const id = `replace-kind-${kind.slotKey}`
            return (
              <Field key={kind.slotKey} orientation="horizontal" className="min-h-8">
                <Checkbox
                  id={id}
                  name="slotKeys"
                  value={kind.slotKey}
                  checked={value.includes(kind.slotKey)}
                  onCheckedChange={(checked) =>
                    onValueChange(
                      checked
                        ? [...value, kind.slotKey]
                        : value.filter((slotKey) => slotKey !== kind.slotKey),
                    )
                  }
                />
                <FieldLabel htmlFor={id} className="flex-1 font-normal">
                  {ttsContentSlotLabels[kind.slotKey]}
                  <span className="ml-auto text-muted-foreground tabular-nums">{kind.count}</span>
                </FieldLabel>
              </Field>
            )
          })}
        </FieldGroup>
      </FieldSet>
      {selection.slotKeys.length > 0 ? (
        <TtsExecutionSummary execution={execution} requiredAccents={selection.accents} />
      ) : null}
    </>
  )
}
