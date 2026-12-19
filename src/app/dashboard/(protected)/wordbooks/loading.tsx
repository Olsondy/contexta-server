import { Skeleton } from '@/components/ui/skeleton'

const cards = ['wordbook-sk-1', 'wordbook-sk-2', 'wordbook-sk-3', 'wordbook-sk-4']
function WordbookCardSkeleton() {
  return (
    <div className="relative pt-8">
      <div className="flex min-h-52 flex-col rounded-xl bg-card pt-5 pr-5 pl-44 ring-1 ring-surface-edge max-sm:min-h-44 max-sm:pt-4 max-sm:pr-4 max-sm:pl-34">
        <div className="flex flex-col gap-2 pb-4">
          <Skeleton className="h-6 w-40 max-w-full" />
          <Skeleton className="h-4 w-20 max-w-full" />
          <Skeleton className="mt-2 h-4 w-full" />
        </div>
        <div className="mt-auto flex flex-col gap-2 border-t pt-3 pb-4">
          <Skeleton className="h-5 w-36 max-w-full" />
          <Skeleton className="h-1 w-full rounded-full" />
          <Skeleton className="h-4 w-28" />
        </div>
      </div>
      {/* Skeleton carries an unlayered `position: relative`, so the wrapper owns the offset. */}
      <div className="absolute top-0 left-6 flex w-30 flex-col gap-4 max-sm:left-4 max-sm:w-24">
        <Skeleton className="aspect-7/10 w-full rounded-sm" />
        <div className="flex gap-1.5">
          <Skeleton className="h-8 flex-1" />
          <Skeleton className="size-8" />
        </div>
      </div>
    </div>
  )
}

export default function WordbooksLoading() {
  return (
    <div className="flex flex-col gap-4" role="status" aria-label="正在加载词本">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-8 w-32" />
          <Skeleton className="h-8 w-14" />
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Skeleton className="h-8 w-16" />
          <Skeleton className="h-8 w-28" />
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <Skeleton className="h-8 w-48" />
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,27.5rem),1fr))] gap-x-6 gap-y-5">
          {cards.map((key) => (
            <WordbookCardSkeleton key={key} />
          ))}
        </div>
      </div>
    </div>
  )
}
