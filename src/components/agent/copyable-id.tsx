'use client'

import { Check, Copy } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/** A labelled identifier that operators can copy into another page or a bug report. */
export function CopyableId({
  label,
  value,
  className,
  labelHidden = false,
}: {
  label: string
  value: string
  className?: string
  /** Keep the label for screen readers only, e.g. when a table header already names it. */
  labelHidden?: boolean
}) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')

  useEffect(() => {
    if (copyState === 'idle') return
    const timer = setTimeout(() => setCopyState('idle'), 1500)
    return () => clearTimeout(timer)
  }, [copyState])

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(value)
      setCopyState('copied')
    } catch {
      setCopyState('failed')
    }
  }

  return (
    <span
      data-slot="copyable-id"
      className={cn('inline-flex min-w-0 items-center gap-1 text-sm', className)}
    >
      <span className={labelHidden ? 'sr-only' : 'shrink-0 text-muted-foreground'}>{label}</span>
      <code className="min-w-0 font-mono text-xs wrap-anywhere">{value}</code>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="shrink-0 after:-inset-2.5"
        onClick={() => void handleCopy()}
        aria-label={copyState === 'failed' ? `复制 ${label} 失败，重试` : `复制 ${label}`}
      >
        {copyState === 'copied' ? (
          <Check className="size-3 text-success" aria-hidden="true" />
        ) : (
          <Copy className="size-3" aria-hidden="true" />
        )}
      </Button>
      <span className="sr-only" role="status" aria-live="polite">
        {copyState === 'copied' ? `已复制 ${label}` : copyState === 'failed' ? '复制失败' : null}
      </span>
    </span>
  )
}
