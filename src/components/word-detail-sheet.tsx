'use client'

import type { ReactElement, ReactNode, RefObject } from 'react'
import { SheetActions } from '@/components/sheet-layout'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'

/** Read-only details and existing server-rendered actions, opened on demand. */
export function WordDetailSheet({
  title,
  description,
  trigger,
  open,
  onOpenChange,
  finalFocus,
  children,
  scrollBody = true,
  footer,
}: {
  title: string
  description?: string
  trigger?: ReactElement
  open?: boolean
  onOpenChange?: (open: boolean) => void
  finalFocus?: RefObject<HTMLButtonElement | null>
  children: ReactNode
  scrollBody?: boolean
  footer?: ReactNode
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      {trigger ? <SheetTrigger render={trigger} /> : null}
      <SheetContent
        finalFocus={finalFocus}
        className="min-h-0 overflow-hidden data-[side=right]:w-full sm:max-w-2xl"
      >
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
          {description ? <SheetDescription>{description}</SheetDescription> : null}
        </SheetHeader>
        <div
          className={
            scrollBody
              ? 'min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 pb-6'
              : 'flex min-h-0 flex-1 flex-col overflow-hidden'
          }
        >
          {children}
        </div>
        {footer ? <SheetActions>{footer}</SheetActions> : null}
      </SheetContent>
    </Sheet>
  )
}
