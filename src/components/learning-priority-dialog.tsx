'use client'

import { useRouter } from 'next/navigation'
import {
  type ReactElement,
  type ReactNode,
  useActionState,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import { toast } from 'sonner'
import {
  type ContentActionState,
  setWordLearningPriorityAction,
} from '@/app/dashboard/actions/content'
import { PriorityFields } from '@/components/learning-priority-fields'
import { AdoptSuggestionLine } from '@/components/learning-priority-suggestion'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { LoadingButton } from '@/components/ui/loading-button'
import type { LearningPriorityLevel } from '@/modules/content/learning-priority/domain'
import type { PriorityScopeView, SuggestionView } from '@/modules/content/learning-priority/view'

/** Single-scope priority editor opened from the registry cell (ADR 0096). */
export function LearningPriorityDialog({
  wordId,
  lemma,
  scope,
  current,
  suggestion,
  children,
  trigger,
}: {
  wordId: string
  lemma: string
  scope: PriorityScopeView
  current: { level: LearningPriorityLevel | null; reasonZh: string | null }
  suggestion: SuggestionView | null
  /** The cell content; it becomes the dialog trigger unless `trigger` is given. */
  children?: ReactNode
  /** An explicit trigger such as the content detail "编辑" button. */
  trigger?: ReactElement
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [openedState, setOpenedState] = useState<ContentActionState | null>(null)
  const [state, formAction, pending] = useActionState(
    async (previous: ContentActionState, formData: FormData): Promise<ContentActionState> => {
      try {
        return await setWordLearningPriorityAction(
          wordId,
          scope.purposeId,
          scope.themeId,
          previous,
          formData,
        )
      } catch {
        return { error: '保存失败，请稍后重试。' }
      }
    },
    {},
  )
  const handled = useRef<ContentActionState | null>(null)
  const closeAfterAdopt = useCallback(() => setOpen(false), [])
  const visibleState = state === openedState ? {} : state

  useEffect(() => {
    if (!state.success || handled.current === state) return
    handled.current = state
    toast.success(state.success)
    setOpen(false)
    router.refresh()
  }, [state, router])

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return
        if (next) setOpenedState(state)
        setOpen(next)
      }}
    >
      {trigger ? (
        <DialogTrigger render={trigger} />
      ) : (
        <DialogTrigger
          render={
            <button
              type="button"
              aria-label={`设置 ${lemma} 的学习优先级`}
              className="-mx-2 -my-1 flex w-full min-w-0 flex-col items-start gap-0.5 rounded-md px-2 py-1 text-left outline-none hover:bg-accent-muted focus-visible:ring-3 focus-visible:ring-ring/50"
            />
          }
        >
          {children}
        </DialogTrigger>
      )}
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>
            设置 <span lang="en">{lemma}</span> 的学习优先级
          </DialogTitle>
          <DialogDescription>
            {scope.purposeName} · {scope.themeName}
          </DialogDescription>
        </DialogHeader>
        <AdoptSuggestionLine
          wordId={wordId}
          purposeId={scope.purposeId}
          themeId={scope.themeId}
          suggestion={suggestion}
          disabled={pending || suggestion?.level === current.level}
          onAdopted={closeAfterAdopt}
        />
        <form
          key={open ? 'open' : 'closed'}
          action={formAction}
          className="flex flex-col gap-4"
          aria-busy={pending}
        >
          {visibleState.error && !visibleState.fieldErrors ? (
            <Alert variant="destructive">
              <AlertDescription>{visibleState.error}</AlertDescription>
            </Alert>
          ) : null}
          <PriorityFields
            defaultLevel={current.level}
            defaultReason={current.reasonZh ?? ''}
            disabled={pending}
            reasonError={visibleState.fieldErrors?.reasonZh?.[0]}
            levelError={visibleState.fieldErrors?.level?.[0]}
          />
          <DialogFooter className="items-center">
            <p className="mr-auto text-sm text-muted-foreground">下次发布对应词本后对学员可见</p>
            <DialogClose render={<Button type="button" variant="outline" disabled={pending} />}>
              取消
            </DialogClose>
            <LoadingButton type="submit" loading={pending} loadingLabel="正在保存学习优先级…">
              保存
            </LoadingButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
