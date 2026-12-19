'use client'

import { AlertCircle, Check, ChevronRight, CircleDashed, Loader2 } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { publicActivityLines } from '@/components/agent/agent-turn-history'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { cn } from '@/lib/utils'
import type { SchemeAgentToolActivity } from '@/modules/content/generation/scheme-chat-contracts'

/** Public execution summaries only; detailed evidence belongs to the Turn trace. */
export type AgentActivityProps = {
  activities: SchemeAgentToolActivity[]
  busy?: boolean
  interrupted?: boolean
  metadata?: ReactNode
}

function ActivityStepIcon({
  status,
  busy,
}: {
  status: SchemeAgentToolActivity['status']
  busy: boolean
}) {
  if (status === 'failed') {
    return <AlertCircle className="mt-1 size-3 shrink-0 text-destructive" aria-hidden="true" />
  }
  if (status === 'started' && busy) {
    return (
      <Loader2
        className="mt-1 size-3 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
        aria-hidden="true"
      />
    )
  }
  if (status === 'started') {
    return (
      <CircleDashed className="mt-1 size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
    )
  }
  return <Check className="mt-1 size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
}

export function AgentActivity({
  activities,
  busy = false,
  interrupted = false,
  metadata,
}: AgentActivityProps) {
  const [expanded, setExpanded] = useState<boolean | null>(null)
  const lines = publicActivityLines(activities)
  if (!busy && lines.length === 0) return null

  const open = expanded ?? busy
  const statusLabel = busy
    ? '正在执行'
    : interrupted
      ? '处理已停止'
      : lines.some((line) => line.status === 'failed')
        ? '处理过程（含失败记录）'
        : lines.some((line) => line.status === 'started')
          ? '处理过程（有未结束记录）'
          : '处理过程'
  const label = lines.length ? `${statusLabel} · ${lines.length} 个步骤` : statusLabel

  return (
    <Collapsible
      open={open}
      onOpenChange={setExpanded}
      data-slot="agent-activity"
      className="max-w-[72ch] text-muted-foreground"
    >
      <CollapsibleTrigger
        render={<Button variant="ghost" size="sm" />}
        className="-ml-2 max-w-full justify-start px-2 font-normal text-muted-foreground after:-inset-y-2 hover:bg-transparent hover:text-foreground aria-expanded:bg-transparent md:after:-inset-y-2 dark:hover:bg-transparent dark:aria-expanded:bg-transparent"
        aria-label={`${open ? '收起' : '展开'}处理过程`}
      >
        <ChevronRight
          aria-hidden="true"
          className={cn(
            'size-3.5 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none',
            open && 'rotate-90',
          )}
        />
        <span className="truncate" role="status">
          {label}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="grid gap-1.5 border-b border-dashed border-border pl-4 pt-1.5 pb-2.5 text-xs leading-5 wrap-break-word">
          {lines.length ? (
            lines.map((line) => (
              <div key={line.id} className="flex items-start gap-1.5">
                <ActivityStepIcon status={line.status} busy={busy} />
                <div className="min-w-0">
                  <div>
                    {line.summary}
                    {line.status === 'failed'
                      ? line.summary.includes('失败')
                        ? null
                        : '（失败）'
                      : line.status === 'started' && !busy
                        ? interrupted
                          ? '（已停止）'
                          : '（未完成）'
                        : null}
                  </div>
                  {line.status !== 'started' && line.result && line.result !== line.summary ? (
                    <p className="mt-0.5 text-foreground">{line.result}</p>
                  ) : null}
                </div>
              </div>
            ))
          ) : (
            <div className="flex items-center gap-1.5">
              <Loader2
                className="size-3 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
                aria-hidden="true"
              />
              <span>正在处理请求……</span>
            </div>
          )}
        </div>
      </CollapsibleContent>
      {metadata ? <div className="mt-2">{metadata}</div> : null}
    </Collapsible>
  )
}
