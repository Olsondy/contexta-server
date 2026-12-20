import Link from 'next/link'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import type { AgentQueryResult as AgentQueryResultValue } from '@/modules/content/generation/agent-query-result'

type QueryFact =
  | Extract<AgentQueryResultValue, { variant: 'metric_summary' }>['metrics'][number]
  | Extract<AgentQueryResultValue, { variant: 'entity_summary' }>['entity']['facts'][number]

function FactGrid({ facts, metrics = false }: { facts: QueryFact[]; metrics?: boolean }) {
  return (
    <dl className="mt-3 grid grid-cols-1 gap-x-5 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
      {facts.map((fact) => (
        <div key={fact.key} className="min-w-0 border-t pt-2">
          <dt className="text-xs leading-4 text-muted-foreground">{fact.label}</dt>
          <dd
            className={
              metrics
                ? 'mt-1 text-2xl leading-7 font-semibold tracking-[-0.03em] text-foreground tabular-nums'
                : 'mt-1 text-sm font-semibold text-foreground wrap-anywhere'
            }
            title={fact.description}
          >
            {fact.value.toLocaleString('zh-CN')}
          </dd>
        </div>
      ))}
    </dl>
  )
}

const taskStatusTones = {
  neutral: 'neutral',
  success: 'success',
  warning: 'warning',
  danger: 'destructive',
} as const

export function AgentQueryResult({ result }: { result: AgentQueryResultValue }) {
  const metrics = result.variant === 'entity_summary' ? result.entity.facts : result.metrics
  return (
    <section
      className="w-full min-w-0 overflow-hidden rounded-xl border bg-card text-card-foreground"
      aria-label={`${result.title}查询结果`}
    >
      <header className="flex items-start justify-between gap-4 px-5 pt-5">
        <div className="min-w-0">
          <h3 className="text-base font-semibold text-foreground wrap-break-word">
            {result.title}
          </h3>
          <p className="mt-1 text-sm leading-6 text-muted-foreground wrap-break-word">
            {result.summary}
          </p>
        </div>
      </header>
      <div className="px-5 pt-4 pb-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {result.variant === 'status_summary' || result.variant === 'entity_summary' ? (
            <h4 className="text-sm font-semibold text-foreground">
              {result.variant === 'status_summary' ? '任务进度' : '词本摘要'}
            </h4>
          ) : null}
          {result.variant === 'metric_summary' || result.variant === 'entity_list' ? (
            <span className="text-xs text-muted-foreground">{result.scope}</span>
          ) : null}
          {result.variant === 'status_summary' ? (
            <Badge variant="status">
              <BadgeDot
                tone={
                  result.status.value === 'running' ? 'accent' : taskStatusTones[result.status.tone]
                }
                active={result.status.value === 'pending' || result.status.value === 'running'}
              />
              <BadgeLabel>{result.status.label}</BadgeLabel>
            </Badge>
          ) : null}
          {result.variant === 'entity_summary' ? (
            <Badge variant="status">
              <BadgeDot tone={result.entity.archived ? 'neutral' : 'success'} />
              <BadgeLabel>{result.entity.archived ? '已归档' : '可用'}</BadgeLabel>
            </Badge>
          ) : null}
        </div>
        {metrics.length ? (
          <FactGrid facts={metrics} metrics={result.variant !== 'entity_summary'} />
        ) : null}
        {result.variant === 'entity_list' && result.items.length > 0 ? (
          <ul className="mt-4 grid border-t">
            {result.items.map((item) => (
              <li key={item.id} className="border-b last:border-b-0">
                <Link
                  href={
                    result.entityType === 'wordbook'
                      ? `/dashboard/wordbooks/${item.id}`
                      : `/dashboard/tasks?batch=${item.id}`
                  }
                  className="flex min-h-11 items-center gap-3 py-2 outline-none hover:text-accent-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-foreground">
                      {item.name}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {item.detail}
                    </span>
                  </span>
                  {item.status ? (
                    <span className="shrink-0 text-xs text-muted-foreground">{item.status}</span>
                  ) : null}
                </Link>
              </li>
            ))}
          </ul>
        ) : null}
        {result.variant === 'entity_summary' && result.entity.description ? (
          <p className="mt-3 text-sm leading-6 text-muted-foreground">
            {result.entity.description}
          </p>
        ) : null}
        {result.variant === 'status_summary' && result.details.length > 0 ? (
          <dl className="mt-3 grid gap-1.5 border-t pt-3 text-xs text-muted-foreground">
            {result.details.map((detail) => (
              <div key={detail.key} className="grid grid-cols-[5rem_minmax(0,1fr)] gap-2">
                <dt>{detail.label}</dt>
                <dd className="font-mono text-foreground wrap-anywhere">{detail.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>
    </section>
  )
}
