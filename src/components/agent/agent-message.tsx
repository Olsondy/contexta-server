'use client'

import { type ReactNode, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { CopyStatusIcon } from '@/components/ui/copy-status-icon'
import { formatDateTime } from '@/lib/format'

/** User messages beyond this length (for example a pasted word list) start collapsed. */
const LONG_MESSAGE_CHARACTERS = 600
const LONG_MESSAGE_LINES = 12

/** Shown while its `group/message` container is hovered or focused, and always on touch. */
export function MessageCopyButton({ text, label }: { text?: string; label: string }) {
  const content = text?.trim()
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')

  useEffect(() => {
    if (copyState === 'idle') return
    const timer = setTimeout(() => setCopyState('idle'), 1500)
    return () => clearTimeout(timer)
  }, [copyState])

  if (!content) return null

  async function handleCopy() {
    if (!content) return
    try {
      await navigator.clipboard.writeText(content)
      setCopyState('copied')
    } catch {
      setCopyState('failed')
    }
  }

  return (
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
              : label
        }
      >
        <CopyStatusIcon copied={copyState === 'copied'} />
      </Button>
      <span className="sr-only" role="status" aria-live="polite">
        {copyState === 'copied'
          ? '已复制会话内容'
          : copyState === 'failed'
            ? '复制失败，请重试'
            : null}
      </span>
    </>
  )
}

export function MessageTime({ createdAt }: { createdAt?: string }) {
  return (
    <time className="tabular-nums" dateTime={createdAt}>
      {createdAt ? formatDateTime(createdAt) : '刚刚'}
    </time>
  )
}

export function AgentUserMessage({
  children,
  createdAt,
  copyText,
  anchorId,
}: {
  children?: ReactNode
  createdAt?: string
  copyText?: string
  anchorId?: string
}) {
  const [expanded, setExpanded] = useState(false)
  const text = copyText?.trim() ?? ''
  const collapsible =
    text.length > LONG_MESSAGE_CHARACTERS || text.split('\n').length > LONG_MESSAGE_LINES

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
          <MessageTime createdAt={createdAt} /> · 您
        </span>
        <MessageCopyButton text={copyText} label="复制消息内容" />
      </footer>
    </article>
  )
}
