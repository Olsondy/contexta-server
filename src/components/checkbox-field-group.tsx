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
export function CheckboxFieldGroup({
  legend,
  name,
  options,
  defaultValues = [],
  error,
  description,
}: {
  legend: string
  name: string
  options: readonly CheckboxFieldOption[]
  defaultValues?: readonly string[]
  error?: React.ReactNode
  description?: React.ReactNode
}) {
  return (
    <FieldSet>
      <FieldLegend variant="label">{legend}</FieldLegend>
      {description ? <FieldDescription>{description}</FieldDescription> : null}
      <FieldGroup data-slot="checkbox-group">
        {options.map((option) => {
          const id = `${name}-${option.value}`

          return (
            <Field key={option.value} orientation="horizontal" className="min-h-8">
              <Checkbox
                id={id}
                name={name}
                value={option.value}
                defaultChecked={defaultValues.includes(option.value)}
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
