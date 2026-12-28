'use client'

import { Tabs as TabsPrimitive } from '@base-ui/react/tabs'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '@/lib/utils'

function Tabs({ className, orientation = 'horizontal', ...props }: TabsPrimitive.Root.Props) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      data-orientation={orientation}
      className={cn('group/tabs flex gap-2 data-horizontal:flex-col', className)}
      {...props}
    />
  )
}

const tabsListVariants = cva(
  'group/tabs-list inline-flex w-fit items-center justify-center rounded-lg p-[3px] text-muted-foreground group-data-horizontal/tabs:h-8 group-data-vertical/tabs:h-fit group-data-vertical/tabs:flex-col data-[variant=line]:rounded-none',
  {
    variants: {
      variant: {
        default: 'bg-muted',
        line: 'gap-1 bg-transparent',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
)

function TabsList({
  className,
  variant = 'default',
  motion = 'none',
  children,
  ...props
}: TabsPrimitive.List.Props &
  VariantProps<typeof tabsListVariants> & { motion?: 'none' | 'slide' }) {
  const sliding = motion === 'slide'
  const textAppearance = sliding && variant === 'line'
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      data-variant={variant}
      data-appearance={textAppearance ? 'text' : 'filled'}
      data-motion={sliding ? 'slide' : 'none'}
      className={cn(
        tabsListVariants({ variant }),
        sliding && 'relative isolate',
        textAppearance &&
          'py-0 group-data-horizontal/tabs:h-11 md:group-data-horizontal/tabs:h-8 pointer-coarse:group-data-horizontal/tabs:h-11',
        className,
      )}
      {...props}
    >
      {sliding && (
        <TabsPrimitive.Indicator
          data-slot="tabs-indicator"
          className={cn(
            'pointer-events-none absolute z-0 transition-[transform,translate,width,height] duration-(--duration-normal) ease-out motion-reduce:transition-none',
            textAppearance
              ? 'bg-accent-strong ease-(--ease-out) group-data-horizontal/tabs:bottom-0 group-data-horizontal/tabs:left-0 group-data-horizontal/tabs:h-px group-data-horizontal/tabs:w-(--active-tab-width) group-data-horizontal/tabs:translate-x-(--active-tab-left) group-data-vertical/tabs:top-0 group-data-vertical/tabs:right-0 group-data-vertical/tabs:h-(--active-tab-height) group-data-vertical/tabs:w-px group-data-vertical/tabs:translate-y-(--active-tab-top)'
              : 'top-0 left-0 h-(--active-tab-height) w-(--active-tab-width) rounded-md border border-transparent bg-accent-muted shadow-sm',
          )}
          style={
            textAppearance
              ? undefined
              : { transform: 'translate(var(--active-tab-left), var(--active-tab-top))' }
          }
        />
      )}
      {children}
    </TabsPrimitive.List>
  )
}

function TabsTrigger({ className, ...props }: TabsPrimitive.Tab.Props) {
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-trigger"
      className={cn(
        "relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-1.5 py-0.5 text-sm font-medium whitespace-nowrap text-foreground/60 transition-[color,background-color,border-color,box-shadow] group-data-vertical/tabs:w-full group-data-vertical/tabs:justify-start group-data-[appearance=filled]/tabs-list:hover:bg-accent-muted group-data-[appearance=filled]/tabs-list:hover:text-accent-muted-foreground group-data-[appearance=filled]/tabs-list:active:bg-accent-muted group-data-[appearance=filled]/tabs-list:active:text-accent-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 has-data-[icon=inline-end]:pr-1 has-data-[icon=inline-start]:pl-1 aria-disabled:pointer-events-none aria-disabled:opacity-50 dark:text-muted-foreground group-data-[motion=none]/tabs-list:data-active:shadow-sm group-data-[variant=line]/tabs-list:data-active:shadow-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        'group-data-[motion=none]/tabs-list:data-active:bg-accent-muted group-data-[appearance=filled]/tabs-list:data-active:text-accent-muted-foreground dark:group-data-[appearance=filled]/tabs-list:data-active:text-accent-muted-foreground dark:group-data-[appearance=filled]/tabs-list:active:text-accent-muted-foreground',
        'group-data-[motion=slide]/tabs-list:z-10 group-data-[motion=slide]/tabs-list:transition-colors group-data-[motion=slide]/tabs-list:duration-(--duration-instant) group-data-[motion=slide]/tabs-list:after:hidden motion-reduce:transition-none',
        'group-data-[appearance=text]/tabs-list:min-h-11 md:group-data-[appearance=text]/tabs-list:min-h-0 pointer-coarse:group-data-[appearance=text]/tabs-list:min-h-11 group-data-[appearance=text]/tabs-list:min-w-11 group-data-[appearance=text]/tabs-list:hover:text-foreground group-data-[appearance=text]/tabs-list:active:text-foreground group-data-[appearance=text]/tabs-list:data-active:text-foreground',
        'group-data-[variant=line]/tabs-list:flex-none',
        'after:absolute after:bg-accent-muted-foreground dark:after:bg-accent-strong after:opacity-0 after:transition-opacity group-data-horizontal/tabs:after:inset-x-0 group-data-horizontal/tabs:after:bottom-[-5px] group-data-horizontal/tabs:after:h-0.5 group-data-vertical/tabs:after:inset-y-0 group-data-vertical/tabs:after:-right-1 group-data-vertical/tabs:after:w-0.5 group-data-[variant=line]/tabs-list:group-data-[motion=none]/tabs-list:data-active:after:opacity-100',
        className,
      )}
      {...props}
    />
  )
}

function TabsContent({
  className,
  motion = 'none',
  ...props
}: TabsPrimitive.Panel.Props & { motion?: 'none' | 'fade' | 'slide' }) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      className={cn(
        'flex-1 text-sm outline-none',
        motion === 'slide' &&
          'transition-[translate,opacity] duration-(--duration-fast) ease-(--ease-out) data-starting-style:opacity-0 data-[activation-direction=none]:data-starting-style:opacity-100 motion-safe:data-[activation-direction=right]:data-starting-style:translate-x-2 motion-safe:data-[activation-direction=left]:data-starting-style:-translate-x-2 motion-safe:data-[activation-direction=down]:data-starting-style:translate-y-2 motion-safe:data-[activation-direction=up]:data-starting-style:-translate-y-2 data-ending-style:hidden motion-reduce:transition-none motion-reduce:data-starting-style:opacity-100',
        motion === 'fade' &&
          'transition-opacity duration-(--duration-fast) ease-(--ease-out) data-starting-style:opacity-0 data-ending-style:hidden motion-reduce:transition-none motion-reduce:data-starting-style:opacity-100',
        className,
      )}
      {...props}
    />
  )
}

export { Tabs, TabsContent, TabsList, TabsTrigger, tabsListVariants }
