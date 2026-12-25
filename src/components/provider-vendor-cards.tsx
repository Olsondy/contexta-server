'use client'

import { type ReactNode, useId } from 'react'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { SlidingHighlight } from '@/components/ui/sliding-highlight'
import { cn } from '@/lib/utils'

export function ProviderVendorCards<T extends string>({
  options,
  value,
  onValueChange,
  disabled,
}: {
  options: ReadonlyArray<{ id: T; name: string; icon: ReactNode }>
  value: T
  onValueChange: (value: T) => void
  disabled?: boolean
}) {
  const id = useId()
  return (
    <fieldset disabled={disabled}>
      <legend className="mb-3 text-sm font-medium">选择供应商</legend>
      <RadioGroup
        aria-label="选择供应商"
        value={value}
        onValueChange={(next) => {
          const option = options.find((option) => option.id === next)
          if (option) onValueChange(option.id)
        }}
        disabled={disabled}
        className="relative isolate grid-cols-2 gap-2 sm:grid-cols-3"
      >
        <SlidingHighlight className="rounded-lg bg-muted" />
        {options.map((option) => (
          <label
            key={option.id}
            htmlFor={`${id}-${option.id}`}
            data-highlight-item={value === option.id ? undefined : ''}
            className={cn(
              'flex cursor-pointer items-center gap-2 rounded-lg border p-3 text-sm has-focus-visible:ring-2 has-focus-visible:ring-ring',
              value === option.id && 'border-primary bg-primary/5',
            )}
          >
            <RadioGroupItem id={`${id}-${option.id}`} value={option.id} className="sr-only" />
            {option.icon}
            <span>{option.name}</span>
          </label>
        ))}
      </RadioGroup>
    </fieldset>
  )
}
