'use client'

import { usePathname, useSearchParams } from 'next/navigation'
import type { ReactNode } from 'react'
import { PendingPanelSkeleton, usePendingTabs } from '@/components/pending-navigation'
import { BadgeDot } from '@/components/ui/badge'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

export type WordLibraryTab = 'all' | 'review'

/** “全部词条 / 审核队列” live in the URL; switching keeps the learning purpose and drops list-only state. */
export function WordLibraryTabs({
  tab,
  reviewCount,
  children,
}: {
  tab: WordLibraryTab
  reviewCount: number
  children: ReactNode
}) {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const tabs = usePendingTabs(tab)
  return (
    <Tabs
      value={tabs.tab}
      onValueChange={(value) => {
        if (value !== 'all' && value !== 'review') return
        const next = new URLSearchParams()
        const purpose = searchParams.get('purpose')
        if (purpose) next.set('purpose', purpose)
        if (value === 'review') next.set('tab', 'review')
        tabs.select(value, next.size ? `${pathname}?${next}` : pathname)
      }}
      className="min-w-0 gap-4 overflow-x-clip"
    >
      <TabsList variant="line" motion="slide" aria-label="内容管理" className="gap-4 px-0">
        <TabsTrigger value="all">全部词条</TabsTrigger>
        <TabsTrigger value="review">
          审核队列
          {reviewCount > 0 ? (
            <>
              <BadgeDot tone="warning" />
              <span className="sr-only">（{reviewCount} 项待审核）</span>
            </>
          ) : null}
        </TabsTrigger>
      </TabsList>
      <TabsContent value={tabs.tab} motion="slide" className="flex min-w-0 flex-col gap-4">
        {tabs.switching ? <PendingPanelSkeleton /> : children}
      </TabsContent>
    </Tabs>
  )
}
