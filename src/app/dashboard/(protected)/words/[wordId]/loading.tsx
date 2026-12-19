import { Skeleton } from '@/components/ui/skeleton'

export default function WordDetailLoading() {
  return (
    <div className="mx-auto w-full max-w-6xl space-y-8" role="status" aria-label="正在加载词条内容">
      <div className="flex flex-wrap justify-between gap-3 border-b pb-4">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-8 w-24" />
      </div>
      <div className="space-y-4">
        <Skeleton className="h-12 w-56" />
        <Skeleton className="h-5 w-72 max-w-full" />
        <Skeleton className="h-5 w-40" />
      </div>
      <Skeleton className="h-8 w-80 max-w-full" />
      <div className="max-w-3xl space-y-5 border-t pt-6">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-5 w-full" />
        <Skeleton className="h-5 w-4/5" />
        <Skeleton className="h-5 w-full" />
        <Skeleton className="h-5 w-3/4" />
      </div>
    </div>
  )
}
