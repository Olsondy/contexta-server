import { mergeProps } from '@base-ui/react/merge-props'
import { useRender } from '@base-ui/react/use-render'
import { cva, type VariantProps } from 'class-variance-authority'
import type { ComponentProps } from 'react'

import { cn } from '@/lib/utils'

const badgeVariants = cva(
  'group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-0.5 overflow-hidden rounded-4xl border border-transparent px-2 text-xs leading-4 font-medium whitespace-nowrap transition-[color,background-color,border-color] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&>svg]:pointer-events-none [&>svg]:size-3',
  {
    variants: {
      variant: {
        status: 'h-auto gap-1.5 border-border bg-card py-1 text-foreground font-semibold',
        default: 'bg-primary text-primary-foreground [a]:hover:bg-primary/80',
        secondary: 'bg-accent-muted text-accent-muted-foreground [a]:hover:bg-accent-muted/80',
        destructive:
          'border-destructive/20 bg-destructive/10 text-destructive focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:focus-visible:ring-destructive/40 [a]:hover:bg-destructive/20',
        outline:
          'border-border text-foreground dark:border-accent-muted [a]:hover:bg-muted [a]:hover:text-muted-foreground',
        success:
          'border-success/20 bg-success/10 text-success focus-visible:ring-success/20 dark:bg-success/20 dark:focus-visible:ring-success/40 [a]:hover:bg-success/20',
        warning:
          'border-warning/20 bg-warning/10 text-warning focus-visible:ring-warning/20 dark:bg-warning/20 dark:focus-visible:ring-warning/40 [a]:hover:bg-warning/20',
        ghost: 'hover:bg-muted hover:text-muted-foreground dark:hover:bg-muted/50',
        link: 'text-accent-strong underline-offset-4 hover:underline',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
)

function Badge({
  className,
  variant = 'default',
  render,
  ...props
}: useRender.ComponentProps<'span'> & VariantProps<typeof badgeVariants>) {
  return useRender({
    defaultTagName: 'span',
    props: mergeProps<'span'>(
      {
        className: cn(badgeVariants({ variant }), className),
      },
      props,
    ),
    render,
    state: {
      slot: 'badge',
      variant,
    },
  })
}

function BadgeLabel({ className, ...props }: ComponentProps<'span'>) {
  return (
    <span
      {...props}
      lang="zh-CN"
      data-slot="badge-label"
      className={cn(
        'inline-flex translate-y-px leading-none group-data-[variant=status]/badge:translate-y-0',
        className,
      )}
    />
  )
}

function BadgeDot({
  tone = 'neutral',
  active = false,
}: {
  tone?: 'neutral' | 'success' | 'warning' | 'destructive' | 'accent'
  active?: boolean
}) {
  const colors = {
    neutral: 'bg-muted-foreground/70',
    success: 'bg-success/70',
    warning: 'bg-warning/70',
    destructive: 'bg-destructive/70',
    accent: 'bg-accent/70',
  }
  return (
    <span
      aria-hidden="true"
      data-slot="badge-dot"
      className={cn('relative size-1.5 shrink-0 rounded-full', colors[tone])}
    >
      {active ? (
        <span
          data-slot="badge-ripple"
          className="absolute inset-0 animate-ping rounded-full bg-inherit opacity-60 [animation-duration:1.6s] motion-reduce:hidden"
        />
      ) : null}
    </span>
  )
}

export { Badge, BadgeDot, BadgeLabel, badgeVariants }
