'use client'

import { useRouter, useSearchParams } from 'next/navigation'
import { type ReactNode, useRef, useState, useTransition } from 'react'
import { PendingPanelSkeleton } from '@/components/pending-navigation'
import { SheetActions } from '@/components/sheet-layout'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

export function LearnerManagement({
  children,
  accountId,
  name,
  status,
  summary,
  sessions,
  events,
  actions,
  sessionActions,
  closeHref,
}: {
  children: ReactNode
  accountId: string
  name: string
  status?: ReactNode
  summary?: ReactNode
  sessions?: ReactNode
  events?: ReactNode
  actions?: ReactNode
  sessionActions?: ReactNode
  closeHref: string
}) {
  const router = useRouter()
  const params = useSearchParams()
  const [navigating, startNavigation] = useTransition()
  const triggerRef = useRef<HTMLElement | null>(null)
  const fallbackRef = useRef<HTMLDivElement | null>(null)
  // The detail arrives with the next server render; open the sheet on click instead of after it.
  const [opening, setOpening] = useState<{ accountId: string; name: string } | null>(null)
  if (opening && opening.accountId === accountId) setOpening(null)
  // Likewise close at once; the account stays in props until the list renders without it.
  const [closingFor, setClosingFor] = useState<string | null>(null)
  if (closingFor !== null && closingFor !== accountId) setClosingFor(null)
  const loading = Boolean(opening)
  const tab = params.get('tab') === 'events' ? 'events' : 'sessions'
  function close() {
    setOpening(null)
    setClosingFor(accountId)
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
        const trigger = target.closest<HTMLElement>('[data-learner-detail]')
        if (!trigger) return
        triggerRef.current = trigger
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
          return
        const href = trigger.closest('a')?.getAttribute('href')
        const next = href ? new URL(href, window.location.href).searchParams.get('account') : null
        if (next && next === accountId) setClosingFor(null)
        else if (next) setOpening({ accountId: next, name: trigger.dataset.learnerName ?? '' })
      }}
    >
      {children}
      <Sheet
        open={loading || (Boolean(accountId) && closingFor !== accountId)}
        onOpenChange={(open) => {
          if (!open) close()
        }}
      >
        <SheetContent
          className="min-h-0 overflow-hidden data-[side=right]:w-full sm:max-w-5xl"
          finalFocus={() =>
            triggerRef.current?.isConnected ? triggerRef.current : fallbackRef.current
          }
        >
          <SheetHeader>
            <div className="flex flex-wrap items-center gap-3">
              <SheetTitle variant="object">{opening ? opening.name : name}</SheetTitle>
              {!opening && status}
            </div>
            <SheetDescription>
              <span className="font-mono text-xs wrap-anywhere">
                账户 ID · {opening ? opening.accountId : accountId}
              </span>
            </SheetDescription>
          </SheetHeader>
          <div
            className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-4 pb-4"
            aria-busy={navigating || loading}
          >
            {opening ? <PendingPanelSkeleton rows={8} /> : summary}
            {!opening && sessions && events && (
              <Tabs
                className="min-w-0 overflow-x-clip"
                value={tab}
                onValueChange={(value) => {
                  const next = new URLSearchParams(params.toString())
                  next.set('tab', value === 'events' ? 'events' : 'sessions')
                  // Both panels are already loaded. Sync the URL without another RSC request.
                  window.history.replaceState(null, '', `/dashboard/learners?${next}`)
                }}
              >
                <TabsList variant="line" motion="slide" className="gap-4 px-0">
                  <TabsTrigger value="sessions">会话</TabsTrigger>
                  <TabsTrigger value="events">近期账户记录</TabsTrigger>
                </TabsList>
                <TabsContent value="sessions" motion="slide" className="pt-3">
                  {sessions}
                </TabsContent>
                <TabsContent value="events" motion="slide" className="pt-3">
                  {events}
                </TabsContent>
              </Tabs>
            )}
          </div>
          <SheetActions>
            <Button variant="outline" onClick={close} disabled={navigating}>
              关闭详情
            </Button>
            {!opening && actions}
            {!opening && tab === 'sessions' ? sessionActions : null}
          </SheetActions>
        </SheetContent>
      </Sheet>
    </div>
  )
}
