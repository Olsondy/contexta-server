'use client'

import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from '@/components/ui/empty'

export default function WordRegistryError({ reset }: { reset: () => void }) {
  return (
    <Empty role="alert">
      <EmptyHeader>
        <EmptyTitle>词条加载失败</EmptyTitle>
        <EmptyDescription>请重试，筛选条件会保留。</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" onClick={reset}>
          重新加载
        </Button>
      </EmptyContent>
    </Empty>
  )
}
