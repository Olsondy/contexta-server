'use client'

import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { filterHref, useFilterNavigation } from '@/components/filter-form'
import { DatePicker } from '@/components/ui/date-picker'
import { cn } from '@/lib/utils'

/** Start and end dates (`from` / `to` URL params) that apply as soon as either changes. */
export function DateRangeFilter({
  from,
  to,
  legend,
  resetParams = ['page'],
  className,
}: {
  from?: string
  to?: string
  legend: string
  resetParams?: string[]
  className?: string
}) {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const applyFilter = useFilterNavigation()

  function apply(name: 'from' | 'to', value: string) {
    const changes = { [name]: value || null }
    if (applyFilter) applyFilter(changes, resetParams)
    else
      router.push(
        filterHref(pathname, new URLSearchParams(searchParams.toString()), changes, resetParams),
        { scroll: false },
      )
  }

  return (
    <fieldset className={cn('min-w-0 w-full sm:w-80', className)}>
      <legend className="mb-2 text-sm leading-snug font-medium">{legend}</legend>
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
        <DatePicker
          label="开始日期"
          value={from}
          max={to}
          onChange={(value) => apply('from', value)}
        />
        <span aria-hidden="true" className="text-muted-foreground">
          –
        </span>
        <DatePicker
          label="结束日期"
          value={to}
          min={from}
          onChange={(value) => apply('to', value)}
        />
      </div>
    </fieldset>
  )
}
