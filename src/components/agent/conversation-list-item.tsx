'use client'

import { Pencil } from 'lucide-react'
import { useState, useTransition } from 'react'
import { toast } from 'sonner'
import { renameSchemeConversationAction } from '@/app/dashboard/(protected)/content-plans/actions'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatDateTime } from '@/lib/format'
import { cn } from '@/lib/utils'
import { CONVERSATION_TITLE_MAX_LENGTH } from '@/modules/content/generation/conversation-title'
import type { SchemeWorkbenchConversationDto } from '@/modules/content/generation/workbench-service'

export function ConversationListItem({
  conversation,
  current,
  canRename,
  onOpen,
}: {
  conversation: SchemeWorkbenchConversationDto
  current: boolean
  canRename: boolean
  onOpen: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [pendingTitle, setPendingTitle] = useState<string | null>(null)
  const [saving, startSaving] = useTransition()
  const shownTitle = pendingTitle ?? conversation.title

  function save(value: string) {
    setEditing(false)
    const title = value.trim()
    if (title === (conversation.customTitle ?? '') || (title && title === conversation.title)) {
      return
    }
    setPendingTitle(title || null)
    startSaving(async () => {
      const result = await renameSchemeConversationAction({
        conversationId: conversation.id,
        title,
      })
      setPendingTitle(null)
      if (result.error) toast.error(result.error)
    })
  }

  if (editing) {
    return (
      <div className="rounded-md bg-accent-muted px-2.5 py-2">
        <Input
          aria-label="会话名称"
          defaultValue={conversation.customTitle ?? conversation.title}
          maxLength={CONVERSATION_TITLE_MAX_LENGTH}
          autoFocus
          onFocus={(event) => event.currentTarget.select()}
          onBlur={(event) => save(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault()
              save(event.currentTarget.value)
            } else if (event.key === 'Escape') {
              event.preventDefault()
              setEditing(false)
            }
          }}
          className="bg-card"
        />
      </div>
    )
  }

  return (
    <div data-highlight-item="" className="group/conversation relative min-w-0">
      <button
        type="button"
        aria-current={current ? 'page' : undefined}
        className={cn(
          'w-full rounded-md px-2.5 py-3 text-left outline-none transition-colors group-hover/conversation:text-accent-muted-foreground active:bg-accent-muted active:text-accent-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50',
          canRename && 'pr-10',
          current && 'bg-accent-muted text-accent-muted-foreground',
        )}
        onClick={onOpen}
        onDoubleClick={canRename ? () => setEditing(true) : undefined}
      >
        <span
          className={cn(
            'block truncate text-sm font-medium',
            current && 'font-semibold',
            saving && 'opacity-70',
          )}
        >
          {shownTitle}
        </span>
        <span
          className={cn(
            'mt-1 block truncate text-sm group-hover/conversation:text-accent-muted-foreground/80 group-active/conversation:text-accent-muted-foreground/80',
            current ? 'text-accent-muted-foreground/80' : 'text-muted-foreground',
          )}
        >
          更新于{' '}
          <time className="tabular-nums" dateTime={conversation.updatedAt}>
            {formatDateTime(conversation.updatedAt)}
          </time>
        </span>
      </button>
      {canRename ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="absolute top-2 right-1.5 text-muted-foreground opacity-0 transition-opacity group-hover/conversation:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                aria-label={`重命名“${shownTitle}”`}
                disabled={saving}
                onClick={() => setEditing(true)}
              />
            }
          >
            <Pencil aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent side="right">重命名</TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  )
}
