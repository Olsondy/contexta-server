'use client'

import { ArrowUp, ListPlus, Square, X } from 'lucide-react'
import type { KeyboardEvent, ReactNode, Ref } from 'react'
import { Button } from '@/components/ui/button'

/** Selectively adapted from AICSS PromptInput; Contexta injects only governed controls. */
export function AgentComposer({
  value,
  onChange,
  onSend,
  onQueue,
  queued = null,
  onWithdrawQueued,
  onCancel,
  busy,
  stopping = false,
  disabled,
  ariaLabel = '向内容运营助手描述需求',
  placeholder = '描述你的内容需求，或继续补充要求……',
  controls,
  textareaRef,
  suggestions,
  onSelectSuggestion,
}: {
  value: string
  onChange: (value: string) => void
  onSend: () => void
  /** Holds the message until the running reply finishes; without it the input waits. */
  onQueue?: () => void
  queued?: string | null
  onWithdrawQueued?: () => void
  onCancel: () => void
  busy: boolean
  stopping?: boolean
  disabled?: boolean
  ariaLabel?: string
  placeholder?: string
  controls?: ReactNode
  textareaRef?: Ref<HTMLTextAreaElement>
  suggestions?: { label: string; prompt: string }[]
  onSelectSuggestion?: (prompt: string) => void
}) {
  const canQueue = Boolean(onQueue) && busy && !stopping && !disabled && Boolean(value.trim())

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    if (!value.trim() || disabled) return
    if (!busy) onSend()
    else if (canQueue) onQueue?.()
  }

  return (
    <div data-slot="agent-composer" className="grid gap-2">
      {suggestions && suggestions.length > 0 ? (
        <section
          className="flex items-center gap-1.5 overflow-x-auto px-0.5 py-2 text-sm select-none"
          aria-label="快捷建议"
        >
          {suggestions.map((item) => {
            return (
              <Button
                key={item.label}
                type="button"
                variant="ghost"
                disabled={disabled || busy}
                onClick={() => onSelectSuggestion?.(item.prompt)}
                className="shrink-0 font-normal text-muted-foreground hover:text-accent-muted-foreground dark:hover:text-accent-muted-foreground"
              >
                {item.label}
              </Button>
            )
          })}
        </section>
      ) : null}

      <div className="relative flex flex-col rounded-input border border-input bg-card transition-colors focus-within:border-ring focus-within:outline focus-within:-outline-offset-1 focus-within:outline-ring">
        {queued ? (
          <div
            data-slot="agent-queued-message"
            className="flex items-start gap-2 border-b px-4 py-2 text-sm"
          >
            <ListPlus className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <p className="line-clamp-2 min-w-0 flex-1 whitespace-pre-wrap wrap-break-word">
              <span className="sr-only">待发送：</span>
              {queued}
            </p>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="-my-1 shrink-0 text-muted-foreground"
              onClick={onWithdrawQueued}
              aria-label="撤回待发送消息"
              title="撤回到输入框"
            >
              <X />
            </Button>
          </div>
        ) : null}
        <textarea
          ref={textareaRef}
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
          onKeyDown={onKeyDown}
          disabled={disabled}
          aria-label={ariaLabel}
          placeholder={placeholder}
          rows={2}
          className="min-h-16 max-h-40 w-full resize-none overflow-y-auto border-0 bg-transparent px-4 pt-3 pb-1 text-base leading-7 text-foreground placeholder:text-muted-foreground outline-none ring-0 focus:ring-0"
        />
        <div className="flex min-h-11 items-center justify-between gap-3 px-2.5 pt-0.5 pb-2">
          <div className="min-w-0 max-w-full shrink overflow-hidden">{controls}</div>
          {busy ? (
            <div className="flex shrink-0 items-center gap-2">
              {canQueue ? (
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  onClick={onQueue}
                  aria-label="本轮回复结束后发送"
                >
                  <ListPlus data-icon="inline-start" />
                  排队
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="lg"
                className="min-w-24"
                onClick={onCancel}
                disabled={stopping}
                aria-label={stopping ? '正在停止回复' : '停止生成回复'}
              >
                <Square data-icon="inline-start" className="fill-current" />
                {stopping ? '正在停止' : '停止'}
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              variant="default"
              size="lg"
              className="min-w-24"
              onClick={onSend}
              disabled={disabled || !value.trim()}
              aria-label="发送消息"
            >
              <ArrowUp data-icon="inline-start" />
              发送
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
