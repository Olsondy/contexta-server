'use client'

import type { ReactNode } from 'react'
import {
  PendingPanelSkeleton,
  pendingPanelProps,
  usePendingTabs,
} from '@/components/pending-navigation'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

export type PurposeThemeTab = 'purposes' | 'themes'

/**
 * Switches between the purpose and theme tabs through the URL. The server renders only the
 * active tab's panel; the other shows a skeleton while its data loads.
 */
export function PurposeThemeTabs({
  tab,
  hrefs,
  purposes,
  themes,
}: {
  tab: PurposeThemeTab
  hrefs: Record<PurposeThemeTab, string>
  purposes: ReactNode
  themes: ReactNode
}) {
  const tabs = usePendingTabs<PurposeThemeTab>(tab)
  const panel = (value: PurposeThemeTab, content: ReactNode) => (
    <TabsContent value={value} {...pendingPanelProps(tabs.pending, 'flex min-w-0 flex-col gap-4')}>
      {tabs.tab === tab ? content : <PendingPanelSkeleton />}
    </TabsContent>
  )
  return (
    <Tabs
      value={tabs.tab}
      onValueChange={(value: unknown) => {
        if (value === 'purposes') tabs.select('purposes', hrefs.purposes)
        else if (value === 'themes') tabs.select('themes', hrefs.themes)
      }}
      className="-mx-2 min-w-0 gap-4 overflow-x-clip px-2"
    >
      <TabsList variant="line" motion="slide" aria-label="用途主题" className="gap-4 px-0">
        <TabsTrigger value="purposes">学习用途</TabsTrigger>
        <TabsTrigger value="themes">内容主题</TabsTrigger>
      </TabsList>
      {panel('purposes', purposes)}
      {panel('themes', themes)}
    </Tabs>
  )
}
