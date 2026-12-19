'use client'

import { useEffect, useRef, useState } from 'react'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import {
  WORDBOOK_DESCRIPTION_ERROR,
  WORDBOOK_DESCRIPTION_MAX_LENGTH,
  wordbookDescriptionLength,
} from '@/modules/content/wordbook-description'

/** A legacy over-limit value may be shortened without first becoming valid. */
export function acceptsWordbookDescriptionEdit(current: string, next: string): boolean {
  const nextLength = wordbookDescriptionLength(next)
  return (
    nextLength <= WORDBOOK_DESCRIPTION_MAX_LENGTH || nextLength < wordbookDescriptionLength(current)
  )
}

export function WordbookDescriptionField({
  id,
  value,
  onValueChange,
  disabled,
  error,
}: {
  id: string
  value: string
  onValueChange: (value: string) => void
  disabled?: boolean
  error?: string
}) {
  const input = useRef<HTMLTextAreaElement>(null)
  const composing = useRef(false)
  const [rejected, setRejected] = useState(false)
  const count = wordbookDescriptionLength(value)
  const invalid = count > WORDBOOK_DESCRIPTION_MAX_LENGTH
  const message = invalid || rejected ? WORDBOOK_DESCRIPTION_ERROR : error
  useEffect(() => {
    input.current?.setCustomValidity(invalid ? WORDBOOK_DESCRIPTION_ERROR : '')
  }, [invalid])
  return (
    <Field>
      <FieldLabel htmlFor={id}>描述</FieldLabel>
      <Textarea
        ref={input}
        id={id}
        name="description"
        value={value}
        disabled={disabled}
        aria-invalid={message ? true : undefined}
        aria-describedby={`${id}-count${message ? ` ${id}-error` : ''}`}
        onCompositionStart={() => {
          composing.current = true
        }}
        onCompositionEnd={(event) => {
          composing.current = false
          const next = event.currentTarget.value
          event.currentTarget.setCustomValidity(
            wordbookDescriptionLength(next) > WORDBOOK_DESCRIPTION_MAX_LENGTH
              ? WORDBOOK_DESCRIPTION_ERROR
              : '',
          )
          onValueChange(next)
        }}
        onChange={(event) => {
          const next = event.target.value
          if (composing.current || acceptsWordbookDescriptionEdit(value, next)) {
            setRejected(false)
            onValueChange(next)
          } else {
            setRejected(true)
          }
        }}
      />
      <FieldDescription id={`${id}-count`} className="text-right tabular-nums">
        {count}/{WORDBOOK_DESCRIPTION_MAX_LENGTH} 字
      </FieldDescription>
      <FieldError id={`${id}-error`}>{message}</FieldError>
    </Field>
  )
}
