import { BookOpenText } from 'lucide-react'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'

export default async function AdminSectionPlaceholderPage({
  params,
}: {
  params: Promise<{ section: string[] }>
}) {
  const { section } = await params
  if (['generation-runs', 'generation-records'].includes(section[0] ?? '')) {
    redirect('/dashboard/tasks')
  }
  if (['generation-prompts', 'prompts'].includes(section[0] ?? '')) {
    redirect('/dashboard/settings/generation')
  }
  return (
    <div data-slot="admin-page" className="flex flex-1 flex-col items-center justify-center">
      <Empty className="max-w-lg border">
        <EmptyMedia variant="icon">
          <BookOpenText />
        </EmptyMedia>
        <EmptyTitle>页面不可用</EmptyTitle>
        <EmptyDescription>该入口可能已移动，或当前账号无法使用。</EmptyDescription>
        <EmptyContent>
          <Button render={<Link href="/dashboard" />}>返回内容运营概览</Button>
        </EmptyContent>
      </Empty>
    </div>
  )
}
