'use client'

import { Sparkles } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useActionState, useEffect, useRef } from 'react'
import { toast } from 'sonner'
import {
  adoptLearningPrioritySuggestionsAction,
  type ContentActionState,
} from '@/app/dashboard/actions/content'
import { BulkConfirmDialog } from '@/components/bulk-selection'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { LoadingButton } from '@/components/ui/loading-button'
import { cn } from '@/lib/utils'
import {
  learningPriorityLevelLabels,
  learningPriorityLevels,
} from '@/modules/content/learning-priority/domain'
import type { SuggestionFillView, SuggestionView } from '@/modules/content/learning-priority/view'

/** “建议高 · NGSL 第 312 位”; with `differs` a dot marks that the set value is different. */
export function SuggestionHint({
  suggestion,
  differs = false,
  showBasis = true,
  className,
}: {
  suggestion: SuggestionView | null
  differs?: boolean
  showBasis?: boolean
  className?: string
}) {
  return (
    <span
      className={cn('inline-flex items-center gap-1.5 text-sm text-muted-foreground', className)}
    >
      {differs ? (
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-warning" />
      ) : null}
      {suggestion
        ? `${differs ? '与建议不同：' : ''}建议${learningPriorityLevelLabels[suggestion.level]}${
            showBasis ? ` · ${suggestion.basisLabel}` : ''
          }`
        : '无建议'}
    </span>
  )
}

/** The suggestion line of an editor; “采用建议” writes it at once as a word-list decision. */
export function AdoptSuggestionLine({
  wordId,
  purposeId,
  themeId,
  suggestion,
  disabled,
  onAdopted,
}: {
  wordId: string
  purposeId: string
  themeId: string
  suggestion: SuggestionView | null
  disabled?: boolean
  onAdopted: () => void
}) {
  const router = useRouter()
  const [state, formAction, pending] = useActionState(
    async (previous: ContentActionState, formData: FormData): Promise<ContentActionState> => {
      try {
        return await adoptLearningPrioritySuggestionsAction(previous, formData)
      } catch {
        return { error: '采用建议失败，请稍后重试。' }
      }
    },
    {},
  )
  const handled = useRef<ContentActionState | null>(null)
  useEffect(() => {
    if (!state.success || handled.current === state) return
    handled.current = state
    toast.success(state.success)
    onAdopted()
    router.refresh()
  }, [state, router, onAdopted])

  if (!suggestion) {
    return <p className="text-sm text-muted-foreground">无建议：两份词表均未收录</p>
  }
  return (
    <form action={formAction} className="flex flex-col gap-2" aria-busy={pending}>
      <input type="hidden" name="mode" value="scope-words" />
      <input type="hidden" name="wordIds" value={wordId} />
      <input type="hidden" name="purposeId" value={purposeId} />
      <input type="hidden" name="themeId" value={themeId} />
      <div className="flex min-h-11 items-center justify-between gap-3 rounded-md bg-muted px-3 py-1.5 md:min-h-9">
        <span className="text-sm">
          建议{learningPriorityLevelLabels[suggestion.level]}
          <span className="text-muted-foreground"> · {suggestion.basisLabel}</span>
        </span>
        <LoadingButton
          type="submit"
          variant="outline"
          size="sm"
          loading={pending}
          disabled={disabled}
          loadingLabel="正在采用建议…"
        >
          <Sparkles aria-hidden="true" data-icon="inline-start" />
          采用建议
        </LoadingButton>
      </div>
      {state.error ? (
        <Alert variant="destructive">
          <AlertDescription>{state.error}</AlertDescription>
        </Alert>
      ) : null}
    </form>
  )
}

/**
 * “按建议填写未设置（N）” for the registry's current filter result over all pages, counted by
 * Word × scope. Values already set are never touched; Words in neither list stay unset.
 */
export function SuggestionFillButton({
  fill,
  scopeLabel,
}: {
  fill: SuggestionFillView
  scopeLabel: string
}) {
  const levels = learningPriorityLevels.filter((level) => fill.byLevel[level] > 0)
  return (
    <BulkConfirmDialog
      triggerLabel={`按建议填写未设置（${fill.pairCount}）`}
      triggerIcon={<Sparkles aria-hidden="true" data-icon="inline-start" />}
      triggerDisabled={fill.pairCount === 0}
      title={`按建议填写 ${fill.pairCount} 处未设置的学习优先级`}
      description={`${scopeLabel}，当前筛选结果的全部页，涉及 ${fill.wordCount} 个词条，按“词条 × 主题”计数。理由记为词表依据，已设置的不受影响，下次发布对应词本后对学员可见。`}
      itemsLabel="填写结果"
      items={[]}
      confirmLabel={`确认填写（${fill.pairCount}）`}
      confirmVariant="default"
      loadingLabel="正在按建议填写…"
      action={adoptLearningPrioritySuggestionsAction}
      onSuccess={() => undefined}
    >
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {levels.map((level) => (
          <div key={level} className="rounded-md border px-3 py-2">
            <dt className="text-sm text-muted-foreground">
              设为{learningPriorityLevelLabels[level]}
            </dt>
            <dd className="text-lg font-medium tabular-nums">{fill.byLevel[level]}</dd>
          </div>
        ))}
        <div className="rounded-md border px-3 py-2">
          <dt className="text-sm text-muted-foreground">无建议，跳过</dt>
          <dd className="text-lg font-medium tabular-nums">{fill.noSuggestionCount}</dd>
        </div>
      </dl>
      <input type="hidden" name="mode" value="range-unset" />
      {Object.entries(fill.filter).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
    </BulkConfirmDialog>
  )
}
