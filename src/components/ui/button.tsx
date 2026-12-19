import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { cva, type VariantProps } from 'class-variance-authority'
import * as React from 'react'

import { cn } from '@/lib/utils'

const buttonVariants = cva(
  "group/button relative inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color,transform] duration-150 ease-(--ease-out) outline-none select-none after:absolute after:content-[''] focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 active:not-aria-[haspopup]:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary/80',
        outline:
          "border-border bg-card font-normal text-foreground/80 hover:bg-accent-muted hover:text-accent-muted-foreground aria-expanded:bg-accent-muted aria-expanded:text-accent-muted-foreground dark:border-input dark:hover:bg-accent-muted dark:aria-expanded:bg-accent-muted hover:[&_.text-muted-foreground]:text-accent-muted-foreground/80 aria-expanded:[&_.text-muted-foreground]:text-accent-muted-foreground/80 [&_svg:not([class*='text-'])]:text-muted-foreground hover:[&_svg:not([class*='text-'])]:text-current aria-expanded:[&_svg:not([class*='text-'])]:text-current",
        secondary:
          'bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground',
        ghost:
          'hover:bg-accent-muted hover:text-accent-muted-foreground aria-expanded:bg-accent-muted aria-expanded:text-accent-muted-foreground hover:[&_.text-muted-foreground]:text-accent-muted-foreground/80 aria-expanded:[&_.text-muted-foreground]:text-accent-muted-foreground/80',
        navigation:
          'hover:bg-accent-muted hover:text-accent-muted-foreground active:bg-accent-muted active:text-accent-muted-foreground aria-pressed:bg-accent-muted aria-pressed:text-accent-muted-foreground aria-[current=page]:bg-accent-muted aria-[current=page]:font-medium aria-[current=page]:text-accent-muted-foreground data-active:bg-accent-muted data-active:text-accent-muted-foreground',
        destructive:
          'border-destructive/50 bg-transparent text-destructive hover:border-destructive hover:bg-destructive/5 aria-expanded:border-destructive focus-visible:border-destructive focus-visible:ring-destructive/20 dark:border-destructive/60 dark:hover:bg-destructive/10 dark:focus-visible:ring-destructive/40',
        link: 'text-accent-strong underline-offset-4 hover:underline active:not-aria-[haspopup]:scale-100',
      },
      size: {
        default:
          'h-8 gap-1.5 px-2.5 after:-inset-[8px] md:after:inset-0 pointer-coarse:after:-inset-[8px] has-[[data-icon=inline-end]]:pr-2 has-[[data-icon=inline-start]]:pl-2',
        xs: "h-6 gap-1 rounded-[min(var(--radius-md),10px)] px-2 text-xs after:-inset-[11.5px] md:after:inset-0 pointer-coarse:after:-inset-[11.5px] [[data-slot=button-group]_&]:rounded-lg has-[[data-icon=inline-end]]:pr-1.5 has-[[data-icon=inline-start]]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1 rounded-[min(var(--radius-md),12px)] px-2.5 text-sm after:-inset-[9.75px] md:after:inset-0 pointer-coarse:after:-inset-[9.75px] [[data-slot=button-group]_&]:rounded-lg has-[[data-icon=inline-end]]:pr-1.5 has-[[data-icon=inline-start]]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5",
        lg: 'h-9 gap-1.5 px-2.5 after:-inset-[6.25px] md:after:inset-0 pointer-coarse:after:-inset-[6.25px] has-[[data-icon=inline-end]]:pr-2 has-[[data-icon=inline-start]]:pl-2',
        icon: 'size-8 after:-inset-[8px] md:after:inset-0 pointer-coarse:after:-inset-[8px]',
        'icon-xs':
          "size-6 rounded-[min(var(--radius-md),10px)] after:-inset-[11.5px] md:after:inset-0 pointer-coarse:after:-inset-[11.5px] [[data-slot=button-group]_&]:rounded-lg [&_svg:not([class*='size-'])]:size-3",
        'icon-sm':
          'size-7 rounded-[min(var(--radius-md),12px)] after:-inset-[9.75px] md:after:inset-0 pointer-coarse:after:-inset-[9.75px] [[data-slot=button-group]_&]:rounded-lg',
        'icon-lg':
          'size-9 after:-inset-[6.25px] md:after:inset-0 pointer-coarse:after:-inset-[6.25px]',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

function Button({
  className,
  variant = 'default',
  size = 'default',
  render,
  nativeButton,
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  const isNonButtonRender =
    nativeButton === undefined &&
    render !== undefined &&
    typeof render !== 'function' &&
    React.isValidElement(render) &&
    render.type !== 'button'

  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      render={render}
      nativeButton={isNonButtonRender ? false : nativeButton}
      {...props}
    />
  )
}

export { Button, buttonVariants }
