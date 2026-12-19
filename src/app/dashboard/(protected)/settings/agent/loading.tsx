import { Skeleton } from '@/components/ui/skeleton'

export default function AgentSettingsLoading() {
  return (
    <div
      data-layout="workspace"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden lg:flex-row"
      role="status"
      aria-label="正在加载助手配置"
    >
      <div className="flex shrink-0 gap-3 border-b p-3 lg:w-60 lg:flex-col lg:border-r lg:border-b-0">
        <Skeleton className="h-11 w-24 lg:w-full" />
        <Skeleton className="h-11 w-24 lg:w-full" />
        <Skeleton className="h-11 w-24 lg:w-full" />
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center justify-between gap-4 border-b px-[16px] py-[12px]">
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-8 w-24" />
        </div>
        <div className="min-h-0 flex-1 overflow-hidden p-[16px]">
          <div className="grid max-w-3xl gap-6">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-48 w-full" />
          </div>
        </div>
        <div className="flex shrink-0 justify-between gap-4 border-t px-[16px] py-[12px]">
          <Skeleton className="h-5 w-36" />
          <Skeleton className="h-8 w-40" />
        </div>
      </div>
    </div>
  )
}
