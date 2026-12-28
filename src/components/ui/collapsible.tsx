'use client'

import { Collapsible as CollapsiblePrimitive } from '@base-ui/react/collapsible'
import { cn } from '@/lib/utils'

function Collapsible({ ...props }: CollapsiblePrimitive.Root.Props) {
  return <CollapsiblePrimitive.Root data-slot="collapsible" {...props} />
}

function CollapsibleTrigger({ ...props }: CollapsiblePrimitive.Trigger.Props) {
  return <CollapsiblePrimitive.Trigger data-slot="collapsible-trigger" {...props} />
}

/**
 * Expands by grid row instead of a measured height: enlarged hit areas count towards scrollHeight
 * and would make the panel jump when it settles. Base UI resets its inline size to `auto` once the
 * panel is open, so content is clipped only while moving and focus rings and lifted cards stay whole.
 * `className` styles the content wrapper; put spacing there, not in a gap on the root.
 */
function CollapsibleContent({
  className,
  children,
  ...props
}: Omit<CollapsiblePrimitive.Panel.Props, 'className'> & { className?: string }) {
  return (
    <CollapsiblePrimitive.Panel
      data-slot="collapsible-content"
      className="grid grid-cols-1 grid-rows-[1fr] transition-[grid-template-rows,opacity] duration-(--duration-reveal) ease-(--ease-out) data-ending-style:grid-rows-[0fr] data-ending-style:opacity-0 data-ending-style:duration-(--duration-reveal-exit) data-starting-style:grid-rows-[0fr] data-starting-style:opacity-0 motion-reduce:transition-opacity [&:not([style*='auto'])>*]:overflow-y-clip"
      {...props}
    >
      <div className={cn('flow-root min-h-0 min-w-0', className)}>{children}</div>
    </CollapsiblePrimitive.Panel>
  )
}

export { Collapsible, CollapsibleContent, CollapsibleTrigger }
