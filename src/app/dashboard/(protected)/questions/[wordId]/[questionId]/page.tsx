import { ArrowLeft, ChevronLeft, ChevronRight, ClipboardPenLine, FileQuestion } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { GeneratedQuestionDetails } from '@/components/generated-question-details'
import { HighlightedTargetText } from '@/components/highlighted-target-text'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Heading } from '@/components/ui/heading'
import { requireAdminPermission } from '@/modules/auth/service'
import { getAdminGeneratedContentForWord } from '@/modules/content/generation/admin-service'
import { getWordDetail } from '@/modules/content/service'

export const metadata: Metadata = { title: '题目详情' }

export default async function QuestionDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ wordId: string; questionId: string }>
  searchParams: Promise<{ revision?: string }>
}) {
  const [{ wordId, questionId }, query] = await Promise.all([params, searchParams])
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
          <EmptyTitle>题目尚未生成</EmptyTitle>
          <EmptyDescription>在内容助手中创建生成任务，完成后即可查看题目。</EmptyDescription>
          <Button variant="outline" render={<Link href="/dashboard/content-plans" />}>
            <ClipboardPenLine aria-hidden="true" data-icon="inline-start" />
            打开内容助手
          </Button>
        </Empty>
      </div>
    )
  }

  const questions = content.package.exercise.questions
  const index = questions.findIndex((question) => question.questionKey === questionId)
  const question = index >= 0 ? questions[index] : undefined
  if (!question) notFound()

  const revisionQuery = `?revision=${content.revisionId}`
  const listHref = `/dashboard/questions/${word.id}${revisionQuery}`
  const detailBase = `/dashboard/questions/${word.id}`
  const previous = index > 0 ? questions[index - 1] : undefined
  const next = index < questions.length - 1 ? questions[index + 1] : undefined

  return (
    <div data-slot="admin-page" className="flex flex-col gap-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <Heading
          title={
            <>
              <span lang="en" className="ctxa-type-word">
                {word.lemma}
              </span>{' '}
              · 第 {question.position} 题
            </>
          }
          description={`${question.format === 'single_choice' ? '单选题' : '判断题'} · ${question.focus === 'reading_comprehension' ? '阅读理解' : '语境词汇'}`}
        />
        <Button variant="ghost" render={<Link href={listHref} />}>
          <ArrowLeft aria-hidden="true" data-icon="inline-start" />
          返回题目列表
        </Button>
      </header>

      <GeneratedQuestionDetails question={question} />

      <section className="rounded-lg border bg-card p-4">
        <h2 className="font-semibold">题目语境</h2>
        <div className="mt-3 max-w-[72ch] space-y-2">
          <HighlightedTargetText
            text={question.context.text}
            targets={[question.context.targetText]}
            className="ctxa-type-word leading-relaxed"
          />
          <p className="text-sm text-muted-foreground">{question.context.translationZh}</p>
        </div>
      </section>

      <div className="flex items-center justify-between gap-3">
        <div>
          {previous ? (
            <Button
              variant="outline"
              render={
                <Link
                  href={`${detailBase}/${encodeURIComponent(previous.questionKey)}${revisionQuery}`}
                />
              }
            >
              <ChevronLeft aria-hidden="true" data-icon="inline-start" />
              上一题
            </Button>
          ) : null}
        </div>
        <div>
          {next ? (
            <Button
              variant="outline"
              render={
                <Link
                  href={`${detailBase}/${encodeURIComponent(next.questionKey)}${revisionQuery}`}
                />
              }
            >
              下一题
              <ChevronRight aria-hidden="true" data-icon="inline-end" />
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  )
}
