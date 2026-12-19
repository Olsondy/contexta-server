import { Skeleton } from '@/components/ui/skeleton'

export default function ModelServiceLoading() {
  return (
    <div
      data-layout="workspace"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden lg:flex-row"
      role="status"
      aria-label="正在加载模型厂商"
    >
      <div className="flex shrink-0 gap-2 overflow-hidden border-b p-3 lg:w-60 lg:flex-col lg:border-r lg:border-b-0">
        {['catalog', 'tts', 'calls', 'changes'].map((section) => (
          <Skeleton key={section} className="h-11 w-24 shrink-0 lg:w-full" />
        ))}
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center justify-between gap-4 border-b px-[16px] py-[12px]">
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-8 w-28" />
        </div>
        <div className="grid content-start gap-8 overflow-hidden p-[16px]">
          {['first', 'second'].map((provider) => (
            <div key={provider} className="grid gap-3">
              <Skeleton className="h-10 w-64" />
              <Skeleton className="h-40 w-full" />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
