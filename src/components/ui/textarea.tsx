import type * as React from 'react'

import { cn } from '@/lib/utils'

/** `plain` reads as body text and shows its box only on hover, focus or error. */
function Textarea({
  className,
  variant = 'default',
  ...props
}: React.ComponentProps<'textarea'> & { variant?: 'default' | 'plain' }) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'flex field-sizing-content min-h-16 w-full rounded-input border border-input bg-transparent px-2.5 py-2 text-base transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40',
        variant === 'plain' &&
          'min-h-0 py-1 border-transparent px-2 leading-7 hover:border-input md:text-base pointer-coarse:border-input dark:bg-transparent',
        className,
      )}
      {...props}
    />
  )
}

export { Textarea }
