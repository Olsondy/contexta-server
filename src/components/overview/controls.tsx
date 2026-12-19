'use client'

import { RefreshCw } from 'lucide-react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useEffect, useRef, useState, useTransition } from 'react'
import { FilterForm, useFilterNavigation } from '@/components/filter-form'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { DatePicker } from '@/components/ui/date-picker'
import { addCalendarDays } from '@/lib/business-calendar'

export function RefreshOverview() {
  const router = useRouter(),
    path = usePathname(),
    params = useSearchParams()
  const [pending, start] = useTransition()
  return (
    <Button
      variant="outline"
      disabled={pending}
      onClick={() =>
        start(() => {
          const next = new URLSearchParams(params)
          next.set('refresh', String(Date.now()))
          router.replace(`${path}?${next}`, { scroll: false })
        })
      }
    >
      <RefreshCw
        aria-hidden="true"
        className={pending ? 'animate-spin' : ''}
        data-icon="inline-start"
      />
      {pending ? '更新中' : '刷新'}
    </Button>
  )
}

type RangeProps = { from: string; to: string; today: string }
function PresetFields({ from, to, today }: RangeProps) {
  const navigate = useFilterNavigation()
  return (
    <ButtonGroup className="w-full md:w-fit" aria-label="快捷日期范围">
      {(
        [
          ['today', '今天', 0],
          ['7d', '近 7 天', 6],
          ['30d', '近 30 天', 29],
        ] as const
      ).map(([key, label, days]) => (
        <Button
          key={key}
          type="button"
          variant="outline"
          className="h-11 flex-1 aria-pressed:bg-accent-muted aria-pressed:text-accent-muted-foreground md:h-8 md:flex-none pointer-coarse:h-11 dark:aria-pressed:bg-accent-muted"
          aria-pressed={from === addCalendarDays(today, -days) && to === today}
          onClick={() =>
            navigate?.({ period: key, from: null, to: null, refresh: null }, ['bookPage'])
          }
        >
          {label}
        </Button>
      ))}
    </ButtonGroup>
  )
}
export function OverviewPresets(props: RangeProps) {
  return (
    <FilterForm className="w-fit" resetParams={['bookPage']} aria-label="快捷日期筛选">
      <PresetFields {...props} />
    </FilterForm>
  )
}

function RangeFields({ from, to, today }: { from: string; to: string; today: string }) {
  const navigate = useFilterNavigation()
  const [start, setStart] = useState(from),
    [end, setEnd] = useState(to),
    [error, setError] = useState('')
  useEffect(() => {
    setStart(from)
    setEnd(to)
    setError('')
  }, [from, to])
  function apply() {
    if (!start || !end) {
      setError('请选择起止日期')
      return
    }
    if (start > end) {
      setError('开始日期不能晚于结束日期')
      return
    }
    if (end > today) {
      setError('结束日期不能晚于今天')
      return
    }
    if (addCalendarDays(start, 89) < end) {
      setError('一次最多查看 90 天')
      return
    }
    setError('')
    navigate?.({ from: start, to: end, period: null, refresh: null }, ['bookPage'])
  }
  return (
    <>
      <div className="grid min-w-0 gap-2 sm:flex sm:items-center">
        <div className="grid min-w-0 grid-cols-2 gap-2 sm:w-72">
          <DatePicker label="开始日期" value={start} max={today} onChange={setStart} />
          <DatePicker label="结束日期" value={end} max={today} onChange={setEnd} />
        </div>
        <Button
          variant="outline"
          type="button"
          className="h-11 md:h-8 pointer-coarse:h-11"
          onClick={apply}
        >
          筛选
        </Button>
      </div>
      {error && (
        <p role="alert" className="w-full text-sm text-destructive">
          {error}
        </p>
      )}
    </>
  )
}
export function OverviewRange({ presets = true, ...props }: RangeProps & { presets?: boolean }) {
  return (
    <FilterForm className="md:items-center" resetParams={['bookPage']} aria-label="统计日期筛选">
      {presets && <PresetFields {...props} />}
      <RangeFields {...props} />
    </FilterForm>
  )
}

/** Server HTML and assistive technology always receive the final value. */
export function OverviewNumber({ value }: { value: number }) {
  const element = useRef<HTMLSpanElement>(null)
  const previous = useRef<number | null>(null)
  useEffect(() => {
    const node = element.current
    if (!node) return
    const from = previous.current ?? 0
    previous.current = value
    if (
      from === value ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      document.hidden
    )
      return
    let frame = 0
    const start = performance.now()
    const finish = () => {
      cancelAnimationFrame(frame)
      node.textContent = value.toLocaleString('zh-CN')
    }
    const draw = (time: number) => {
      const progress = Math.min(1, (time - start) / 350)
      node.textContent = Math.round(
        from + (value - from) * (1 - (1 - progress) ** 3),
      ).toLocaleString('zh-CN')
      if (progress < 1) frame = requestAnimationFrame(draw)
    }
    const visibility = () => {
      if (document.hidden) finish()
    }
    document.addEventListener('visibilitychange', visibility)
    frame = requestAnimationFrame(draw)
    return () => {
      finish()
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [value])
  return (
    <>
      <span className="sr-only">{value.toLocaleString('zh-CN')}</span>
      <span ref={element} aria-hidden="true">
        {value.toLocaleString('zh-CN')}
      </span>
    </>
  )
}
