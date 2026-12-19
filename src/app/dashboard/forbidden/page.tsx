import Link from 'next/link'
import { Button } from '@/components/ui/button'

export default function AdminForbiddenPage() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 p-4 text-center">
      <p className="font-mono text-xs tracking-wider text-muted-foreground uppercase">403</p>
      <h1 className="text-xl font-semibold tracking-tight">无法访问此页面</h1>
      <p className="max-w-md text-sm text-muted-foreground">
        当前账号没有所需权限。你可以返回运营概览，或联系管理员调整权限。
      </p>
      <Button className="mt-4" render={<Link href="/dashboard" />}>
        返回运营概览
      </Button>
    </main>
  )
}
