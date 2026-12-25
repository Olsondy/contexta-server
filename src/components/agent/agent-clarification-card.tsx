'use client'

import {
  Check,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  MessageSquareText,
  Minus,
  Send,
} from 'lucide-react'
import { type Ref, useReducer } from 'react'
import { AgentClarificationFocusedCard } from '@/components/agent/agent-clarification-focused-card'
import { Badge, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SlidingHighlight } from '@/components/ui/sliding-highlight'
import { cn } from '@/lib/utils'
import {
  contentOperationsFactLabel,
  presentContentOperationsFact,
} from '@/modules/content/generation/operator-presentation'
import type { SchemeClarificationQuestionSet } from '@/modules/content/generation/scheme-agent-service'

function suggestionExplanation(value: string): string {
  return /(?:置信度|模型|上下文)/u.test(value) ? '根据你描述的内容整理' : value
}

export type ClarificationCardState = {
  activeIndex: number
  answers: Record<string, string>
  customAnswers: Record<string, string>
}

export type ClarificationCardAction =
  | { type: 'choose'; fieldId: string; value: string }
  | { type: 'customize'; fieldId: string; value: string }
  | { type: 'navigate'; index: number; questionCount: number }

export function clarificationCardReducer(
  state: ClarificationCardState,
  action: ClarificationCardAction,
): ClarificationCardState {
  if (action.type === 'choose') {
    return { ...state, answers: { ...state.answers, [action.fieldId]: action.value } }
  }
  if (action.type === 'customize') {
    return {
      ...state,
      answers: { ...state.answers, [action.fieldId]: action.value },
      customAnswers: { ...state.customAnswers, [action.fieldId]: action.value },
    }
  }
  return {
    ...state,
    activeIndex: Math.max(0, Math.min(Math.max(0, action.questionCount - 1), action.index)),
  }
}

export function clarificationAnswersComplete(
  questionIds: readonly string[],
  answers: Record<string, string>,
) {
  return questionIds.every((questionId) => Boolean(answers[questionId]?.trim()))
}

function LegacyClarificationCard({
  questionSet,
}: {
  questionSet: Extract<
    SchemeClarificationQuestionSet,
    { schemaVersion: 'scheme-clarification.v1' | 'scheme-clarification.v2' }
  >
}) {
  return (
    <Card data-slot="agent-clarification-card" data-surface="card" className="gap-3 px-4">
      <div className="flex items-start gap-3">
        <CircleAlert className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0">
          <h3 className="text-base font-semibold">历史澄清记录</h3>
          <p className="mt-1 text-sm leading-5 text-muted-foreground">
            这项历史记录只供查看，不能继续提交。请在对话中重新描述需求，我们会重新整理需要确认的信息。
          </p>
        </div>
      </div>
      <ul className="grid gap-2 border-t pt-3 text-sm">
        {questionSet.questions.map((question) => (
          <li key={question.id} className="flex gap-3">
            <span className="text-muted-foreground">{question.label}</span>
            <span className="min-w-0 wrap-break-word">{question.defaultValue || '未确认'}</span>
          </li>
        ))}
      </ul>
    </Card>
  )
}

/** Questions variant adapted from AICSS ApprovalCard; auto-approval and timers are intentionally absent. */
export function AgentClarificationCard({
  questionSet,
  disabled,
  pending,
  error,
  onSubmit,
  onAsk,
  presentation = 'inline',
  focusRef,
  agentBusy = false,
  minimized = false,
  onToggleMinimize,
}: {
  questionSet: SchemeClarificationQuestionSet
  disabled?: boolean
  pending: boolean
  error?: string
  onSubmit: (answers: Record<string, string>) => void
  onAsk?: (question: { id: string; label: string; prompt: string }) => void
  presentation?: 'inline' | 'dock'
  focusRef?: Ref<HTMLDivElement>
  agentBusy?: boolean
  minimized?: boolean
  onToggleMinimize?: () => void
}) {
  if (
    questionSet.schemaVersion !== 'scheme-clarification.v3' &&
    questionSet.schemaVersion !== 'scheme-clarification.v5'
  ) {
    return <LegacyClarificationCard questionSet={questionSet} />
  }

  if (questionSet.schemaVersion === 'scheme-clarification.v5') {
    return (
      <AgentClarificationFocusedCard
        questionSet={questionSet}
        disabled={disabled}
        pending={pending}
        error={error}
        onSubmit={onSubmit}
      />
    )
  }

  return (
    <CurrentClarificationCard
      questionSet={questionSet}
      disabled={disabled}
      pending={pending}
      error={error}
      onSubmit={onSubmit}
      onAsk={onAsk}
      presentation={presentation}
      focusRef={focusRef}
      agentBusy={agentBusy}
      minimized={minimized}
      onToggleMinimize={onToggleMinimize}
    />
  )
}

function CurrentClarificationCard({
  questionSet,
  disabled,
  pending,
  error,
  onSubmit,
  onAsk,
  presentation,
  focusRef,
  agentBusy,
  minimized = false,
  onToggleMinimize,
}: {
  questionSet: Extract<
    SchemeClarificationQuestionSet,
    { schemaVersion: 'scheme-clarification.v3' | 'scheme-clarification.v5' }
  >
  disabled?: boolean
  pending: boolean
  error?: string
  onSubmit: (answers: Record<string, string>) => void
  onAsk?: (question: { id: string; label: string; prompt: string }) => void
  presentation: 'inline' | 'dock'
  focusRef?: Ref<HTMLDivElement>
  agentBusy: boolean
  minimized?: boolean
  onToggleMinimize?: () => void
}) {
  const [state, dispatch] = useReducer(clarificationCardReducer, {
    activeIndex: 0,
    answers: {},
    customAnswers: {},
  })
  const { activeIndex, answers, customAnswers } = state
  const currentQuestion = questionSet.questions[activeIndex]
  if (!currentQuestion) return null
  const knownFacts = Object.entries(questionSet.knownFacts ?? {}).flatMap(([factId, value]) => {
    const label = contentOperationsFactLabel(factId)
    const presentedValue = presentContentOperationsFact(factId, value)
    return label && presentedValue ? [{ factId, label, value: presentedValue }] : []
  })
  const unsupportedRequests = questionSet.unsupportedRequests ?? []
  const answeredCount = questionSet.questions.filter((question) =>
    answers[question.id]?.trim(),
  ).length
  const missingCount = questionSet.questions.length - answeredCount
  const complete = clarificationAnswersComplete(
    questionSet.questions.map((question) => question.id),
    answers,
  )
  const currentAnswer = answers[currentQuestion.id] ?? ''
  const currentCustomAnswer = customAnswers[currentQuestion.id] ?? ''
  const customSelected = Boolean(
    currentCustomAnswer.trim() && currentAnswer === currentCustomAnswer,
  )
  const inputId = `${questionSet.questionSetId}-${currentQuestion.id}-custom`

  const chooseAnswer = (value: string) => {
    dispatch({ type: 'choose', fieldId: currentQuestion.id, value })
  }

  if (minimized) {
    return (
      <div
        ref={focusRef}
        data-slot="agent-clarification-card"
        data-surface="popover"
        data-presentation="dock"
        className="pointer-events-auto flex min-h-10 items-center justify-between gap-3 rounded-xl border border-accent/40 bg-card/95 px-4 py-2 text-sm shadow-md backdrop-blur-sm"
        role="dialog"
        tabIndex={-1}
        aria-labelledby={`clarification-${questionSet.questionSetId}`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <CircleHelp className="size-4 shrink-0 text-accent" aria-hidden="true" />
          <span className="truncate text-sm font-medium">
            待补全方案信息 ({activeIndex + 1}/{questionSet.questions.length})：
            {currentQuestion.label}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onToggleMinimize}
            className="h-7 px-2.5 font-medium"
          >
            展开填写
          </Button>
        </div>
      </div>
    )
  }

  return (
    <Card
      ref={focusRef}
      data-slot="agent-clarification-card"
      data-surface={presentation === 'dock' ? 'popover' : 'card'}
      data-presentation={presentation}
      className={cn(
        'min-h-0 gap-0 overflow-hidden px-0 py-0',
        presentation === 'dock' &&
          'pointer-events-auto max-h-[min(50svh,32rem)] shadow-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
      )}
      role={presentation === 'dock' ? 'dialog' : 'region'}
      tabIndex={presentation === 'dock' ? -1 : undefined}
      aria-labelledby={`clarification-${questionSet.questionSetId}`}
    >
      <div
        data-slot="agent-clarification-scroll"
        className={cn(
          'min-h-0 flex-1',
          presentation === 'dock' && 'overflow-y-auto overscroll-contain [scrollbar-gutter:stable]',
        )}
      >
        <div
          className={cn(
            presentation === 'dock' ? 'px-4 pt-3 pb-2 sm:px-5' : 'px-4 pt-4 pb-3 sm:px-5',
          )}
        >
          <div className="flex items-start gap-3">
            <CircleHelp className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3
                  id={`clarification-${questionSet.questionSetId}`}
                  className={cn(
                    'font-semibold',
                    presentation === 'dock' ? 'text-sm sm:text-base' : 'text-base',
                  )}
                >
                  补全方案的必要信息
                </h3>
                <div className="flex items-center gap-2">
                  <span className="text-sm tabular-nums text-muted-foreground">
                    {activeIndex + 1} / {questionSet.questions.length}
                  </span>
                  {presentation === 'dock' && onToggleMinimize ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      onClick={onToggleMinimize}
                      aria-label="最小化澄清弹层"
                      className="size-6 text-muted-foreground hover:text-accent-muted-foreground dark:hover:text-accent-muted-foreground"
                    >
                      <Minus className="size-3.5" />
                    </Button>
                  ) : null}
                </div>
              </div>
              <p className="mt-1 text-sm leading-5 text-muted-foreground">
                已回答 {answeredCount} 项，还需确认 {missingCount}{' '}
                项。建议不会自动采用，只有你确认后才会写入方案。
              </p>
            </div>
          </div>

          {knownFacts.length ? (
            <details className="mt-2 text-sm text-muted-foreground">
              <summary className="cursor-pointer py-1 font-medium outline-none focus-visible:rounded-md focus-visible:ring-3 focus-visible:ring-ring/50">
                已理解 {knownFacts.length} 项信息
              </summary>
              <dl className="mt-2 grid gap-x-6 gap-y-2 sm:grid-cols-2">
                {knownFacts.map((fact) => (
                  <div key={fact.factId} className="grid grid-cols-[minmax(5rem,auto)_1fr] gap-3">
                    <dt>{fact.label}</dt>
                    <dd className="min-w-0 wrap-break-word text-foreground">{fact.value}</dd>
                  </div>
                ))}
              </dl>
            </details>
          ) : null}

          {unsupportedRequests.length ? (
            <div
              className="mt-2 flex items-center gap-2 rounded-lg bg-muted px-3 py-2.5 text-sm leading-5 text-foreground"
              role="note"
            >
              <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true" />
              <span className="min-w-0 flex-1 wrap-break-word">
                当前不能直接采用：{unsupportedRequests.join('；')}
              </span>
            </div>
          ) : null}
        </div>

        <div
          data-slot="agent-clarification-question"
          className={cn(
            'border-t',
            presentation === 'dock' ? 'px-4 py-3 sm:px-5' : 'px-4 py-5 sm:px-5',
          )}
        >
          <div className="max-w-2xl">
            <p className="text-sm font-medium text-foreground">{currentQuestion.label}</p>
            <h4
              className={cn(
                'font-semibold',
                presentation === 'dock'
                  ? 'mt-0.5 text-sm sm:text-base leading-5'
                  : 'mt-1 text-base leading-6',
              )}
            >
              {currentQuestion.prompt}
            </h4>
            <p className="mt-1 text-sm leading-5 text-muted-foreground">
              {currentQuestion.guidance}
            </p>
          </div>

          <fieldset
            className={cn(
              'relative isolate mt-3',
              presentation === 'dock' ? 'flex flex-wrap gap-2' : 'grid gap-2',
            )}
          >
            <legend className="sr-only">{currentQuestion.label}候选答案</legend>
            <SlidingHighlight className="rounded-lg" />
            {currentQuestion.answerOptions.map((option) => {
              const selected = currentAnswer === option.value
              return (
                <Button
                  key={option.id}
                  type="button"
                  variant="navigation"
                  className={cn(
                    'border-border bg-transparent hover:bg-transparent',
                    presentation === 'dock'
                      ? 'h-auto min-h-9 items-center gap-2 rounded-lg px-3 py-1.5 text-left text-sm font-medium whitespace-normal'
                      : 'h-auto min-h-11 w-full items-start justify-start gap-3 whitespace-normal px-3 py-3 text-left',
                    selected && 'border-accent',
                  )}
                  aria-pressed={selected}
                  onClick={() => chooseAnswer(option.value)}
                  disabled={disabled || pending}
                  data-slot="agent-answer-option"
                  data-highlight-item=""
                >
                  <span
                    className={cn(
                      'flex shrink-0 items-center justify-center rounded-full border border-current',
                      presentation === 'dock' ? 'size-4' : 'mt-0.5 size-5',
                    )}
                    aria-hidden="true"
                  >
                    {selected ? (
                      <Check className={presentation === 'dock' ? 'size-3' : 'size-3.5'} />
                    ) : null}
                  </span>
                  <span className={cn('min-w-0', presentation !== 'dock' && 'flex-1')}>
                    <span className="flex flex-wrap items-center gap-2 text-sm sm:text-base font-medium leading-5">
                      {presentContentOperationsFact(currentQuestion.id, option.value) ??
                        option.value}
                      {option.recommended ? (
                        <Badge variant="outline">
                          <BadgeLabel>推荐</BadgeLabel>
                        </Badge>
                      ) : null}
                    </span>
                    {presentation !== 'dock' && option.explanation ? (
                      <span className="mt-1 block text-sm font-normal leading-5 text-muted-foreground group-hover/button:text-accent-muted-foreground/80 group-aria-pressed/button:text-accent-muted-foreground/80">
                        {suggestionExplanation(option.explanation)}
                      </span>
                    ) : null}
                  </span>
                </Button>
              )
            })}

            <div
              className={cn(
                'min-h-9 rounded-lg border transition-colors',
                presentation === 'dock'
                  ? 'mt-1 w-full p-2.5 text-sm'
                  : 'grid min-h-11 gap-2 px-3 py-3',
                customSelected && 'border-accent',
              )}
              data-slot="agent-custom-answer-option"
            >
              <Label
                htmlFor={inputId}
                className={cn(
                  'font-medium',
                  presentation === 'dock' ? 'text-sm text-muted-foreground' : 'text-base',
                )}
              >
                {currentQuestion.customAnswerLabel}
              </Label>
              <Input
                id={inputId}
                type="text"
                className={cn(
                  'text-base md:text-base',
                  presentation === 'dock' && 'mt-1 h-8 px-2 text-sm',
                )}
                value={currentCustomAnswer}
                placeholder={currentQuestion.customAnswerPlaceholder}
                onChange={(event) => {
                  const value = event.currentTarget.value
                  dispatch({ type: 'customize', fieldId: currentQuestion.id, value })
                }}
                onFocus={() => {
                  if (currentCustomAnswer) chooseAnswer(currentCustomAnswer)
                }}
                disabled={disabled || pending}
                aria-describedby={`${questionSet.questionSetId}-${currentQuestion.id}-custom-help`}
              />
              {presentation !== 'dock' ? (
                <p
                  id={`${questionSet.questionSetId}-${currentQuestion.id}-custom-help`}
                  className="text-sm leading-5 text-muted-foreground"
                >
                  如果填写内容不符合要求，我们会提示你修改。
                </p>
              ) : null}
            </div>
          </fieldset>

          {onAsk ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="mt-3"
              onClick={() =>
                onAsk({
                  id: currentQuestion.id,
                  label: currentQuestion.label,
                  prompt: currentQuestion.prompt,
                })
              }
              disabled={disabled || pending || agentBusy}
            >
              <MessageSquareText data-icon="inline-start" />
              {agentBusy ? '正在补充说明…' : '继续询问这一项'}
            </Button>
          ) : null}
        </div>

        {error ? (
          <p className="mx-4 pb-4 text-sm text-destructive sm:mx-5" role="alert">
            {error}
          </p>
        ) : null}
      </div>

      <div
        data-slot="agent-clarification-actions"
        className={cn(
          'flex shrink-0 flex-col gap-3 border-t bg-card px-4 sm:flex-row sm:items-center sm:justify-between sm:px-5',
          presentation === 'dock'
            ? 'pt-3.5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pt-4'
            : 'pt-4 pb-4',
        )}
      >
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              dispatch({
                type: 'navigate',
                index: activeIndex - 1,
                questionCount: questionSet.questions.length,
              })
            }
            disabled={disabled || pending || activeIndex === 0}
          >
            <ChevronLeft data-icon="inline-start" />
            上一项
          </Button>
          {activeIndex < questionSet.questions.length - 1 ? (
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                dispatch({
                  type: 'navigate',
                  index: activeIndex + 1,
                  questionCount: questionSet.questions.length,
                })
              }
              disabled={disabled || pending}
            >
              下一项
              <ChevronRight data-icon="inline-end" />
            </Button>
          ) : null}
        </div>

        {activeIndex === questionSet.questions.length - 1 ? (
          <div className="flex flex-col items-start gap-2 sm:items-end">
            {complete ? (
              <Button
                type="button"
                size="lg"
                onClick={() => onSubmit(answers)}
                disabled={disabled || pending}
              >
                <Send data-icon="inline-start" />
                {pending ? '正在形成提案…' : '生成方案提案'}
              </Button>
            ) : (
              <p className="text-sm text-muted-foreground">还有 {missingCount} 项未回答</p>
            )}
          </div>
        ) : (
          <p className="text-sm leading-5 text-muted-foreground">回到上一项时，已选答案会保留。</p>
        )}
      </div>
    </Card>
  )
}
