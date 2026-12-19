import {
  BookOpen,
  CheckCheck,
  ChevronDown,
  CircleX,
  FileText,
  LoaderCircle,
  Puzzle,
  Sparkles,
  Wrench,
} from 'lucide-react'
import { cn } from '@/lib/utils'

type PublicActivity = {
  callId?: string
  sequence?: number
  tool: string
  status: 'started' | 'completed' | 'failed'
  summary: string
  result?: string
  offsetMs?: number
  durationMs?: number
}

type PublicActivityRow = PublicActivity & {
  id: string
}

const toolLabels: Record<string, string> = {
  get_content_standard: '核对内容要求',
  list_content_capabilities: '确认可处理的内容类型',
  get_scheme_context: '读取已确认的信息',
  validate_scheme_draft: '检查方案是否完整',
  create_scheme_proposal: '整理待确认方案',
  get_wordbook_summary: '查询词本',
  get_content_statistics: '统计内容状态',
  get_task_summary: '查询任务进度',
}

const toolIcons: Record<string, typeof Wrench> = {
  get_content_standard: BookOpen,
  list_content_capabilities: Puzzle,
  get_scheme_context: FileText,
  validate_scheme_draft: CheckCheck,
  create_scheme_proposal: Sparkles,
}

export function publicActivityRows(activities: PublicActivity[]): PublicActivityRow[] {
  const rows: PublicActivityRow[] = []
  const rowIndexById = new Map<string, number>()
  const openLegacyCallByTool = new Map<string, string>()

  for (const [eventIndex, activity] of activities.entries()) {
    const callId = activity.callId ? `call:${activity.callId}` : undefined
    const matchingLegacyId =
      !callId && activity.status !== 'started' ? openLegacyCallByTool.get(activity.tool) : undefined
    const stableId =
      callId ??
      matchingLegacyId ??
      (activity.sequence ? `sequence:${activity.tool}:${activity.sequence}` : undefined)
    const id = stableId ?? `event:${activity.tool}:${eventIndex}`
    const existingIndex = rowIndexById.get(id)

    if (existingIndex === undefined) {
      rowIndexById.set(id, rows.length)
      rows.push({ ...activity, id })
    } else {
      rows[existingIndex] = { ...rows[existingIndex], ...activity, id }
    }

    if (!callId) {
      if (activity.status === 'started') openLegacyCallByTool.set(activity.tool, id)
      else if (openLegacyCallByTool.get(activity.tool) === id) {
        openLegacyCallByTool.delete(activity.tool)
      }
    }
  }

  return rows
}

function formatDuration(value: number | undefined) {
  if (value === undefined) return null
  if (value < 1_000) return `${value}ms`
  return `${(value / 1_000).toFixed(value < 10_000 ? 1 : 0)}s`
}

export function AgentTurnTodo({
  activities,
  complete,
  interrupted = false,
  decisionSummary,
}: {
  activities: PublicActivity[]
  complete: boolean
  interrupted?: boolean
  decisionSummary?: string
}) {
  const rows = publicActivityRows(activities)
  const failedCount = rows.filter((row) => row.status === 'failed').length
  const currentActivity = rows
    .slice()
    .reverse()
    .find((row) => row.status === 'started')
  const elapsedMs = rows.reduce(
    (longest, row) => Math.max(longest, row.offsetMs ?? row.durationMs ?? 0),
    0,
  )
  const elapsed = formatDuration(elapsedMs || undefined)
  const summary = interrupted
    ? `执行中断${elapsed ? ` · ${elapsed}` : ''}`
    : complete
      ? failedCount
        ? `执行完成 · ${failedCount} 项未完成${elapsed ? ` · ${elapsed}` : ''}`
        : `执行完成${elapsed ? ` · ${elapsed}` : ''}`
      : currentActivity
        ? `执行中 · ${toolLabels[currentActivity.tool] ?? currentActivity.summary}`
        : '正在准备处理'

  if (rows.length === 0) {
    return (
      <div
        data-slot="agent-turn-activity"
        data-visual="text-trace"
        className="flex min-h-11 items-center bg-muted/30 px-4 text-sm text-muted-foreground"
        aria-live={complete ? undefined : 'polite'}
      >
        <span className="min-w-0 truncate">{summary}</span>
      </div>
    )
  }

  return (
    <details
      data-slot="agent-turn-activity"
      data-visual="text-trace"
      data-state={complete ? 'collapsed' : 'expanded'}
      className="group bg-muted/30 px-4 py-2 text-foreground"
      aria-label="本轮处理步骤"
      open={!complete}
    >
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2 text-sm text-muted-foreground outline-none [&::-webkit-details-marker]:hidden focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11">
        <span className="min-w-0 flex-1 truncate">{summary}</span>
        <ChevronDown
          className="size-4 shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none"
          aria-hidden="true"
        />
      </summary>

      <div className="border-t border-border/60 pt-4 pb-2">
        <ol className="grid gap-5">
          {rows.map((row) => {
            const duration = formatDuration(row.durationMs)
            const result =
              row.result ??
              (row.status === 'failed'
                ? row.summary
                : row.status === 'started'
                  ? '正在处理…'
                  : '处理已完成。')
            const ToolIcon = toolIcons[row.tool] ?? Wrench
            const Icon =
              row.status === 'failed' ? CircleX : row.status === 'started' ? LoaderCircle : ToolIcon
            const status =
              duration ??
              (row.status === 'started' ? '进行中' : row.status === 'failed' ? '未完成' : null)

            return (
              <li key={row.id} className="grid gap-1.5">
                <div
                  className={cn(
                    'flex items-center gap-2 text-sm leading-5 text-muted-foreground',
                    row.status === 'failed' && 'text-destructive',
                  )}
                >
                  <Icon
                    className={cn(
                      'size-4 shrink-0',
                      row.status === 'started' && 'animate-spin motion-reduce:animate-none',
                      row.status === 'completed' && 'text-muted-foreground/80',
                    )}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1 wrap-break-word font-medium">
                    {toolLabels[row.tool] ?? '处理当前请求'}
                    {status ? (
                      <span className="font-normal tabular-nums text-muted-foreground/75">
                        {' '}
                        · {status}
                      </span>
                    ) : null}
                  </span>
                </div>
                <p className="wrap-break-word pl-6 text-sm leading-6 text-foreground/90">
                  <span className="sr-only">返回：</span>
                  {result}
                </p>
              </li>
            )
          })}
        </ol>

        {decisionSummary ? (
          <p className="mt-4 border-t border-border/40 pl-6 pt-3 text-sm leading-6 text-muted-foreground">
            <span className="font-medium text-foreground">处理结果：</span>
            {decisionSummary}
          </p>
        ) : null}
      </div>
    </details>
  )
}
