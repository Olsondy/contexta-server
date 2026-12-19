'use client'

import { ClipboardPenLine, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'

export default function AgentWorkbenchError({ reset }: { reset: () => void }) {
  return (
    <div className="flex min-h-[28rem] items-center justify-center">
      <div className="max-w-md rounded-xl border bg-card p-6 text-center">
        <h2 className="text-lg font-semibold">内容方案未能完整加载</h2>
        <p className="mt-2 text-base leading-7 text-muted-foreground">
          没有显示可能混合新旧对象的部分数据。请重新加载完整上下文；如果对象已归档，请从左侧重新选择。
        </p>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <Button type="button" variant="outline" onClick={reset}>
            <RotateCcw aria-hidden="true" data-icon="inline-start" />
            重新加载
          </Button>
          <Button
            variant="outline"
            nativeButton={false}
            render={<a href="/dashboard/content-plans" />}
          >
            <ClipboardPenLine aria-hidden="true" data-icon="inline-start" />
            打开内容助手
          </Button>
        </div>
      </div>
    </div>
  )
}
