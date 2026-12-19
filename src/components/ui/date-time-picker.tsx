'use client'

import { format, isValid, parseISO } from 'date-fns'
import { CalendarClock } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'

const DEFAULT_TIME = '00:00:00'

function split(value?: string) {
  const [date = '', time = ''] = (value ?? '').split('T')
  const parsed = date ? parseISO(date) : undefined
  return {
    date: parsed && isValid(parsed) ? parsed : undefined,
    time: /^\d{2}:\d{2}(:\d{2})?$/.test(time) ? time.padEnd(8, ':00').slice(0, 8) : DEFAULT_TIME,
  }
}

/**
 * A wall-clock date and time picker sharing the DatePicker calendar. Values stay
 * `YYYY-MM-DDTHH:mm:ss` without UTC conversion; the server interprets them in the system time zone.
 */
export function DateTimePicker({
  defaultValue,
  label,
  id,
  name,
}: {
  defaultValue?: string
  label: string
  id?: string
  name: string
}) {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState(defaultValue ?? '')
  const { date, time } = split(value)

  function update(nextDate: Date | undefined, nextTime: string) {
    setValue(nextDate ? `${format(nextDate, 'yyyy-MM-dd')}T${nextTime}` : '')
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <input type="hidden" name={name} value={value} />
      <PopoverTrigger
        id={id}
        render={<Button variant="outline" />}
        aria-label={`${label}${value ? `：${value.replace('T', ' ')}` : ''}`}
        data-empty={!value || undefined}
        className="h-11 w-full min-w-0 justify-start rounded-input font-normal data-empty:text-muted-foreground md:h-8 pointer-coarse:h-11"
      >
        <CalendarClock aria-hidden="true" data-icon="inline-start" />
        <span className="truncate tabular-nums">{value ? value.replace('T', ' ') : label}</span>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-auto max-w-(--available-width) gap-0 overflow-auto p-0"
      >
        <PopoverTitle className="sr-only">{label}</PopoverTitle>
        <Calendar
          mode="single"
          selected={date}
          defaultMonth={date}
          onSelect={(next) => update(next, time)}
          autoFocus
        />
        <div className="flex items-center gap-2 border-t p-3">
          <Input
            type="time"
            step="1"
            aria-label="时间"
            value={time}
            disabled={!date}
            onChange={(event) => update(date, event.target.value || DEFAULT_TIME)}
            className="flex-1 tabular-nums [&::-webkit-calendar-picker-indicator]:hidden"
          />
          <Button onClick={() => setOpen(false)}>完成</Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
