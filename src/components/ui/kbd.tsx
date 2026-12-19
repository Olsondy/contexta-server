import { cn } from '@/lib/utils'

function Kbd({
  className,
  variant = 'default',
  ...props
}: React.ComponentProps<'kbd'> & { variant?: 'default' | 'shortcut' }) {
  return (
    <kbd
      data-slot="kbd"
      data-variant={variant}
      className={cn(
        "pointer-events-none inline-flex h-5 w-fit min-w-5 items-center justify-center gap-1 rounded-sm bg-muted px-1 font-sans text-xs font-medium text-muted-foreground select-none in-data-[slot=tooltip-content]:bg-accent-foreground/15 in-data-[slot=tooltip-content]:text-accent-foreground [&_svg:not([class*='size-'])]:size-3",
        variant === 'shortcut' && 'h-7 gap-1.5 rounded-input border border-border px-1.5 text-sm',
        className,
      )}
      {...props}
    />
  )
}

function KbdGroup({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <kbd
      data-slot="kbd-group"
      className={cn('inline-flex items-center gap-1', className)}
      {...props}
    />
  )
}

export { Kbd, KbdGroup }
