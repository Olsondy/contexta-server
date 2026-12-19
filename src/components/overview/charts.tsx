'use client'

import { useSyncExternalStore } from 'react'
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, XAxis, YAxis } from 'recharts'
import { ChartContainer, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart'

const subscribe = (notify: () => void) => {
  const media = window.matchMedia('(prefers-reduced-motion: reduce)')
  media.addEventListener('change', notify)
  return () => media.removeEventListener('change', notify)
}
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

export function TrendChart({
  points,
  kind,
}: {
  points: Array<{ date: string; learners?: number; registrations?: number; versions?: number }>
  kind: 'learning' | 'production'
}) {
  const reduced = useSyncExternalStore(subscribe, reducedMotion, () => true)
  const learning = kind === 'learning'
  return (
    <ChartContainer
      className={
        learning
          ? 'h-[255px] w-full aspect-auto max-[600px]:h-[225px]'
          : 'h-[240px] w-full aspect-auto'
      }
      config={{
        learners: { label: '学习人数', color: 'var(--accent-strong)' },
        registrations: { label: '注册人数', color: 'var(--muted-foreground)' },
        versions: { label: '生成版本', color: 'var(--accent-strong)' },
      }}
    >
      <LineChart
        accessibilityLayer
        data={points}
        margin={{ top: 16, right: 16, left: 0, bottom: 0 }}
      >
        <CartesianGrid vertical={false} strokeDasharray="3 5" />
        <XAxis
          dataKey="date"
          axisLine={false}
          tickLine={false}
          tickMargin={10}
          tickFormatter={(date: string) => date.slice(5)}
          minTickGap={24}
        />
        <YAxis axisLine={false} tickLine={false} allowDecimals={false} width={45} />
        <ChartTooltip content={<ChartTooltipContent />} />
        <Legend
          formatter={(value) =>
            value === 'learners'
              ? '每日学习人数'
              : value === 'registrations'
                ? '每日注册人数'
                : '生成版本'
          }
        />
        <Line
          dataKey={learning ? 'learners' : 'versions'}
          type="linear"
          stroke={learning ? 'var(--color-learners)' : 'var(--color-versions)'}
          strokeWidth={2}
          dot={points.length === 1}
          activeDot={{ r: 4 }}
          isAnimationActive={!reduced}
          animationDuration={260}
        />
        {learning && (
          <Line
            dataKey="registrations"
            type="linear"
            stroke="var(--color-registrations)"
            strokeDasharray="5 4"
            strokeWidth={2}
            dot={points.length === 1}
            activeDot={{ r: 4 }}
            isAnimationActive={!reduced}
            animationDuration={260}
          />
        )}
      </LineChart>
    </ChartContainer>
  )
}

export function PurposeChart({
  points,
}: {
  points: Array<{ id: string; name: string; versions: number }>
}) {
  const reduced = useSyncExternalStore(subscribe, reducedMotion, () => true)
  return (
    <ChartContainer
      className="h-[240px] w-full aspect-auto"
      config={{ versions: { label: '生成版本', color: 'var(--accent-strong)' } }}
    >
      <BarChart
        accessibilityLayer
        data={points}
        margin={{ top: 16, right: 16, left: 0, bottom: 0 }}
      >
        <CartesianGrid vertical={false} strokeDasharray="3 5" />
        <XAxis dataKey="name" axisLine={false} tickLine={false} tickMargin={10} minTickGap={8} />
        <YAxis axisLine={false} tickLine={false} allowDecimals={false} width={45} />
        <ChartTooltip content={<ChartTooltipContent />} />
        <Bar
          dataKey="versions"
          fill="var(--color-versions)"
          radius={[3, 3, 0, 0]}
          isAnimationActive={!reduced}
          animationDuration={260}
        />
      </BarChart>
    </ChartContainer>
  )
}
