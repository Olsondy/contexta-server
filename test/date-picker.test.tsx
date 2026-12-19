import type { ComponentProps, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { Calendar } from '@/components/ui/calendar'
import { DatePicker } from '@/components/ui/date-picker'

const calendar = vi.hoisted(() => vi.fn())

vi.mock('@/components/ui/calendar', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/components/ui/calendar')>()
  return {
    Calendar: (props: ComponentProps<typeof original.Calendar>) => {
      calendar(props)
      return <original.Calendar {...props} />
    },
  }
})

// Expose the portal body to server rendering without starting a browser.
vi.mock('@/components/ui/popover', () => {
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>
  return { Popover: Pass, PopoverTrigger: Pass, PopoverContent: Pass, PopoverTitle: Pass }
})

describe('template date picker', () => {
  it('renders Chinese navigation and keeps the inclusive date bounds selectable', () => {
    const html = renderToStaticMarkup(
      <DatePicker
        label="开始日期"
        value="2026-10-07"
        min="2026-10-05"
        max="2026-10-09"
        onChange={vi.fn()}
      />,
    )
    expect(html).toContain('前往上个月')
    expect(html).toContain('前往下个月')
    expect(html).toContain('已选择')
    const day = (date: string) => html.match(new RegExp(`<td[^>]*data-day="${date}"[^>]*>`))?.[0]
    expect(day('2026-10-04')).toContain('data-disabled="true"')
    expect(day('2026-10-05')).not.toContain('data-disabled')
    expect(day('2026-10-07')).toContain('data-selected="true"')
    expect(day('2026-10-09')).not.toContain('data-disabled')
    expect(day('2026-10-10')).toContain('data-disabled="true"')
  })

  it('serializes the selected civil day without UTC conversion and supports clearing', () => {
    const onChange = vi.fn()
    renderToStaticMarkup(<DatePicker label="结束日期" onChange={onChange} />)
    const props = calendar.mock.lastCall?.[0]
    props.onSelect(new Date(2026, 9, 7, 0, 0))
    expect(onChange).toHaveBeenLastCalledWith('2026-10-07')
    props.onSelect(undefined)
    expect(onChange).toHaveBeenLastCalledWith('')
  })

  it('keeps an invalid URL date readable while allowing a valid replacement', () => {
    const html = renderToStaticMarkup(
      <DatePicker label="开始日期" value="2026-02-31" onChange={vi.fn()} />,
    )
    expect(html).toContain('2026-02-31')
    expect(html).not.toContain('Invalid Date')
    expect(calendar.mock.lastCall?.[0].selected).toBeUndefined()
  })

  it('renders the template calendar independently of the picker', () => {
    const html = renderToStaticMarkup(<Calendar defaultMonth={new Date(2026, 9, 1)} />)
    expect(html).toContain('2026年10月')
    expect(html).toContain('星期一')
  })
})
