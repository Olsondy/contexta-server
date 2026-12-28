'use client'

import type * as React from 'react'

import { SlidingHighlight } from '@/components/ui/sliding-highlight'
import { cn } from '@/lib/utils'

/** 仅数据行滑动高亮：表头及跨列的空态、展开详情保留各自表面。 */
const dataRowSelector = '[data-slot=table-row]:has(> td):not(:has(> td[colspan]))'

function Table({ className, ...props }: React.ComponentProps<'table'>) {
  return (
    <div data-slot="table-container" className="relative isolate w-full overflow-x-auto">
      <SlidingHighlight items={dataRowSelector} className="rounded-none" />
      <table
        data-slot="table"
        className={cn('w-full caption-bottom text-sm', className)}
        {...props}
      />
    </div>
  )
}

function TableHeader({ className, ...props }: React.ComponentProps<'thead'>) {
  return <thead data-slot="table-header" className={cn('[&_tr]:border-b', className)} {...props} />
}

function TableBody({ className, ...props }: React.ComponentProps<'tbody'>) {
  return (
    <tbody
      data-slot="table-body"
      className={cn('[&_tr:last-child]:border-0', className)}
      {...props}
    />
  )
}

function TableFooter({ className, ...props }: React.ComponentProps<'tfoot'>) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn('border-t bg-muted/50 font-medium [&>tr]:last:border-b-0', className)}
      {...props}
    />
  )
}

function TableRow({ className, ...props }: React.ComponentProps<'tr'>) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        'border-b transition-colors duration-100 ease-(--ease-out)',
        // hover 底色由 Table 的 SlidingHighlight 绘制，这里只保留展开与选中行的底色。
        '[&:has(>td):not(:has(>td[colspan])):is(:has([aria-expanded=true]),[data-state=selected])]:bg-accent-muted',
        '[&:has(>td):not(:has(>td[colspan])):is(:hover,:has([aria-expanded=true]),[data-state=selected])]:text-accent-muted-foreground',
        '[&:has(>td):not(:has(>td[colspan])):is(:hover,:has([aria-expanded=true]),[data-state=selected])_.text-muted-foreground]:text-accent-muted-foreground/80',
        '[&:has(>td):not(:has(>td[colspan])):is(:hover,:has([aria-expanded=true]),[data-state=selected])_[data-slot=badge][data-variant=outline]]:text-accent-muted-foreground',
        '[&:has(>td):not(:has(>td[colspan])):is(:hover,:has([aria-expanded=true]),[data-state=selected])_[data-slot=badge][data-variant=outline]]:border-accent-muted-foreground',
        // 与高亮行同底色的 Badge 改用表面色，保留标签轮廓。
        '[&:has(>td):not(:has(>td[colspan])):is(:hover,:has([aria-expanded=true]),[data-state=selected])_[data-slot=badge][data-variant=secondary]]:bg-card',
        className,
      )}
      {...props}
    />
  )
}

function TableHead({ className, ...props }: React.ComponentProps<'th'>) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        'h-10 px-2 text-left align-middle font-medium whitespace-nowrap text-foreground [&:has([role=checkbox])]:pr-0',
        className,
      )}
      {...props}
    />
  )
}

function TableCell({ className, ...props }: React.ComponentProps<'td'>) {
  return (
    <td
      data-slot="table-cell"
      className={cn('p-2 align-middle whitespace-nowrap [&:has([role=checkbox])]:pr-0', className)}
      {...props}
    />
  )
}

/** Content of a spanning detail row. It only fades: animating row height would reflow the table. */
function TableDetail({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="table-detail"
      className={cn('animate-in fade-in-0 duration-(--duration-fast) ease-(--ease-out)', className)}
      {...props}
    />
  )
}

function TableCaption({ className, ...props }: React.ComponentProps<'caption'>) {
  return (
    <caption
      data-slot="table-caption"
      className={cn('mt-4 text-sm text-muted-foreground', className)}
      {...props}
    />
  )
}

export {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableDetail,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
}
