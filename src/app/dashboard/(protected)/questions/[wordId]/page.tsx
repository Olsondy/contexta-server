import { ArrowLeft, ArrowRight, ArrowUpRight, ClipboardPenLine, FileQuestion } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { RevisionStatusBadge } from '@/components/status-badges'
import { Badge, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Heading } from '@/components/ui/heading'
import { SlidingHighlight } from '@/components/ui/sliding-highlight'
import { requireAdminPermission } from '@/modules/auth/service'
import {
  questionFocusLabels,
  questionFormatLabels,
} from '@/modules/content/generation/admin-presentation'
import { getAdminGeneratedContentForWord } from '@/modules/content/generation/admin-service'
import { getWordDetail } from '@/modules/content/service'

export const metadata: Metadata = { title: '题目列表' }

export default async function WordQuestionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ wordId: string }>
  searchParams: Promise<{ revision?: string }>
}) {
  const [{ wordId }, query] = await Promise.all([params, searchParams])
  const session = await requireAdminPermission({ content: ['read'] })
  const actor = { adminUserId: session.user.id, role: session.user.role }
  const [word, content] = await Promise.all([
    getWordDetail(wordId, actor),
    getAdminGeneratedContentForWord(wordId, actor, query.revision),
  ])
  if (!word) notFound()

  if (!content) {
    return (
      <div data-slot="admin-page" className="flex flex-col gap-4">
        <Heading
          title={
            <>
              <span lang="en" className="ctxa-type-word">
                {word.lemma}
              </span>{' '}
              · 题目
            </>
          }
        />
        <Empty className="border">
          <EmptyMedia variant="icon">
            <FileQuestion />
          </EmptyMedia>
          <EmptyTitle>尚未生成题目</EmptyTitle>
          <EmptyDescription>在内容助手中创建生成任务，完成后即可查看题目。</EmptyDescription>
          <Button variant="outline" render={<Link href="/dashboard/content-plans" />}>
            <ClipboardPenLine aria-hidden="true" data-icon="inline-start" />
            打开内容助手
          </Button>
        </Empty>
      </div>
    )
  }

  const questionsHref = `/dashboard/questions/${word.id}`
  return (
    <div data-slot="admin-page" className="flex flex-col gap-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <Heading
          title={
            <>
              <span lang="en" className="ctxa-type-word">
                {word.lemma}
              </span>{' '}
              · 生成题目
            </>
          }
          description={`内容版本 ${content.revisionNumber} · ${content.package.exercise.questions.length} 道题`}
        />
        <Button
          variant="ghost"
          render={<Link href={`/dashboard/words/${word.id}?revision=${content.revisionId}`} />}
        >
          <ArrowLeft aria-hidden="true" data-icon="inline-start" />
          返回词条内容
        </Button>
      </header>

      <div className="relative isolate divide-y rounded-lg border bg-card">
        <SlidingHighlight className="rounded-lg" />
        {content.package.exercise.questions.map((question) => (
          <Link
            key={question.questionKey}
            data-highlight-item=""
            href={`${questionsHref}/${encodeURIComponent(question.questionKey)}?revision=${content.revisionId}`}
            className="group flex items-center gap-4 rounded-lg px-4 py-3 transition-colors hover:text-accent-muted-foreground dark:hover:text-accent-muted-foreground focus-visible:bg-accent-muted focus-visible:text-accent-muted-foreground dark:focus-visible:text-accent-muted-foreground focus-visible:outline-none"
          >
            <span className="font-mono text-sm text-muted-foreground group-hover:text-accent-muted-foreground/80 group-focus-visible:text-accent-muted-foreground/80">
              {String(question.position).padStart(2, '0')}
            </span>
            <div className="min-w-0 flex-1">
              <p lang="en" className="ctxa-type-word truncate text-sm font-bold">
                {question.prompt}
              </p>
              <div className="mt-1 flex flex-wrap gap-2">
                <Badge
                  variant="outline"
                  className="group-hover:border-accent-muted-foreground dark:group-hover:border-accent-muted-foreground group-hover:text-accent-muted-foreground group-focus-visible:border-accent-muted-foreground dark:group-focus-visible:border-accent-muted-foreground group-focus-visible:text-accent-muted-foreground"
                >
                  <BadgeLabel>{questionFormatLabels[question.format]}</BadgeLabel>
                </Badge>
                <Badge
                  variant="outline"
                  className="group-hover:border-accent-muted-foreground dark:group-hover:border-accent-muted-foreground group-hover:text-accent-muted-foreground group-focus-visible:border-accent-muted-foreground dark:group-focus-visible:border-accent-muted-foreground group-focus-visible:text-accent-muted-foreground"
                >
                  <BadgeLabel>{questionFocusLabels[question.focus]}</BadgeLabel>
                </Badge>
              </div>
            </div>
            <ArrowUpRight className="size-4 shrink-0 text-muted-foreground group-hover:text-accent-muted-foreground group-focus-visible:text-accent-muted-foreground transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
          </Link>
        ))}
      </div>

      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <RevisionStatusBadge status={content.revisionStatus} />
          <span className="text-sm text-muted-foreground">生成内容草稿</span>
        </div>
        <Button variant="outline" render={<Link href={`/dashboard/words/${word.id}`} />}>
          查看完整内容
          <ArrowRight aria-hidden="true" data-icon="inline-end" />
        </Button>
      </div>
    </div>
  )
}
