import { Skeleton } from '@/components/ui/skeleton'

const options = ['option-a', 'option-b', 'option-c', 'option-d']

export default function QuestionDetailLoading() {
  return (
    <div className="flex min-w-0 flex-col gap-4" role="status" aria-label="正在加载题目详情">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-2">
          <Skeleton className="h-8 w-56 max-w-full" />
          <Skeleton className="h-5 w-40" />
        </div>
        <Skeleton className="h-7 w-28" />
      </div>
      <div className="rounded-lg border bg-card">
        <div className="grid gap-3 border-b p-4">
          <div className="flex gap-2">
            <Skeleton className="h-5 w-16" />
            <Skeleton className="h-5 w-20" />
          </div>
          <Skeleton className="h-7 w-3/4" />
        </div>
        <div className="grid gap-2 border-b bg-muted/20 p-4">
          <Skeleton className="h-5 w-full" />
          <Skeleton className="h-5 w-4/5" />
          <Skeleton className="h-5 w-2/3" />
        </div>
        <div className="divide-y">
          {options.map((option) => (
            <div key={option} className="flex gap-3 px-4 py-3">
              <Skeleton className="size-5 shrink-0" />
              <div className="grid flex-1 gap-2">
                <Skeleton className="h-5 w-3/4" />
                <Skeleton className="h-5 w-1/2" />
              </div>
            </div>
          ))}
        </div>
        <div className="grid gap-3 border-t p-4">
          <Skeleton className="h-5 w-24" />
          <Skeleton className="h-5 w-full" />
          <Skeleton className="h-5 w-3/4" />
        </div>
      </div>
      <div className="grid gap-3 rounded-lg border bg-card p-4">
        <Skeleton className="h-5 w-20" />
        <Skeleton className="h-5 w-full max-w-160" />
        <Skeleton className="h-5 w-3/4 max-w-120" />
      </div>
      <div className="flex justify-between gap-3">
        <Skeleton className="h-7 w-20" />
        <Skeleton className="h-7 w-20" />
      </div>
    </div>
  )
}
