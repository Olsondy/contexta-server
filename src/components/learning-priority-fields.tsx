'use client'

import { useId } from 'react'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import {
  type LearningPriorityLevel,
  learningPriorityLevelLabels,
  learningPriorityLevels,
  MAX_PRIORITY_REASON_LENGTH,
} from '@/modules/content/learning-priority/domain'

const levelBars: Record<LearningPriorityLevel, number> = { high: 3, medium: 2, low: 1 }

/** Level text with three height steps, so the level never relies on color alone. */
export function PriorityLevelText({
  level,
  className,
}: {
  level: LearningPriorityLevel | null
  className?: string
}) {
  if (!level) return <span className={cn('text-muted-foreground', className)}>未设置</span>
  return (
    <span className={cn('inline-flex items-center gap-2 font-medium', className)}>
      <span aria-hidden="true" className="inline-flex h-3 items-end gap-0.5">
        {[1, 2, 3].map((step) => (
          <span
            key={step}
            className={cn(
              'w-0.75 rounded-xs',
              step === 1 ? 'h-[40%]' : step === 2 ? 'h-[70%]' : 'h-full',
              step <= levelBars[level] ? 'bg-accent' : 'bg-border',
            )}
          />
        ))}
      </span>
      {learningPriorityLevelLabels[level]}
    </span>
  )
}

/** 高 / 中 / 低 / 未设置 plus a reason; submitted as `level` and `reasonZh`. */
export function PriorityFields({
  defaultLevel,
  defaultReason,
  disabled,
  reasonError,
  levelError,
  allowUnset = true,
}: {
  defaultLevel: LearningPriorityLevel | null
  defaultReason: string
  disabled?: boolean
  reasonError?: string
  levelError?: string
  allowUnset?: boolean
}) {
  const id = useId()
  const options: Array<[string, string]> = [
    ...learningPriorityLevels.map((level): [string, string] => [
      level,
      learningPriorityLevelLabels[level],
    ]),
    ...(allowUnset ? [['none', '未设置'] as [string, string]] : []),
  ]
  return (
    <>
      <fieldset className="grid gap-2" disabled={disabled}>
        <legend className="mb-2 text-sm font-medium">优先级</legend>
        <RadioGroup
          name="level"
          defaultValue={defaultLevel ?? (allowUnset ? 'none' : undefined)}
          aria-invalid={Boolean(levelError) || undefined}
          className="grid grid-cols-2 gap-2 sm:grid-cols-4"
        >
          {options.map(([value, label]) => (
            <label
              key={value}
              htmlFor={`${id}-${value}`}
              className="flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-md border px-3 text-sm has-data-checked:border-accent has-data-checked:bg-accent-muted has-data-checked:text-accent-muted-foreground md:min-h-9"
            >
              <RadioGroupItem id={`${id}-${value}`} value={value} />
              {label}
            </label>
          ))}
        </RadioGroup>
        {levelError ? <FieldError>{levelError}</FieldError> : null}
      </fieldset>
      <Field>
        <FieldLabel htmlFor={`${id}-reason`}>判断理由</FieldLabel>
        <Textarea
          id={`${id}-reason`}
          name="reasonZh"
          defaultValue={defaultReason}
          maxLength={MAX_PRIORITY_REASON_LENGTH}
          placeholder="例如：通用高频，学术语境常用"
          disabled={disabled}
          aria-invalid={Boolean(reasonError) || undefined}
          aria-describedby={reasonError ? `${id}-reason-error` : undefined}
        />
        <FieldError id={`${id}-reason-error`}>{reasonError}</FieldError>
      </Field>
    </>
  )
}
