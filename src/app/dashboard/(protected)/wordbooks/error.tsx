'use client'

import { RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyTitle } from '@/components/ui/empty'

export default function WordbooksError({ reset }: { reset: () => void }) {
  return (
    <Empty className="border">
      <EmptyTitle>词本暂时无法加载</EmptyTitle>
      <EmptyDescription>请稍后重新加载；如果一直失败，请联系系统管理员。</EmptyDescription>
      <EmptyContent>
        <Button type="button" variant="outline" onClick={reset}>
          <RotateCcw data-icon="inline-start" />
          重新加载
        </Button>
      </EmptyContent>
    </Empty>
  )
}
