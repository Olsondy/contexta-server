'use client'

import { X } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { type ReactNode, type RefObject, useActionState, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { ContentActionState } from '@/app/dashboard/actions/content'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { LoadingButton } from '@/components/ui/loading-button'

/**
 * The selection part of a fixed page toolbar: placed before the toolbar's own actions, it appears
 * only while rows are selected, so the filters and the other actions never move or disappear.
 */
export function BulkSelectionActions({
  count,
  unit,
  onClear,
  children,
}: {
  count: number
  /** Counter and object, e.g. “个词条”. */
  unit: string
  onClear: () => void
  children: ReactNode
}) {
  if (count === 0) return null
  return (
    <fieldset
      aria-label="批量操作"
      className="contents *:animate-in *:fade-in-0 *:slide-in-from-right-4 *:duration-(--duration-reveal) *:ease-(--ease-out)"
    >
      <span className="text-sm text-muted-foreground" role="status">
        已选 {count} {unit}
      </span>
      <Button variant="ghost" onClick={onClear}>
        <X aria-hidden="true" data-icon="inline-start" />
        清空选择
      </Button>
      {children}
    </fieldset>
  )
}

export type BulkConfirmItem = { id: string; label: string; detail?: string }

/**
 * Every bulk action confirms in this dialog first: it names the action and count, lists the rows
 * it touches, and shows any required fields; nothing is written or downloaded before confirming.
 */
export function BulkConfirmDialog({
  triggerLabel,
  externalOpen,
  finalFocus,
  triggerIcon,
  triggerVariant = 'outline',
  triggerDisabled = false,
  title,
  description,
  itemsLabel,
  items,
  itemKind = 'word',
  confirmLabel,
  confirmVariant,
  confirmDisabled = false,
  loadingLabel,
  action,
  onConfirm,
  onSuccess,
  onOpenChange,
  children,
}: {
  triggerLabel: string
  externalOpen?: boolean
  finalFocus?: RefObject<HTMLButtonElement | null>
  triggerIcon?: ReactNode
  triggerVariant?: 'default' | 'outline' | 'destructive'
  triggerDisabled?: boolean
  title: string
  description: ReactNode
  /** Heading of the touched rows, e.g. “涉及词条”. */
  itemsLabel: string
  items: BulkConfirmItem[]
  /** Words are English lemmas in the word typeface; names are plain Chinese text. */
  itemKind?: 'word' | 'name'
  confirmLabel: string
  /** Required so each caller decides: `destructive` for consequential actions, otherwise `default`. */
  confirmVariant: 'default' | 'destructive'
  confirmDisabled?: boolean
  loadingLabel: string
  /** Hidden inputs and fields inside the dialog are submitted with the form. */
  action?: (previous: ContentActionState, formData: FormData) => Promise<ContentActionState>
  /** A client-side operation such as a download; it does not refresh the page. */
  onConfirm?: () => Promise<ContentActionState>
  onSuccess: () => void
  /** Lets the page pause background refreshes while the user confirms. */
  onOpenChange?: (open: boolean) => void
  children?: ReactNode
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [openedState, setOpenedState] = useState<ContentActionState | null>(null)
  const [state, formAction, pending] = useActionState(
    async (previous: ContentActionState, formData: FormData): Promise<ContentActionState> => {
      try {
        const result = action ? await action(previous, formData) : await onConfirm?.()
        if (result?.success) {
          toast.success(result.success)
          setOpen(false)
          onOpenChange?.(false)
          onSuccess()
          if (action) router.refresh()
        }
        return result ?? {}
      } catch (error) {
        return { error: error instanceof Error ? error.message : '操作失败，请稍后重试。' }
      }
    },
    {},
  )
  const cancelRef = useRef<HTMLButtonElement>(null)
  // An error from an earlier attempt is not shown again when the dialog reopens.
  const visibleState = state === openedState ? {} : state

  return (
    <AlertDialog
      open={externalOpen ?? open}
      onOpenChange={(next) => {
        if (pending) return
        if (next) setOpenedState(state)
        setOpen(next)
        onOpenChange?.(next)
      }}
    >
      {externalOpen === undefined ? (
        <AlertDialogTrigger
          render={
            <Button variant={triggerVariant} disabled={triggerDisabled || pending}>
              {triggerIcon}
              {triggerLabel}
            </Button>
          }
        />
      ) : null}
      <AlertDialogContent initialFocus={cancelRef} finalFocus={finalFocus} className="sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <form action={formAction} className="flex min-w-0 flex-col gap-4" aria-busy={pending}>
          {items.length > 0 ? (
            <section aria-label={itemsLabel} className="flex min-w-0 flex-col gap-2">
              <p className="text-sm font-medium">
                {itemsLabel}（{items.length}）
              </p>
              <ul className="flex max-h-40 flex-wrap gap-x-3 gap-y-1 overflow-y-auto overscroll-contain rounded-lg border p-3 text-sm">
                {items.map((item) => (
                  <li key={item.id} className="wrap-anywhere">
                    {itemKind === 'word' ? (
                      <span lang="en" className="ctxa-type-word">
                        {item.label}
                      </span>
                    ) : (
                      item.label
                    )}
                    {item.detail ? (
                      <span className="text-muted-foreground"> {item.detail}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {children ? (
            <fieldset disabled={pending} className="flex min-w-0 flex-col gap-4">
              {children}
            </fieldset>
          ) : null}
          {visibleState.error ? (
            <Alert variant="destructive">
              <AlertDescription>{visibleState.error}</AlertDescription>
            </Alert>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel
              render={<Button ref={cancelRef} type="button" variant="outline" disabled={pending} />}
            >
              取消
            </AlertDialogCancel>
            <LoadingButton
              type="submit"
              variant={confirmVariant}
              loading={pending}
              disabled={confirmDisabled}
              loadingLabel={loadingLabel}
            >
              {confirmLabel}
            </LoadingButton>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  )
}
