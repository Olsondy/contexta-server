'use client'

import { format, isValid, parseISO } from 'date-fns'
import { CalendarDays } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'

function calendarDate(value?: string) {
  if (!value) return undefined
  const date = parseISO(value)
  return isValid(date) ? date : undefined
}

/** A civil date picker: values remain YYYY-MM-DD, without UTC conversion. `name` submits it with a form. */
export function DatePicker({
  value,
  onChange,
  label,
  min,
  max,
  id,
  name,
  clearable = true,
}: {
  value?: string
  onChange: (value: string) => void
  label: string
  min?: string
  max?: string
  id?: string
  name?: string
  clearable?: boolean
}) {
  const [open, setOpen] = useState(false)
  const selected = calendarDate(value)
  const first = calendarDate(min)
  const last = calendarDate(max)

  function select(date?: Date) {
    onChange(date ? format(date, 'yyyy-MM-dd') : '')
    setOpen(false)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {name ? <input type="hidden" name={name} value={value ?? ''} /> : null}
      <PopoverTrigger
        id={id}
        render={<Button variant="outline" />}
        aria-label={`${label}${value ? `：${value}` : ''}`}
        data-empty={!value || undefined}
        className="h-11 w-full min-w-0 justify-start rounded-input font-normal data-empty:text-muted-foreground md:h-8 pointer-coarse:h-11"
      >
        <CalendarDays aria-hidden="true" data-icon="inline-start" />
        <span className="truncate tabular-nums">{value || label}</span>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-auto max-w-(--available-width) gap-0 overflow-auto p-0"
      >
        <PopoverTitle className="sr-only">{label}</PopoverTitle>
        <Calendar
          mode="single"
          selected={selected}
          defaultMonth={selected ?? last ?? first}
          onSelect={select}
          disabled={[...(first ? [{ before: first }] : []), ...(last ? [{ after: last }] : [])]}
          autoFocus
        />
        {clearable ? (
          <div className="flex justify-end border-t p-3">
            <Button variant="ghost" disabled={!value} onClick={() => select()}>
              清除日期
            </Button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
