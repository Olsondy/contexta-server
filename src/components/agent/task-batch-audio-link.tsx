import { Music2 } from 'lucide-react'
import Link from 'next/link'
import {
  type TaskCenterQuery,
  taskCenterHref,
} from '@/modules/content/generation/task-center-presentation'
import type { GenerationTaskBatchDto } from '@/modules/content/generation/task-center-service'

/** Counts automatic audio jobs, including attempts; these are not unique word counts. */
export function TaskBatchAudioLink({
  batch,
  query,
}: {
  batch: GenerationTaskBatchDto
  query: TaskCenterQuery
}) {
  if (!batch.automaticTts.enabled) return null
  const { counts } = batch.automaticTts
  const summary = [
    `${counts.succeeded} 个完成`,
    counts.failed ? `${counts.failed} 个失败` : null,
    counts.pending ? `${counts.pending} 个排队` : null,
    counts.running ? `${counts.running} 个生成中` : null,
    counts.cancelled ? `${counts.cancelled} 个已取消` : null,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <div className="flex min-w-0 items-center gap-2">
      <Music2 aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <Link
        scroll={false}
        href={taskCenterHref(query, {
          tab: 'audio',
          batch: undefined,
          q: '',
          runPage: 1,
          view: 'all',
        })}
        aria-label={`查看音频任务：${summary}`}
        className="min-w-0 rounded-sm py-1 text-sm text-accent-strong underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
      >
        音频 {summary}
      </Link>
    </div>
  )
}
