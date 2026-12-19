'use client'

import { Button } from '@/components/ui/button'

export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 p-4 text-center">
      <p className="font-mono text-xs tracking-wider text-destructive uppercase">
        Unexpected error
      </p>
      <h1 className="text-xl font-semibold tracking-tight">服务暂时无法完成这个请求</h1>
      <p className="max-w-md text-sm text-muted-foreground">
        请重试。如果问题持续存在，请保留对应请求 ID 和服务端日志。
      </p>
      <Button className="mt-4" onClick={reset}>
        重新尝试
      </Button>
    </main>
  )
}
