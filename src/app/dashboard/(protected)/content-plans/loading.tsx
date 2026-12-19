import { Skeleton } from '@/components/ui/skeleton'

const conversations = ['conversation-1', 'conversation-2', 'conversation-3', 'conversation-4']

export default function ContentPlansLoading() {
  return (
    <div
      data-page="content-plans"
      data-layout="workspace"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card"
      role="status"
      aria-label="正在加载内容运营助手"
    >
      <div className="min-h-0 min-w-0 flex-1">
        <div className="grid h-full min-h-0 min-w-0 grid-rows-1 overflow-hidden md:grid-cols-[13.125rem_minmax(0,1fr)] xl:grid-cols-[15rem_minmax(0,1fr)] 2xl:grid-cols-[16.25rem_minmax(0,1fr)]">
          <div className="hidden min-h-0 flex-col overflow-hidden bg-muted/70 md:flex">
            <div className="flex min-h-16 shrink-0 items-center justify-between px-5">
              <Skeleton className="h-5 w-24" />
              <Skeleton className="size-8" />
            </div>
            <div className="grid gap-3 p-3">
              {conversations.map((id) => (
                <div key={id} className="grid gap-2 px-3 py-2.5">
                  <Skeleton className="h-5 w-3/4" />
                  <Skeleton className="h-4 w-1/2" />
                </div>
              ))}
            </div>
          </div>
          <div className="flex min-h-0 min-w-0 flex-col bg-card">
            <div className="shrink-0 px-4 md:px-8 xl:px-10">
              <div className="mx-auto flex min-h-16 w-full max-w-220 items-center justify-between gap-3">
                <Skeleton className="h-5 w-28" />
                <Skeleton className="h-8 w-20" />
              </div>
            </div>
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div className="min-h-0 flex-1 overflow-hidden px-4 pt-5 pb-8 md:px-8 xl:px-10">
                <div className="mx-auto grid max-w-220 gap-9">
                  <Skeleton className="ml-auto h-12 w-2/3 max-w-96" />
                  <div className="grid max-w-160 gap-3">
                    <Skeleton className="h-5 w-3/4" />
                    <Skeleton className="h-5 w-full" />
                    <Skeleton className="h-5 w-2/3" />
                  </div>
                </div>
              </div>
              <div className="shrink-0 px-4 pt-3 pb-4 md:px-8 md:pb-6 xl:px-10">
                <Skeleton className="mx-auto h-28 w-full max-w-220 rounded-xl" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
