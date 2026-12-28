'use client'

import { AlertCircle, ChevronRight } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { MessageCopyButton, MessageTime } from '@/components/agent/agent-message'
import { TurnMoon } from '@/components/agent/moon/turn-moon'
import {
  formatTurnSeconds,
  paceSteps,
  type TurnFacts,
  type TurnProgress,
  turnProgress,
  turnSummary,
} from '@/components/agent/turn-progress'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { cn } from '@/lib/utils'

const recoveryText = {
  failed: '本轮没有完成，可检查提示后重新发送。',
  stopped: '停止前已返回的公开内容和处理记录会继续保留。',
} as const

/**
 * One assistant Turn: settled steps, reply, cards, then the moon line that lives as long as the
 * Turn. Public process only; detailed evidence belongs to the Turn trace.
 */
export function AgentTurn({
  latest = false,
  modelLabel,
  startedAt,
  createdAt,
  copyText,
  children,
  cards,
  ...facts
}: TurnFacts & {
  /** The Turn last started on this page keeps its steps open until the next one starts. */
  latest?: boolean
  modelLabel?: string | null
  startedAt?: string
  /** When the reply was stored; absent while it is still streaming. */
  createdAt?: string
  copyText?: string
  children?: ReactNode
  cards?: ReactNode
}) {
  const progress = turnProgress(facts)
  const { mode, active } = progress
  const tookMs = useTurnDuration(active, startedAt, createdAt)
  const busy = active || facts.need?.kind === 'creating'
  // Once the reply is being written, nothing may hold back what is already known.
  const flush = !active || facts.stage?.phase === 'composing'
  const shownSteps = usePacedSteps(progress.steps.length, flush)

  return (
    <article className="group/message w-full min-w-0" data-slot="agent-turn">
      <span className="sr-only">内容运营助手</span>
      <TurnSteps
        steps={progress.steps.slice(0, shownSteps)}
        latest={latest}
        stopped={mode === 'stopped' && !facts.unfinished}
      />
      {children ? <div className="grid gap-3 py-2">{children}</div> : null}
      {cards ? <div className="grid gap-3 py-2">{cards}</div> : null}
      <div className="flex min-h-8 flex-wrap items-center gap-x-2 text-sm leading-6 text-muted-foreground">
        <TurnMoon
          mode={mode}
          className={mode === 'failed' ? 'text-destructive' : 'text-foreground'}
        />
        <span
          data-slot="turn-live-label"
          data-running={busy || undefined}
          role={!latest ? undefined : mode === 'failed' ? 'alert' : 'status'}
          className={cn(
            'min-w-0 wrap-anywhere',
            mode === 'waiting' && 'font-medium text-foreground',
            mode === 'failed' && 'text-destructive',
          )}
        >
          {busy || mode === 'waiting'
            ? progress.label
            : turnSummary(progress, { tookMs, modelLabel })}
        </span>
        {busy ? (
          <Elapsed key={`${progress.label}:${progress.steps.length}`} />
        ) : (
          <span className="flex items-center gap-0.5">
            <MessageTime createdAt={createdAt} />
            <MessageCopyButton text={copyText} label="复制回复内容" />
          </span>
        )}
      </div>
      {(mode === 'failed' || mode === 'stopped') && !facts.unfinished ? (
        <p className="text-sm leading-6 text-muted-foreground">{recoveryText[mode]}</p>
      ) : null}
    </article>
  )
}

function TurnSteps({
  steps,
  latest,
  stopped,
}: {
  steps: TurnProgress['steps']
  latest: boolean
  stopped: boolean
}) {
  const [choice, setChoice] = useState<boolean>()
  // Only steps that settle after the first render grow in; history is simply there.
  const [initial] = useState(steps.length)
  const open = choice ?? latest
  if (!steps.length) return null

  return (
    <Collapsible open={open} onOpenChange={setChoice} data-slot="agent-turn-steps">
      {latest ? null : (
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
          <span className="font-medium text-foreground">处理过程</span>
          <span>{steps.length} 步</span>
        </CollapsibleTrigger>
      )}
      <CollapsibleContent>
        <ol className="text-sm leading-6 text-muted-foreground">
          {steps.map((step, index) => (
            <li
              key={step.id}
              className={cn(
                'grid grid-cols-1 grid-rows-[1fr]',
                index >= initial &&
                  'transition-[grid-template-rows,opacity] duration-(--duration-reveal) ease-(--ease-out) starting:grid-rows-[0fr] starting:opacity-0',
              )}
            >
              <div className="min-h-0 min-w-0 overflow-hidden">
                <TurnStep step={step} stopped={stopped} />
              </div>
            </li>
          ))}
        </ol>
      </CollapsibleContent>
    </Collapsible>
  )
}

function TurnStep({ step, stopped }: { step: TurnProgress['steps'][number]; stopped: boolean }) {
  const failed = step.status === 'failed'
  const line = (
    <>
      {failed ? (
        <AlertCircle className="mt-1.25 size-3.5 shrink-0 text-destructive" aria-hidden="true" />
      ) : null}
      <span className="min-w-0 flex-1 wrap-anywhere">
        <span className={cn('font-medium', failed ? 'text-destructive' : 'text-foreground')}>
          {step.summary}
        </span>
        {step.result ? <span> · {step.result}</span> : null}
        {step.status === 'started' ? <span>{stopped ? '（已停止）' : '（未完成）'}</span> : null}
      </span>
      {step.durationMs === undefined ? null : (
        <span className="shrink-0 tabular-nums">{formatTurnSeconds(step.durationMs)}</span>
      )}
    </>
  )
  if (!step.points?.length) return <div className="flex items-start gap-2 py-0.75">{line}</div>
  return (
    <Collapsible>
      <CollapsibleTrigger className="flex w-full cursor-pointer items-start gap-2 rounded-sm py-0.75 text-left outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset pointer-coarse:min-h-11">
        {line}
        <ChevronRight
          aria-hidden="true"
          className="mt-1.25 size-3.5 shrink-0 transition-transform duration-150 in-aria-expanded:rotate-90 motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="mb-1.5 border-l pl-3 text-xs leading-5.5">
          {[...new Set(step.points)].map((point) => (
            <li key={point} className="wrap-anywhere">
              {point}
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  )
}

/** Seconds since this label appeared; mounted anew for every label. */
function Elapsed() {
  const [ms, setMs] = useState(0)
  useEffect(() => {
    const started = performance.now()
    const timer = setInterval(() => setMs(performance.now() - started), 100)
    return () => clearInterval(timer)
  }, [])
  return (
    <span className="shrink-0 tabular-nums" aria-hidden="true">
      {formatTurnSeconds(ms)}
    </span>
  )
}

/** Measured here for a Turn watched from its start, else read from the stored message times. */
function useTurnDuration(active: boolean, startedAt?: string, createdAt?: string) {
  const [started] = useState(() => (active ? performance.now() : undefined))
  const [measured, setMeasured] = useState<number>()
  useEffect(() => {
    if (active || started === undefined) return
    setMeasured((current) => current ?? performance.now() - started)
  }, [active, started])
  if (measured !== undefined) return measured
  if (started !== undefined || !startedAt || !createdAt) return undefined
  const stored = Date.parse(createdAt) - Date.parse(startedAt)
  return Number.isFinite(stored) && stored >= 0 ? stored : undefined
}

function usePacedSteps(total: number, flush: boolean) {
  const [shown, setShown] = useState(total)
  const lastShownAt = useRef(-Infinity)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    function advance() {
      const now = performance.now()
      const next = paceSteps({
        shown,
        total,
        flush: flush || document.hidden,
        sinceLastMs: now - lastShownAt.current,
      })
      if (next.shown !== shown) {
        lastShownAt.current = now
        setShown(next.shown)
      } else if (next.waitMs !== null) timer = setTimeout(advance, next.waitMs)
    }
    advance()
    document.addEventListener('visibilitychange', advance)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', advance)
    }
  }, [shown, total, flush])
  return flush ? total : Math.min(shown, total)
}
