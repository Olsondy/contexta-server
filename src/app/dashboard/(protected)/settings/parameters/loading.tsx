import { Skeleton } from '@/components/ui/skeleton'

export default function ParameterSettingsLoading() {
  return (
    <div
      data-layout="workspace"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden lg:flex-row"
      role="status"
      aria-label="正在加载业务配置"
    >
      <div className="flex shrink-0 gap-2 overflow-hidden border-b p-3 lg:w-60 lg:flex-col lg:border-r lg:border-b-0">
        {['rewards', 'buddies'].map((section) => (
          <Skeleton key={section} className="h-11 w-24 shrink-0 lg:w-full" />
        ))}
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 gap-4 border-b px-[16px] py-[12px]">
          {['global', 'question', 'levels'].map((tab) => (
            <Skeleton key={tab} className="h-8 w-20" />
          ))}
        </div>
        <div className="grid content-start gap-5 overflow-hidden p-[16px]">
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      </div>
    </div>
  )
}
