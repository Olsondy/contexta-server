'use client'

import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { filterHref, useFilterNavigation } from '@/components/filter-form'
import { FieldError, FieldLabel } from '@/components/ui/field'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { cn } from '@/lib/utils'

const EMPTY_VALUE = '__empty__'

export type FilterSelectOption = {
  value: string
  label: string
}

/**
 * URL 筛选下拉；选择后立即生效，与审计日志筛选保持一致。
 * "全部"选项使用哨兵值；有显式 allValue 时写入该值，否则从 URL 中移除参数。
 */
export function FilterSelect({
  name,
  value,
  options,
  allLabel,
  allValue,
  className,
  ariaLabel,
  resetParams,
  error,
  hideLabel = false,
  disabled = false,
}: {
  name: string
  value: string
  options: FilterSelectOption[]
  allLabel: string
  allValue?: string
  className?: string
  ariaLabel: string
  resetParams?: string[]
  error?: string
  hideLabel?: boolean
  disabled?: boolean
}) {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const applyFilter = useFilterNavigation()

  function handleChange(next: string | null) {
    const value = next && next !== EMPTY_VALUE ? next : (allValue ?? null)
    // Inside a FilterForm, an explicit resetParams overrides the form's own reset list.
    if (applyFilter) applyFilter({ [name]: value }, resetParams)
    else
      router.push(
        filterHref(
          pathname,
          new URLSearchParams(searchParams.toString()),
          { [name]: value },
          resetParams ?? ['page'],
        ),
        { scroll: false },
      )
  }

  const items = [{ value: EMPTY_VALUE, label: allLabel }, ...options]
  if (value && value !== allValue && !options.some((option) => option.value === value)) {
    items.push({ value, label: `未识别的${ariaLabel}` })
  }

  return (
    <div data-slot="filter-select" className={cn('grid min-w-0 gap-2', className)}>
      <FieldLabel htmlFor={`filter-${name}`} className={hideLabel ? 'sr-only' : undefined}>
        {ariaLabel}
      </FieldLabel>
      <Select
        name={name}
        items={items}
        value={!value || value === allValue ? EMPTY_VALUE : value}
        itemToStringValue={(next: string) => (next === EMPTY_VALUE ? (allValue ?? '') : next)}
        onValueChange={handleChange}
        disabled={disabled}
      >
        <SelectTrigger
          id={`filter-${name}`}
          className="w-full"
          aria-label={ariaLabel}
          aria-invalid={Boolean(error) || undefined}
          aria-describedby={error ? `filter-${name}-error` : undefined}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                <span className="min-w-0 whitespace-normal wrap-anywhere">{item.label}</span>
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      {error ? <FieldError id={`filter-${name}-error`}>{error}</FieldError> : null}
    </div>
  )
}
