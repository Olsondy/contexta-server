import { Skeleton } from '@/components/ui/skeleton'

const rows = ['question-1', 'question-2', 'question-3', 'question-4']

export default function WordQuestionsLoading() {
  return (
    <div className="flex min-w-0 flex-col gap-4" role="status" aria-label="正在加载词条题目">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-2">
          <Skeleton className="h-8 w-56 max-w-full" />
          <Skeleton className="h-5 w-48 max-w-full" />
        </div>
        <Skeleton className="h-7 w-28" />
      </div>
      <div className="divide-y rounded-lg border bg-card">
        {rows.map((row) => (
          <div key={row} className="flex items-center gap-4 px-4 py-3">
            <Skeleton className="h-5 w-5 shrink-0" />
            <div className="grid min-w-0 flex-1 gap-2">
              <Skeleton className="h-5 w-3/4" />
              <div className="flex gap-2">
                <Skeleton className="h-5 w-14" />
                <Skeleton className="h-5 w-20" />
              </div>
            </div>
            <Skeleton className="size-4 shrink-0" />
          </div>
        ))}
      </div>
      <div className="flex justify-between gap-3">
        <Skeleton className="h-5 w-36" />
        <Skeleton className="h-7 w-28" />
      </div>
    </div>
  )
}
