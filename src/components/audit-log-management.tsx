'use client'

import { useRouter } from 'next/navigation'
import { type ReactNode, useRef, useTransition } from 'react'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'

/** The audit list with a URL-driven, read-only record Sheet. */
export function AuditLogManagement({
  children,
  logId,
  title,
  description,
  detail,
  closeHref,
}: {
  children: ReactNode
  logId: string
  title: string
  description?: ReactNode
  detail?: ReactNode
  closeHref: string
}) {
  const router = useRouter()
  const [navigating, startNavigation] = useTransition()
  const triggerRef = useRef<HTMLElement | null>(null)
  const fallbackRef = useRef<HTMLDivElement | null>(null)
  function close() {
    startNavigation(() => router.replace(closeHref, { scroll: false }))
  }
  return (
    <div
      data-slot="admin-page"
      ref={fallbackRef}
      tabIndex={-1}
      className="min-w-0 outline-none"
      onClickCapture={(event) => {
        const target = event.target
        if (!(target instanceof Element)) return
        const trigger = target.closest<HTMLElement>('[data-audit-log-detail]')
        if (trigger) triggerRef.current = trigger
      }}
    >
      {children}
      <Sheet
        open={Boolean(logId)}
        onOpenChange={(open) => {
          if (!open) close()
        }}
      >
        <SheetContent
          className="data-[side=right]:w-full sm:max-w-2xl"
          finalFocus={() =>
            triggerRef.current?.isConnected ? triggerRef.current : fallbackRef.current
          }
        >
          <SheetHeader>
            <SheetTitle variant="object">{title}</SheetTitle>
            {description ? <SheetDescription>{description}</SheetDescription> : null}
          </SheetHeader>
          <div
            className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-4 pb-4"
            aria-busy={navigating}
          >
            {detail}
          </div>
          <SheetFooter className="shrink-0 flex-row justify-end border-t">
            <Button variant="outline" onClick={close} disabled={navigating}>
              关闭详情
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </div>
  )
}
