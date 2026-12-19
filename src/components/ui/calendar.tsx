'use client'

import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { ComponentProps } from 'react'
import { DayPicker } from 'react-day-picker'
import { zhCN } from 'react-day-picker/locale'
import { buttonVariants } from '@/components/ui/button'
import { cn } from '@/lib/utils'

// Adapted from next-shadcn-dashboard-starter at 06e83c0b0e937f98184b343b92756ae0cadd7c92.
// MIT Copyright (c) 2023 Kiranism; see THIRD_PARTY_NOTICES.md.
function Calendar({
  className,
  classNames,
  showOutsideDays = true,
  locale = zhCN,
  ...props
}: ComponentProps<typeof DayPicker>) {
  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      locale={locale}
      className={cn('relative w-fit p-3', className)}
      classNames={{
        months: 'flex flex-col sm:flex-row gap-2',
        month: 'flex flex-col gap-4',
        month_caption: 'flex h-11 justify-center items-center w-full md:h-8 pointer-coarse:h-11',
        caption_label: 'text-sm font-medium',
        nav: 'absolute inset-x-3 top-3 flex items-center justify-between',
        button_previous: cn(
          buttonVariants({ variant: 'outline' }),
          'size-11 bg-transparent p-0 after:inset-0 md:size-8 pointer-coarse:size-11 pointer-coarse:after:inset-0',
        ),
        button_next: cn(
          buttonVariants({ variant: 'outline' }),
          'size-11 bg-transparent p-0 after:inset-0 md:size-8 pointer-coarse:size-11 pointer-coarse:after:inset-0',
        ),
        month_grid: 'w-full border-collapse',
        weekdays: 'flex',
        weekday: 'w-11 text-sm font-normal text-muted-foreground md:w-8 pointer-coarse:w-11',
        week: 'flex w-full mt-2',
        day: 'group/day relative p-0 text-center text-sm focus-within:relative focus-within:z-20',
        day_button: cn(
          buttonVariants({ variant: 'ghost' }),
          'size-11 p-0 font-normal after:inset-0 md:size-8 pointer-coarse:size-11 pointer-coarse:after:inset-0 group-data-selected/day:bg-primary group-data-selected/day:text-primary-foreground',
        ),
        range_start:
          'day-range-start aria-selected:bg-primary aria-selected:text-primary-foreground rounded-l-md',
        range_end:
          'day-range-end aria-selected:bg-primary aria-selected:text-primary-foreground rounded-r-md',
        selected:
          'bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground focus:bg-primary focus:text-primary-foreground rounded-md',
        today:
          'not-aria-selected:bg-accent-muted not-aria-selected:text-accent-muted-foreground rounded-md',
        outside: 'text-muted-foreground aria-selected:text-primary-foreground',
        disabled: 'text-muted-foreground opacity-50',
        range_middle: 'aria-selected:bg-accent aria-selected:text-accent-foreground',
        hidden: 'invisible',
        ...classNames,
      }}
      components={{
        Chevron: ({ orientation }) => {
          if (orientation === 'left') {
            return <ChevronLeft aria-hidden="true" className="size-4" />
          }
          return <ChevronRight aria-hidden="true" className="size-4" />
        },
      }}
      {...props}
    />
  )
}

export { Calendar }
