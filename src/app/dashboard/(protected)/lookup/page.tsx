import { ChevronRight, Search } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { SlidingHighlight } from '@/components/ui/sliding-highlight'
import { requireAdminSession } from '@/modules/auth/service'
import { lookupAdminObject } from '@/modules/lookup/service'

export const metadata: Metadata = { title: '按 ID 查找' }

export default async function AdminLookupPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const session = await requireAdminSession()
  const { id: rawId } = await searchParams
  const id = typeof rawId === 'string' ? rawId.trim() : ''
  const lookup = id ? await lookupAdminObject(id, { role: session.user.role }) : null
  if (lookup?.status === 'found' && lookup.matches.length === 1 && lookup.matches[0]) {
    redirect(lookup.matches[0].href)
  }

  return (
    <div data-slot="admin-page" className="flex max-w-2xl min-w-0 flex-col gap-4">
      <h1 className="sr-only">按 ID 查找</h1>
      <form method="get" action="/dashboard/lookup" className="flex flex-wrap items-center gap-2">
        <InputGroup className="min-w-64 flex-1">
          <InputGroupAddon align="inline-start">
            <Search aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupInput
            name="id"
            defaultValue={id}
            aria-label="ID"
            placeholder="粘贴对话、任务、词条、词本、发布版本或调用的 ID"
            aria-invalid={lookup?.status === 'invalid' || undefined}
            aria-describedby={lookup && lookup.status !== 'found' ? 'lookup-result' : undefined}
            autoComplete="off"
            spellCheck={false}
            autoFocus
          />
        </InputGroup>
        <Button type="submit" variant="outline" size="sm">
          查找
        </Button>
      </form>
      {lookup?.status === 'invalid' ? (
        <Alert variant="destructive" id="lookup-result">
          <AlertTitle>这不是一个完整的 ID</AlertTitle>
          <AlertDescription>请粘贴 36 位的完整 ID，例如复制自轨迹或审计记录。</AlertDescription>
        </Alert>
      ) : null}
      {lookup?.status === 'not_found' ? (
        <Alert id="lookup-result">
          <AlertTitle>没有找到可以打开的对象</AlertTitle>
          <AlertDescription>请检查 ID 是否完整，或确认它来自当前环境。</AlertDescription>
        </Alert>
      ) : null}
      {lookup?.status === 'found' ? (
        <section className="grid gap-2" aria-label="查找结果">
          <p className="text-sm text-muted-foreground">
            这个 ID 对应多个对象，请选择要打开的一个。
          </p>
          <div className="relative isolate rounded-lg border bg-card">
            <SlidingHighlight className="rounded-lg" />
            <ul className="divide-y">
              {lookup.matches.map((match) => (
                <li key={`${match.kind}:${match.href}`}>
                  <Link
                    data-highlight-item=""
                    href={match.href}
                    className="group/lookup-result flex min-h-11 items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm hover:text-accent-muted-foreground dark:hover:text-accent-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    {match.label}
                    <ChevronRight
                      aria-hidden="true"
                      className="size-4 text-muted-foreground group-hover/lookup-result:text-accent-muted-foreground"
                    />
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}
    </div>
  )
}
