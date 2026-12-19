import { Skeleton } from '@/components/ui/skeleton'

const rows = ['generation-config-row-1', 'generation-config-row-2', 'generation-config-row-3']

export function GenerationConfigLoading({ label }: { label: string }) {
  return (
    <div className="flex flex-col gap-4" role="status" aria-label={`正在加载${label}`}>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-5 w-full max-w-xl" />
      </div>
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-8 w-full max-w-2xl" />
      {rows.map((key) => (
        <Skeleton key={key} className="h-20 w-full" />
      ))}
    </div>
  )
}
