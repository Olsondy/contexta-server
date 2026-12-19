'use client'

import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

export type ListPopoverItem = { key: string; primary: string; secondary?: string }

/**
 * A count that opens the full list, such as a theme's wordbooks or its remaining scenes. An empty
 * list shows a dash instead of a button.
 */
export function ListPopover({
  label,
  ariaLabel,
  items,
}: {
  /** Visible trigger text, e.g. "3 本" or "+5". */
  label: string
  ariaLabel: string
  items: readonly ListPopoverItem[]
}) {
  if (items.length === 0) return <span className="text-muted-foreground">—</span>
  return (
    <Popover>
      <PopoverTrigger
        render={<Button variant="ghost" size="xs" className="-ml-2 tabular-nums" />}
        aria-label={ariaLabel}
      >
        {label}
        <ChevronDown
          aria-hidden="true"
          data-icon="inline-end"
          className="text-muted-foreground transition-transform duration-150 ease-(--ease-out) in-aria-expanded:rotate-180 motion-reduce:transition-none"
        />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-fit max-w-[min(28rem,calc(100vw-2rem))]">
        <ul className="flex flex-col gap-2">
          {items.map((item) => (
            <li key={item.key} className="flex min-w-0 items-baseline justify-between gap-4">
              <span className="wrap-anywhere">{item.primary}</span>
              {item.secondary ? (
                <span className="shrink-0 text-xs text-muted-foreground">{item.secondary}</span>
              ) : null}
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}
