'use client'

import { useRouter } from 'next/navigation'
import type * as React from 'react'
import { useActionState, useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { ContentActionState } from '@/app/dashboard/actions/content'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'
import { cn } from '@/lib/utils'

const initialState: ContentActionState = {}

export type CrudSheetAction = (
  state: ContentActionState,
  formData: FormData,
) => Promise<ContentActionState>

export type CrudSheetFormContext = {
  state: ContentActionState
  formAction: (formData: FormData) => void
  pending: boolean
}

/** CRUD 侧边表单：统一触发、标题区、正文 padding、成功反馈、关闭与刷新。 */
export function CrudSheet({
  action,
  trigger,
  title,
  description,
  children,
  contentClassName,
  open: controlledOpen,
  onOpenChange,
}: {
  action: CrudSheetAction
  trigger?: React.ReactElement
  title: string
  description: React.ReactNode
  children: (context: CrudSheetFormContext) => React.ReactNode
  open?: boolean
  onOpenChange?: (open: boolean) => void
  contentClassName?: string
}) {
  const [internalOpen, setInternalOpen] = useState(false)
  const open = controlledOpen ?? internalOpen
  // Without `open` the sheet keeps its own state; `onOpenChange` then only observes changes, so
  // passing it alone can never leave the sheet stuck closed.
  const setOpen = useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) setInternalOpen(next)
      onOpenChange?.(next)
    },
    [controlledOpen, onOpenChange],
  )
  const router = useRouter()
  const [state, formAction, pending] = useActionState(action, initialState)
  const handledSuccess = useRef<ContentActionState | null>(null)

  useEffect(() => {
    if (state.success && handledSuccess.current !== state) {
      handledSuccess.current = state
      toast.success(state.success)
      setOpen(false)
      router.refresh()
    }
  }, [state, router, setOpen])

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      {trigger ? <SheetTrigger render={trigger} /> : null}
      <SheetContent
        side="right"
        className={cn(
          'min-h-0 overflow-hidden data-[side=right]:w-full sm:max-w-md',
          contentClassName,
        )}
      >
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>
        <div
          data-slot="crud-sheet-body"
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        >
          {children({ state, formAction, pending })}
        </div>
      </SheetContent>
    </Sheet>
  )
}
