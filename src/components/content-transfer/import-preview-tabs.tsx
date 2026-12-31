'use client'

import { Search } from 'lucide-react'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { FilterForm } from '@/components/filter-form'
import {
  PendingNavigationScope,
  PendingPanelSkeleton,
  PendingRegion,
  usePendingTabs,
} from '@/components/pending-navigation'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { PreviewTab } from '@/modules/content-transfer/preview-words'

type Props = {
  current: PreviewTab
  tabs: Array<{ value: PreviewTab; label: string; count: number; href: string }>
  query: string
  children: ReactNode
}

function PreviewTabs({ current, tabs, query, children }: Props) {
  const pending = usePendingTabs(current)
  return (
    <Tabs value={pending.tab} className="min-w-0 gap-4">
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-8 gap-y-3">
        <div className="max-w-full overflow-x-auto overscroll-x-contain scrollbar-none [&::-webkit-scrollbar]:hidden">
          <TabsList
            variant="line"
            motion="slide"
            aria-label="按变化筛选词条"
            activateOnFocus={false}
            className="gap-4 px-0"
          >
            {tabs.map(({ value, label, count, href }) => (
              <TabsTrigger
                key={value}
                value={value}
                nativeButton={false}
                className="tabular-nums"
                render={
                  <Link href={href} scroll={false} onClick={pending.linkClick(value, href)} />
                }
              >
                {label} {count}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <FilterForm
          key={query}
          aria-label="搜索词条"
          resetParams={['page', 'word']}
          className="w-full md:w-56"
        >
          <InputGroup>
            <InputGroupAddon align="inline-start">
              <Search aria-hidden="true" />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              name="q"
              defaultValue={query}
              maxLength={120}
              aria-label="搜索词条"
              placeholder="搜索词条，按回车查找"
            />
          </InputGroup>
        </FilterForm>
      </div>
      <TabsContent value={pending.tab} motion="slide" aria-label="词条">
        {pending.switching ? (
          <PendingPanelSkeleton />
        ) : (
          <PendingRegion className="flex min-w-0 flex-col gap-3">{children}</PendingRegion>
        )}
      </TabsContent>
    </Tabs>
  )
}

export function ImportPreviewTabs(props: Props) {
  return (
    <PendingNavigationScope>
      <PreviewTabs {...props} />
    </PendingNavigationScope>
  )
}
