'use client'

import { ChevronRight } from 'lucide-react'
import { useState } from 'react'
import type { ClarificationAnswerEntry } from '@/components/agent/agent-clarification-history'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { cn } from '@/lib/utils'

/** Read-only record of one submitted clarification card. */
export function AgentClarificationAnswers({
  entries,
}: {
  entries: readonly ClarificationAnswerEntry[]
}) {
  const [open, setOpen] = useState(true)

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      data-slot="agent-clarification-answers"
      className="w-full min-w-0"
    >
      <CollapsibleTrigger
        render={<Button variant="ghost" size="sm" />}
        className="-ml-2 max-w-full justify-start px-2 font-normal text-muted-foreground after:-inset-y-2 hover:bg-transparent hover:text-foreground aria-expanded:bg-transparent md:after:-inset-y-2 dark:hover:bg-transparent dark:aria-expanded:bg-transparent"
        aria-label={`${open ? '收起' : '展开'}澄清回答`}
      >
        <ChevronRight
          aria-hidden="true"
          className={cn(
            'size-3.5 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none',
            open && 'rotate-90',
          )}
        />
        <span className="truncate">澄清回答 · {entries.length} 项</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <dl className="mt-1.5 grid gap-3 rounded-xl bg-muted px-4 py-3 text-base leading-6 wrap-break-word">
          {entries.map((entry) => (
            <div key={entry.questionId} className="min-w-0">
              <dt className="text-muted-foreground">{entry.question}</dt>
              <dd className="mt-0.5 whitespace-pre-line text-foreground">{entry.value}</dd>
            </div>
          ))}
        </dl>
      </CollapsibleContent>
    </Collapsible>
  )
}
