'use client'

import { RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyTitle } from '@/components/ui/empty'

export function GenerationConfigError({ label, reset }: { label: string; reset: () => void }) {
  return (
    <Empty className="border">
      <EmptyTitle>{label}暂时无法加载</EmptyTitle>
      <EmptyDescription>相关数据没有加载完成，请稍后重试。</EmptyDescription>
      <EmptyContent>
        <Button type="button" variant="outline" onClick={reset}>
          <RotateCcw data-icon="inline-start" />
          重新加载
        </Button>
      </EmptyContent>
    </Empty>
  )
}
