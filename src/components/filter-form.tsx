'use client'

import { X } from 'lucide-react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { type ComponentProps, createContext, useContext, useRef } from 'react'
import { PendingLink, useScopedNavigationStart } from '@/components/pending-navigation'
import { cn } from '@/lib/utils'

const DEFAULT_RESET_PARAMS = ['page']
type FilterChanges = Record<string, string | null>
type FilterNavigation = (changes: FilterChanges, resetParams?: string[]) => void
const FilterNavigationContext = createContext<FilterNavigation | null>(null)

/** Keep adjacent scopes while clearing the pagination/detail owned by this filter. */
export function filterHref(
  pathname: string,
  params: URLSearchParams,
  changes: FilterChanges,
  resetParams: string[] = DEFAULT_RESET_PARAMS,
) {
  const next = new URLSearchParams(params)
  for (const [name, value] of Object.entries(changes)) {
    if (value) next.set(name, value)
    else next.delete(name)
  }
  for (const name of resetParams) next.delete(name)
  return next.size ? `${pathname}?${next}` : pathname
}

/** Shared by dropdowns and native date inputs in the same filter bar. */
export function useFilterNavigation() {
  return useContext(FilterNavigationContext)
}

/** Dropdowns/dates apply immediately; text applies on Enter, with no submit button. */
export function FilterForm({
  children,
  className,
  resetParams = DEFAULT_RESET_PARAMS,
  ...props
}: Omit<ComponentProps<'form'>, 'method' | 'onSubmit' | 'onChange'> & {
  resetParams?: string[]
}) {
  const router = useRouter()
  const startNavigation = useScopedNavigationStart()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const observed = searchParams.toString()
  const pending = useRef({ observed, params: new URLSearchParams(observed) })
  if (pending.current.observed !== observed) {
    pending.current = { observed, params: new URLSearchParams(observed) }
  }

  function apply(changes: FilterChanges, fieldResetParams: string[] = resetParams) {
    const targetPath = typeof props.action === 'string' ? props.action : pathname
    const href = filterHref(targetPath, pending.current.params, changes, fieldResetParams)
    pending.current.params = new URLSearchParams(href.split('?')[1])
    startNavigation(() => router.push(href, { scroll: false }))
  }

  return (
    <FilterNavigationContext.Provider value={apply}>
      <form
        {...props}
        method="get"
        data-slot="filter-form"
        className={cn(
          'grid w-full min-w-0 grid-cols-1 items-end gap-3 md:flex md:w-auto md:flex-wrap',
          className,
        )}
        onSubmit={(event) => {
          event.preventDefault()
          const changes: FilterChanges = {}
          // Submit only text and scope fields. Select/date values already live in the URL.
          for (const field of Array.from(event.currentTarget.elements)) {
            if (
              field instanceof HTMLInputElement &&
              ['text', 'search', 'hidden'].includes(field.type)
            ) {
              if (field.type === 'hidden' && field.dataset.filterScope === undefined) continue
              if (field.name) changes[field.name] = field.value.trim()
            }
          }
          apply(changes)
        }}
        onChange={(event) => {
          const field = event.target
          if (
            field instanceof HTMLInputElement &&
            ['date', 'datetime-local'].includes(field.type)
          ) {
            if (field.name) apply({ [field.name]: field.value })
          }
        }}
      >
        {children}
        {/* Supports implicit Enter submission even with several text/date fields. */}
        <button type="submit" hidden tabIndex={-1} aria-hidden="true" />
      </form>
    </FilterNavigationContext.Provider>
  )
}

export type ActiveFilter = {
  name: string | string[]
  label: string
  value: string
  defaultValue?: string
}

/** Applied conditions, outside the toolbar so actions stay aligned with the controls. */
export function FilterChips({
  filters,
  searchParams,
  resetHref,
  resetParams = DEFAULT_RESET_PARAMS,
  className,
}: {
  filters: ActiveFilter[]
  searchParams: Record<string, string>
  resetHref: string
  resetParams?: string[]
  className?: string
}) {
  const active = filters.filter((filter) => filter.value && filter.value !== filter.defaultValue)
  if (!active.length) return null
  const pathname = resetHref.split('?')[0] || '.'
  return (
    <ul
      aria-label="已生效的筛选"
      data-slot="filter-chips"
      className={cn('flex min-w-0 flex-wrap items-center gap-2', className)}
    >
      {active.map((filter) => {
        const names = typeof filter.name === 'string' ? [filter.name] : filter.name
        return (
          <li
            key={names.join(':')}
            className="inline-flex min-w-0 max-w-full animate-in items-center rounded-full border fade-in-0 zoom-in-90 duration-(--duration-reveal) ease-(--ease-out) bg-card pl-3 text-sm"
          >
            <span className="min-w-0 wrap-anywhere">{filter.label}</span>
            <PendingLink
              href={filterHref(
                pathname,
                new URLSearchParams(searchParams),
                Object.fromEntries(names.map((name) => [name, null])),
                resetParams,
              )}
              scroll={false}
              aria-label={`移除 ${filter.label}`}
              className="inline-grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-accent-muted hover:text-accent-muted-foreground dark:hover:text-accent-muted-foreground focus-visible:outline-2 focus-visible:outline-ring md:size-7 pointer-coarse:size-11"
            >
              <X aria-hidden="true" className="size-3.5" />
            </PendingLink>
          </li>
        )
      })}
      <li>
        <PendingLink
          href={resetHref}
          scroll={false}
          className="inline-flex min-h-11 items-center rounded-lg px-2 text-sm hover:bg-accent-muted hover:text-accent-muted-foreground dark:hover:text-accent-muted-foreground focus-visible:outline-2 focus-visible:outline-ring md:min-h-8 pointer-coarse:min-h-11"
        >
          清除全部
        </PendingLink>
      </li>
    </ul>
  )
}
