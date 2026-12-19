import { Skeleton } from '@/components/ui/skeleton'
export default function OverviewLoading() {
  return (
    <div className="space-y-6" role="status" aria-label="正在加载页面">
      <Skeleton className="h-9 w-36" />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {['words', 'books', 'tasks', 'learners', 'models'].map((key) => (
          <Skeleton key={key} className="h-28" />
        ))}
      </div>
      <Skeleton className="h-96 w-full" />
      <span className="sr-only">正在加载页面</span>
    </div>
  )
}
