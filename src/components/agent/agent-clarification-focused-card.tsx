'use client'

import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SlidingHighlight } from '@/components/ui/sliding-highlight'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import {
  contentOperationsFactLabel,
  presentContentOperationsFact,
} from '@/modules/content/generation/operator-presentation'
import type { SchemeClarificationQuestionSet } from '@/modules/content/generation/scheme-agent-service'

type CurrentQuestionSet = Extract<
  SchemeClarificationQuestionSet,
  { schemaVersion: 'scheme-clarification.v5' }
>

export function AgentClarificationFocusedCard({
  questionSet,
  disabled,
  pending,
  error,
  onSubmit,
}: {
  questionSet: CurrentQuestionSet
  disabled?: boolean
  pending: boolean
  error?: string
  onSubmit: (answers: Record<string, string>) => void
}) {
  const questions = questionSet.questions
  const [index, setIndex] = useState(0)
  // Unset until the first switch, so the card itself arrives without a second entrance.
  const [direction, setDirection] = useState<'forward' | 'back' | null>(null)
  // Answers of every question in the group are kept while paging and submitted together.
  const [selections, setSelections] = useState<
    Record<string, { kind: 'option'; value: string } | { kind: 'custom' }>
  >({})
  const [customAnswers, setCustomAnswers] = useState<Record<string, string>>({})
  const cardRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    cardRef.current?.focus({ preventScroll: true })
  }, [])
  const goTo = (next: number) => {
    setDirection(next > index ? 'forward' : 'back')
    setIndex(next)
  }
  const enterClassName =
    direction &&
    cn(
      'animate-in fade-in-0 duration-(--duration-reveal) ease-(--ease-out)',
      direction === 'forward'
        ? 'motion-safe:slide-in-from-right-8'
        : 'motion-safe:slide-in-from-left-8',
    )
  const question = questions[index]
  if (!question) return null

  const answerOf = (questionId: string) => {
    const selected = selections[questionId]
    return selected?.kind === 'option'
      ? selected.value
      : selected?.kind === 'custom'
        ? (customAnswers[questionId] ?? '').trim()
        : ''
  }
  const unansweredCount = questions.filter((item) => !answerOf(item.id)).length
  const selection = selections[question.id] ?? null
  const customAnswer = customAnswers[question.id] ?? ''
  const multiple = questions.length > 1
  const chooseOption = (value: string) => {
    setSelections((current) => ({ ...current, [question.id]: { kind: 'option', value } }))
    // Advance to the next question still waiting for an answer, as in a paged question group.
    const next = questions.findIndex(
      (item, itemIndex) => itemIndex !== index && item.id !== question.id && !answerOf(item.id),
    )
    if (next >= 0) goTo(next)
  }
  const knownFacts = Object.entries(questionSet.knownFacts ?? {}).flatMap(([factId, value]) => {
    const label = contentOperationsFactLabel(factId)
    const presented = presentContentOperationsFact(factId, value)
    return label && presented ? [{ factId, label, value: presented }] : []
  })
  const customInputId = `${questionSet.questionSetId}-${question.id}-custom`
  const updateCustomAnswer = (value: string) => {
    setCustomAnswers((current) => ({ ...current, [question.id]: value }))
    setSelections((current) => ({ ...current, [question.id]: { kind: 'custom' } }))
  }
  const selectCustomAnswer = () => {
    if (customAnswer.trim()) {
      setSelections((current) => ({ ...current, [question.id]: { kind: 'custom' } }))
    }
  }

  return (
    <Card
      ref={cardRef}
      data-slot="agent-clarification-card"
      data-surface="card"
      className="gap-0 overflow-hidden px-0 py-0 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      role="region"
      tabIndex={-1}
      aria-labelledby={questionSet.questionSetId}
    >
      <div className="px-4 pt-4 pb-3 sm:px-5">
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
          <h3
            key={question.id}
            id={questionSet.questionSetId}
            className={cn('text-base font-semibold leading-6', enterClassName)}
          >
            {question.prompt}
          </h3>
          <div className="flex shrink-0 items-center gap-1">
            <Badge variant="status" role="status">
              <BadgeDot tone="warning" />
              <BadgeLabel>需要补充信息</BadgeLabel>
            </Badge>
            {multiple ? (
              <nav className="flex shrink-0 items-center gap-1" aria-label="切换问题">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={index === 0}
                  onClick={() => goTo(index - 1)}
                >
                  <ChevronLeft data-icon="inline-start" aria-hidden="true" />
                  上一个
                </Button>
                <span className="text-sm tabular-nums text-muted-foreground" aria-live="polite">
                  {index + 1}/{questions.length}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={index === questions.length - 1}
                  onClick={() => goTo(index + 1)}
                >
                  下一个
                  <ChevronRight data-icon="inline-end" aria-hidden="true" />
                </Button>
              </nav>
            ) : null}
          </div>
        </div>
        <div key={question.id} className={cn(enterClassName)}>
          {multiple ? <p className="mt-1 text-xs text-muted-foreground">{question.label}</p> : null}
          <p className="mt-1 text-sm leading-5 text-muted-foreground">{question.guidance}</p>
        </div>
      </div>

      {knownFacts.length ? (
        <details className="mx-4 mb-3 text-sm text-muted-foreground sm:mx-5">
          <summary className="cursor-pointer py-1 font-medium outline-none focus-visible:rounded-md focus-visible:ring-3 focus-visible:ring-ring/50">
            已确认的要求（{knownFacts.length}）
          </summary>
          <dl className="mt-1 flex flex-wrap gap-x-5 gap-y-1">
            {knownFacts.map((fact) => (
              <div key={fact.factId} className="flex min-w-0 gap-1">
                <dt>{fact.label}</dt>
                <dd className="m-0 min-w-0 wrap-break-word text-foreground">{fact.value}</dd>
              </div>
            ))}
          </dl>
        </details>
      ) : null}

      {questionSet.unsupportedRequests?.length ? (
        <p
          className="mx-4 mb-3 flex items-center gap-2 rounded-lg bg-muted px-3 py-2.5 text-sm leading-5 text-foreground sm:mx-5"
          role="note"
        >
          <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true" />
          <span className="min-w-0 flex-1 wrap-break-word">
            当前不能直接采用：{questionSet.unsupportedRequests.join('；')}
          </span>
        </p>
      ) : null}

      <fieldset
        key={question.id}
        className={cn(
          'relative isolate m-0 min-w-0 divide-y border-0 border-t p-0',
          enterClassName,
        )}
      >
        <legend className="sr-only">{question.label}候选答案</legend>
        <SlidingHighlight className="rounded-none" />
        {question.answerOptions.map((option) => {
          const selected = selection?.kind === 'option' && selection.value === option.value
          return (
            <Button
              key={option.id}
              type="button"
              variant="navigation"
              className="h-auto min-h-11 w-full items-start justify-start gap-3 rounded-none px-4 py-3 text-left whitespace-normal not-aria-pressed:not-active:hover:bg-transparent sm:px-5"
              aria-pressed={selected}
              onClick={() => chooseOption(option.value)}
              disabled={disabled || pending}
              data-slot="agent-answer-option"
              data-highlight-item=""
            >
              <AnswerMark selected={selected} className="mt-0.5" />
              <span className="grid min-w-0 flex-1 gap-0.5">
                {option.items ? (
                  <span className="flex flex-wrap gap-1.5 py-0.5">
                    {option.items.map((item) => (
                      <Badge
                        key={item}
                        variant="outline"
                        className="h-auto max-w-full justify-start rounded-md py-0.5 text-left text-sm font-normal whitespace-normal"
                      >
                        {item}
                        <span className="sr-only">；</span>
                      </Badge>
                    ))}
                  </span>
                ) : (
                  <span className="font-medium">
                    {presentContentOperationsFact(question.factId, option.value) ?? option.value}
                  </span>
                )}
                {option.explanation ? (
                  <span className="font-normal text-muted-foreground group-hover/button:text-accent-muted-foreground/80 group-aria-pressed/button:text-accent-muted-foreground/80">
                    {/(?:置信度|模型|上下文)/u.test(option.explanation)
                      ? '根据你描述的内容整理'
                      : option.explanation}
                  </span>
                ) : null}
              </span>
              {option.recommended ? (
                <span className="shrink-0 text-xs font-normal text-muted-foreground group-hover/button:text-accent-muted-foreground/80 group-aria-pressed/button:text-accent-muted-foreground/80">
                  建议
                </span>
              ) : null}
            </Button>
          )
        })}
        <div
          className={cn(
            'flex min-h-11 gap-3 px-4 transition-colors focus-within:bg-accent-muted/60 sm:px-5',
            question.listAnswer ? 'flex-wrap items-center py-3' : 'items-center',
            selection?.kind === 'custom' && 'bg-accent-muted',
          )}
        >
          <AnswerMark selected={selection?.kind === 'custom'} />
          <Label htmlFor={customInputId} className="shrink-0 text-sm font-medium">
            {question.customAnswerLabel}
          </Label>
          {question.listAnswer ? (
            <Textarea
              id={customInputId}
              rows={3}
              className="max-h-48 min-h-20 basis-full resize-none bg-card text-sm"
              value={customAnswer}
              placeholder={question.customAnswerPlaceholder}
              onChange={(event) => updateCustomAnswer(event.currentTarget.value)}
              onFocus={selectCustomAnswer}
              disabled={disabled || pending}
              data-slot="agent-custom-answer-option"
            />
          ) : (
            <Input
              id={customInputId}
              type="text"
              className="h-11 min-w-0 flex-1 rounded-none border-0 bg-transparent px-0 text-sm shadow-none focus-visible:border-0 focus-visible:ring-0 md:h-11 dark:bg-transparent"
              value={customAnswer}
              placeholder={question.customAnswerPlaceholder}
              onChange={(event) => updateCustomAnswer(event.currentTarget.value)}
              onFocus={selectCustomAnswer}
              disabled={disabled || pending}
              data-slot="agent-custom-answer-option"
            />
          )}
        </div>
      </fieldset>

      {error ? (
        <p className="border-t px-4 py-3 text-sm text-destructive sm:px-5" role="alert">
          {error}
        </p>
      ) : null}

      {/* The conversation avatar sits at the left end of this row, as in the composer. */}
      <div className="flex min-h-15 items-center justify-end gap-3 border-t py-3 pr-4 pl-14 sm:pr-5">
        {multiple && unansweredCount > 0 ? (
          <p className="text-sm text-muted-foreground" role="status">
            还有 {unansweredCount} 项未回答
          </p>
        ) : null}
        <Button
          type="button"
          onClick={() =>
            onSubmit(Object.fromEntries(questions.map((item) => [item.id, answerOf(item.id)])))
          }
          disabled={disabled || pending || unansweredCount > 0}
        >
          {pending ? '正在确认…' : '确认回答'}
        </Button>
      </div>
    </Card>
  )
}

function AnswerMark({ selected, className }: { selected: boolean; className?: string }) {
  return (
    <span
      className={cn(
        'flex size-4 shrink-0 items-center justify-center rounded-full border border-input',
        selected && 'border-accent bg-accent',
        className,
      )}
      aria-hidden="true"
    >
      {selected ? <span className="size-2 rounded-full bg-accent-foreground" /> : null}
    </span>
  )
}
