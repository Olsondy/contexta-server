'use client'

import type * as React from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@/components/ui/field'

export type CheckboxFieldOption = {
  value: string
  label: string
}

/** 多选字段组：统一 fieldset 语义、标签关联、密度和错误位置。 */
export function CheckboxFieldGroup<Value extends string>({
  legend,
  name,
  options,
  defaultValues = [],
  error,
  description,
  cards = false,
  values,
  onChange,
}: {
  legend: string
  name: string
  options: readonly (CheckboxFieldOption & { value: Value })[]
  defaultValues?: readonly string[]
  error?: React.ReactNode
  description?: React.ReactNode
  cards?: boolean
  values?: readonly Value[]
  onChange?: (value: Value, checked: boolean) => void
}) {
  return (
    <FieldSet>
      <FieldLegend variant="label" className={cards ? 'sr-only' : undefined}>
        {legend}
      </FieldLegend>
      {description ? <FieldDescription>{description}</FieldDescription> : null}
      <FieldGroup
        data-slot="checkbox-group"
        className={cards ? 'grid gap-3 sm:grid-cols-2' : undefined}
      >
        {options.map((option) => {
          const id = `${name}-${option.value}`

          return (
            <Field
              key={option.value}
              orientation="horizontal"
              className={
                cards
                  ? 'min-h-9 rounded-lg border px-3 py-2 has-data-checked:border-accent'
                  : 'min-h-8'
              }
            >
              <Checkbox
                id={id}
                name={name}
                value={option.value}
                {...(values
                  ? {
                      checked: values.includes(option.value),
                      onCheckedChange: (checked: boolean) => onChange?.(option.value, checked),
                    }
                  : { defaultChecked: defaultValues.includes(option.value) })}
              />
              <FieldLabel htmlFor={id} className="font-normal">
                {option.label}
              </FieldLabel>
            </Field>
          )
        })}
      </FieldGroup>
      <FieldError>{error}</FieldError>
    </FieldSet>
  )
}
