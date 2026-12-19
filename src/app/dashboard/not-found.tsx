import Link from 'next/link'
import { Button } from '@/components/ui/button'

export default function AdminNotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 p-4 text-center">
      <p className="font-mono text-xs tracking-wider text-muted-foreground uppercase">404</p>
      <h1 className="text-xl font-semibold tracking-tight">页面不存在</h1>
      <p className="max-w-md text-sm text-muted-foreground">该页面可能已移动，或链接已经失效。</p>
      <Button className="mt-4" render={<Link href="/dashboard" />}>
        返回运营概览
      </Button>
    </main>
  )
}
