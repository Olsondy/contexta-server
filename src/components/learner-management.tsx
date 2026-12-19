'use client'

import { useRouter, useSearchParams } from 'next/navigation'
import { type ReactNode, useRef, useTransition } from 'react'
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
  const tab = params.get('tab') === 'events' ? 'events' : 'sessions'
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
        const trigger = target.closest<HTMLElement>('[data-learner-detail]')
        if (trigger) triggerRef.current = trigger
      }}
    >
      {children}
      <Sheet
        open={Boolean(accountId)}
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
              <SheetTitle variant="object">{name}</SheetTitle>
              {status}
            </div>
            <SheetDescription>
              <span className="font-mono text-xs wrap-anywhere">账户 ID · {accountId}</span>
            </SheetDescription>
          </SheetHeader>
          <div
            className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-4 pb-4"
            aria-busy={navigating}
          >
            {summary}
            {sessions && events && (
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
            {actions}
            {tab === 'sessions' ? sessionActions : null}
          </SheetActions>
        </SheetContent>
      </Sheet>
    </div>
  )
}
