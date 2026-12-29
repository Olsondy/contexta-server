'use client'

import { ArrowUp, ListPlus, Square, X } from 'lucide-react'
import { type KeyboardEvent, type ReactNode, type Ref, useId } from 'react'
import { Button } from '@/components/ui/button'
import { AGENT_MESSAGE_MAX_LENGTH } from '@/modules/content/generation/agent-message-limit'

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
  const lengthErrorId = useId()
  // A queued message is sent together with what is typed after it, so both count.
  const messageLength = (busy && queued ? `${queued}\n${value.trim()}` : value.trim()).length
  const tooLong = Boolean(value.trim()) && messageLength > AGENT_MESSAGE_MAX_LENGTH
  const canSend = !disabled && !tooLong && Boolean(value.trim())
  const canQueue = Boolean(onQueue) && busy && !stopping && canSend

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    if (!canSend) return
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

      <div className="relative flex flex-col rounded-composer border border-input bg-card shadow-composer transition-colors focus-within:border-ring">
        {queued ? (
          <div
            data-slot="agent-queued-message"
            className="flex items-start gap-2 border-b px-5 py-2.5 text-sm"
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
          aria-invalid={tooLong || undefined}
          aria-describedby={tooLong ? lengthErrorId : undefined}
          placeholder={placeholder}
          rows={2}
          className="min-h-16 max-h-40 w-full resize-none overflow-y-auto border-0 bg-transparent px-5 pt-4 pb-1 text-base leading-7 text-foreground placeholder:text-muted-foreground outline-none ring-0 focus:ring-0"
        />
        {tooLong ? (
          <p id={lengthErrorId} role="alert" className="px-5 pt-1 text-sm text-destructive">
            最多 {AGENT_MESSAGE_MAX_LENGTH.toLocaleString('en-US')} 字，已超出{' '}
            {(messageLength - AGENT_MESSAGE_MAX_LENGTH).toLocaleString('en-US')}{' '}
            字，请精简或分批发送
          </p>
        ) : null}
        {/* The conversation avatar sits at the left end of this row. */}
        <div className="flex min-h-11 items-center justify-between gap-3 pt-1 pr-3 pb-3 pl-14">
          <div className="min-w-0 max-w-full shrink overflow-hidden">{controls}</div>
          {busy ? (
            <div className="flex shrink-0 items-center gap-2">
              {canQueue ? (
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  className="rounded-full px-3.5"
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
                size="icon-lg"
                className="rounded-full"
                onClick={onCancel}
                disabled={stopping}
                aria-label={stopping ? '正在停止回复' : '停止生成回复'}
                title={stopping ? '正在停止' : '停止'}
              >
                <Square className="size-3.5 fill-current" />
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              variant="default"
              size="icon-lg"
              className="shrink-0 rounded-full"
              onClick={onSend}
              disabled={!canSend}
              aria-label="发送消息"
              title="发送"
            >
              <ArrowUp className="size-5" />
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
