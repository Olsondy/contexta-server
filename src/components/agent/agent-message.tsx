'use client'

import { Check, Copy } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { AgentActivity, type AgentActivityProps } from '@/components/agent/agent-activity'
import { AgentTurnStage } from '@/components/agent/agent-turn-stage'
import { AssistantAvatar } from '@/components/agent/assistant-avatar'
import {
  type AssistantAvatarPresentation,
  assistantAvatarForTurn,
} from '@/components/agent/avatar/state'
import { Button } from '@/components/ui/button'
import { formatDateTime } from '@/lib/format'
import type { AgentTurnStage as AgentTurnStageValue } from '@/modules/content/generation/agent-turn-presentation'

/** User messages beyond this length (for example a pasted word list) start collapsed. */
const LONG_MESSAGE_CHARACTERS = 600
const LONG_MESSAGE_LINES = 12

export function AgentMessage({
  messageRole,
  children,
  createdAt,
  modelLabel,
  copyText,
  anchorId,
  activity,
  stage,
  stageLive = false,
  pending = false,
  avatar,
}: {
  messageRole: 'user' | 'assistant'
  children?: ReactNode
  createdAt?: string
  modelLabel?: string | null
  copyText?: string
  anchorId?: string
  activity?: Omit<AgentActivityProps, 'metadata'>
  stage?: AgentTurnStageValue
  stageLive?: boolean
  pending?: boolean
  avatar?: AssistantAvatarPresentation
}) {
  const timeLabel = createdAt ? formatDateTime(createdAt) : '刚刚'
  const normalizedCopyText = copyText?.trim()
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [expanded, setExpanded] = useState(false)
  const collapsible =
    messageRole === 'user' &&
    normalizedCopyText !== undefined &&
    (normalizedCopyText.length > LONG_MESSAGE_CHARACTERS ||
      normalizedCopyText.split('\n').length > LONG_MESSAGE_LINES)

  useEffect(() => {
    if (copyState === 'idle') return
    const timer = setTimeout(() => setCopyState('idle'), 1500)
    return () => clearTimeout(timer)
  }, [copyState])

  async function handleCopy() {
    if (!normalizedCopyText) return
    try {
      await navigator.clipboard.writeText(normalizedCopyText)
      setCopyState('copied')
    } catch {
      setCopyState('failed')
    }
  }

  const copyAction = normalizedCopyText ? (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="opacity-0 after:-inset-2.5 transition-opacity duration-150 group-hover/message:opacity-100 focus-visible:opacity-100 md:after:-inset-2.5 pointer-coarse:opacity-100"
        onClick={() => void handleCopy()}
        aria-label={
          copyState === 'copied'
            ? '已复制会话内容'
            : copyState === 'failed'
              ? '复制失败，重试'
              : messageRole === 'user'
                ? '复制消息内容'
                : '复制回复内容'
        }
      >
        {copyState === 'copied' ? (
          <Check className="size-3 text-success" aria-hidden="true" />
        ) : (
          <Copy className="size-3" aria-hidden="true" />
        )}
      </Button>
      <span className="sr-only" role="status" aria-live="polite">
        {copyState === 'copied'
          ? '已复制会话内容'
          : copyState === 'failed'
            ? '复制失败，请重试'
            : null}
      </span>
    </>
  ) : null

  if (messageRole === 'user') {
    return (
      <article
        id={anchorId}
        tabIndex={anchorId ? -1 : undefined}
        className="group/message ml-auto flex max-w-[94%] scroll-mt-24 flex-col items-end gap-1 rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:max-w-[82%]"
      >
        <div className="rounded-xl bg-accent-muted px-4 py-3 text-foreground dark:text-accent-muted-foreground">
          <div className={collapsible && !expanded ? 'max-h-36 overflow-hidden' : undefined}>
            {children}
          </div>
          {collapsible ? (
            <Button
              type="button"
              variant="link"
              size="sm"
              className="mt-1 px-0"
              aria-expanded={expanded}
              onClick={() => setExpanded((current) => !current)}
            >
              {expanded ? '收起' : '展开全部'}
            </Button>
          ) : null}
        </div>
        <footer className="flex min-h-6 items-center gap-0.5 px-1 text-sm leading-5 text-muted-foreground">
          <span>
            <time className="tabular-nums" dateTime={createdAt}>
              {timeLabel}
            </time>{' '}
            · 您
          </span>
          {copyAction}
        </footer>
      </article>
    )
  }

  const busyStage = stage?.phase === 'understanding' || stage?.phase === 'composing'
  const assistantMetadata = (
    <header className="flex min-h-6 min-w-0 items-center gap-2 text-xs leading-5 text-muted-foreground">
      <AssistantAvatar {...(avatar ?? assistantAvatarForTurn({ stage, current: stageLive }))} />
      <span className="sr-only">内容运营助手</span>
      {busyStage ? <AgentTurnStage stage={stage} live={stageLive} /> : null}
      {busyStage && modelLabel ? <span aria-hidden="true">·</span> : null}
      {modelLabel ? (
        <span className="min-w-0 truncate" title={modelLabel}>
          {modelLabel}
        </span>
      ) : null}
    </header>
  )

  const outputPending = pending || busyStage || stage?.phase === 'acting'
  const assistantFooter = outputPending ? null : (
    <footer className="mt-1 flex min-h-6 items-center gap-0.5 text-sm leading-5 text-muted-foreground">
      <time className="tabular-nums" dateTime={createdAt}>
        {timeLabel}
      </time>
      {copyAction}
    </footer>
  )

  if (stage?.phase === 'failed' || stage?.phase === 'interrupted') {
    return (
      <article className="group/message w-full">
        <div className="min-w-0">
          {activity ? <AgentActivity {...activity} /> : null}
          {assistantMetadata}
          <AgentTurnStage stage={stage} live={stageLive} />
          {children ? <div className="mt-3 grid gap-3">{children}</div> : null}
          {assistantFooter}
        </div>
      </article>
    )
  }

  return (
    <article className="group/message w-full">
      <div className="min-w-0">
        {activity ? (
          <AgentActivity {...activity} metadata={assistantMetadata} />
        ) : (
          assistantMetadata
        )}
        {children ? <div className="mt-2 grid gap-3">{children}</div> : null}
        {assistantFooter}
      </div>
    </article>
  )
}
