'use client'

import { AlertCircle, Check, ChevronRight, CircleDashed, Loader2 } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { publicActivityLines } from '@/components/agent/agent-turn-history'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { cn } from '@/lib/utils'
import type { SchemeAgentToolActivity } from '@/modules/content/generation/scheme-chat-contracts'

/** Public process steps only; detailed evidence belongs to the Turn trace. */
export type AgentActivityProps = {
  activities: SchemeAgentToolActivity[]
  busy?: boolean
  interrupted?: boolean
  metadata?: ReactNode
}

function StepIcon({
  status,
  current,
}: {
  status: SchemeAgentToolActivity['status']
  current: boolean
}) {
  if (status === 'failed') {
    return <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-destructive" aria-hidden="true" />
  }
  if (current) {
    return (
      <Loader2
        className="mt-0.5 size-3.5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
        aria-hidden="true"
      />
    )
  }
  if (status === 'started') {
    return (
      <CircleDashed className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
    )
  }
  return <Check className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
}

function seconds(ms: number): string {
  return `${(ms / 1_000).toFixed(ms < 10_000 ? 1 : 0)} 秒`
}

export function AgentActivity({
  activities,
  busy = false,
  interrupted = false,
  metadata,
}: AgentActivityProps) {
  const [open, setOpen] = useState(false)
  const lines = publicActivityLines(activities)
  if (!busy && lines.length === 0) return metadata ?? null

  const current = busy ? lines.at(-1) : undefined
  const failed = lines.filter((line) => line.status === 'failed').length
  const elapsedMs = Math.max(0, ...lines.map((line) => line.offsetMs ?? 0))
  const head = busy
    ? {
        title: '思考中',
        detail: current
          ? [current.summary, current.result].filter(Boolean).join(' · ')
          : '正在理解你的需求',
      }
    : {
        title: interrupted ? '处理已停止' : '处理过程',
        detail: [
          `${lines.length} 步`,
          failed ? `${failed} 步未完成` : undefined,
          !interrupted && elapsedMs ? seconds(elapsedMs) : undefined,
        ]
          .filter(Boolean)
          .join(' · '),
      }

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      data-slot="agent-activity"
      className="max-w-[72ch] text-muted-foreground"
    >
      <CollapsibleTrigger
        render={<Button variant="ghost" size="sm" />}
        className="-ml-2 max-w-full justify-start gap-1.5 px-2 font-normal text-muted-foreground after:-inset-y-2 hover:bg-transparent hover:text-foreground aria-expanded:bg-transparent md:after:-inset-y-2 dark:hover:bg-transparent dark:aria-expanded:bg-transparent"
        aria-label={`${open ? '收起' : '展开'}处理过程`}
      >
        <ChevronRight
          aria-hidden="true"
          className={cn(
            'size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none',
            open && 'rotate-90',
          )}
        />
        <span className="flex min-w-0 items-baseline gap-1.5" role="status">
          <span className="shrink-0 font-medium text-foreground">{head.title}</span>
          <span className="min-w-0 truncate">{head.detail}</span>
          {busy && lines.length ? (
            <span className="shrink-0 tabular-nums">{lines.length}</span>
          ) : null}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ol className="grid gap-3 border-b border-dashed border-border pt-2 pb-3 pl-4 text-sm leading-6">
          {lines.length ? (
            lines.map((line, index) => {
              const isCurrent = busy && index === lines.length - 1
              return (
                <li key={line.id} className="flex items-start gap-2">
                  <StepIcon status={line.status} current={isCurrent} />
                  <div className="min-w-0 flex-1 wrap-break-word">
                    <div>
                      <span className="font-medium text-foreground">{line.summary}</span>
                      {line.result ? <span> · {line.result}</span> : null}
                      {line.status === 'started' && !isCurrent ? (
                        <span>{interrupted ? '（已停止）' : '（未完成）'}</span>
                      ) : null}
                    </div>
                    {line.points?.length ? (
                      <ul className="mt-1 grid gap-0.5 text-xs leading-5">
                        {[...new Set(line.points)].map((point) => (
                          <li key={point}>{point}</li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                </li>
              )
            })
          ) : (
            <li className="flex items-center gap-2">
              <Loader2
                className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              <span>正在理解你的需求</span>
            </li>
          )}
        </ol>
      </CollapsibleContent>
      {metadata ? <div className="mt-2">{metadata}</div> : null}
    </Collapsible>
  )
}
