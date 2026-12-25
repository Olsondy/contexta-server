import { ChevronLeft, ChevronRight, MessageSquareWarning, ThumbsUp } from 'lucide-react'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { QualityEvidence, QualityEvidenceText } from '@/components/content-quality-evidence'
import { HighlightedTargetText, paragraphTargets } from '@/components/highlighted-target-text'
import { RevisionAudioControl } from '@/components/revision-audio-control'
import {
  RevisionSectionEditor,
  type RevisionSectionEditorConfig,
} from '@/components/revision-section-editor'
import { Badge, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { SlidingHighlight } from '@/components/ui/sliding-highlight'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  generatedQuestionAnswerLabel,
  partOfSpeechLabels,
  questionFocusLabels,
  questionFormatLabels,
} from '@/modules/content/generation/admin-presentation'
import type { AdminGeneratedContent } from '@/modules/content/generation/admin-service'
import type { RevisionAudioItem, RevisionTtsState } from '@/modules/content/tts/contracts'

const relationLabels = {
  antonym: '反义词',
  collocation: '搭配',
  derivative: '派生词',
  synonym: '近义词',
} as const

export function audioForContent(
  state: RevisionTtsState | null,
  slot: RevisionAudioItem['slotKey'],
  contentRef?: string,
) {
  return state?.items.find(
    (item) => item.slotKey === slot && (contentRef === undefined || item.contentRef === contentRef),
  )
}

/** Learner likes of this reading text (ADR 0097): read-only; only the thumb when there are none. */
function ReadingLikesBadge({ likes }: { likes: number }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Badge variant="outline" className={likes ? 'tabular-nums' : 'text-muted-foreground'} />
        }
      >
        <ThumbsUp aria-hidden="true" />
        <span className="sr-only">学员点赞 </span>
        {likes ? <BadgeLabel>{likes}</BadgeLabel> : <span className="sr-only">0</span>}
      </TooltipTrigger>
      <TooltipContent side="bottom">学员点赞 {likes} · 改动阅读文字后重新计数</TooltipContent>
    </Tooltip>
  )
}

export function WordRevisionReading({
  content,
  audio,
  showTranslation,
  editors,
  priority,
  readingLikes,
}: {
  content: AdminGeneratedContent
  audio: RevisionTtsState | null
  showTranslation: boolean
  /** Learners' likes of this Revision's reading text (ADR 0097); null hides the count. */
  readingLikes?: number | null
  /** Learning priority of the page's purpose and theme (ADR 0096); not Revision content. */
  priority?: ReactNode
  editors?: {
    senses: Record<string, RevisionSectionEditorConfig | undefined>
    reading?: RevisionSectionEditorConfig
    related?: RevisionSectionEditorConfig
  }
}) {
  const { lexical, exercise } = content.package
  const reading = exercise.anchorReading
  const titleBreak = reading.title.trimEnd().lastIndexOf(' ')
  const titleHead = titleBreak < 0 ? '' : reading.title.slice(0, titleBreak)
  const titleLast = reading.title.trimEnd().slice(titleBreak + 1)
  return (
    <div className="grid gap-10 xl:grid-cols-[minmax(0,1fr)_15rem]">
      <div className="min-w-0">
        <QualityEvidence target="lexical" className="divide-y [&>:first-child>article]:pt-0">
          {lexical.senses.map((sense) => (
            <QualityEvidence
              key={`${content.revisionId}:${sense.senseKey}`}
              target={`sense:${sense.senseKey}`}
            >
              <article className="space-y-3 py-6">
                <RevisionSectionEditor
                  editor={editors?.senses[sense.senseKey]}
                  heading={
                    <>
                      <Badge variant="outline">
                        <BadgeLabel>{partOfSpeechLabels[sense.partOfSpeech]}</BadgeLabel>
                      </Badge>
                      <h2 className="text-lg font-medium">{sense.definitionZh}</h2>
                    </>
                  }
                >
                  <p lang="en" className="ctxa-type-word text-lg leading-relaxed">
                    {sense.definitionEn}
                  </p>
                  <p className="text-sm leading-relaxed text-muted-foreground">{sense.usageNote}</p>
                  <div className="space-y-4 border-l pl-4">
                    {sense.examples.map((example) => (
                      <div key={example.position} className="space-y-1">
                        <p lang="en" className="ctxa-type-word text-base leading-8">
                          {example.sentence}
                        </p>
                        {showTranslation ? (
                          <p className="text-sm leading-7 text-muted-foreground">
                            {example.translationZh}
                          </p>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </RevisionSectionEditor>
              </article>
            </QualityEvidence>
          ))}
        </QualityEvidence>
        <QualityEvidence target="reading">
          <section className="space-y-6 border-t pt-6" aria-labelledby="card-reading-title">
            <RevisionSectionEditor
              key={content.revisionId}
              editor={editors?.reading}
              heading={
                <>
                  <h2 id="card-reading-title" className="text-sm font-medium text-muted-foreground">
                    词卡阅读
                  </h2>
                  {readingLikes == null ? null : <ReadingLikesBadge likes={readingLikes} />}
                </>
              }
              label="编辑阅读"
            >
              {/* The audio follows the title's last word, glued to it so it never wraps alone. */}
              <h3
                lang="en"
                aria-label={reading.title}
                className="ctxa-type-word text-2xl font-bold leading-snug"
              >
                {titleHead ? `${titleHead} ` : null}
                <span className="whitespace-nowrap">
                  {titleLast}
                  <span className="-my-1 ml-3 inline-flex align-middle">
                    <RevisionAudioControl
                      key={content.revisionId}
                      item={audioForContent(audio, 'card.reading', reading.contextId)}
                      label="朗读全文"
                    />
                  </span>
                </span>
              </h3>
              <div className="ctxa-type-word max-w-prose space-y-5 text-lg leading-9 wrap-break-word">
                {reading.paragraphs.map((paragraph, index) => (
                  <HighlightedTargetText
                    key={paragraph}
                    text={paragraph}
                    targets={paragraphTargets(reading.targetOccurrences, index + 1)}
                  />
                ))}
              </div>
              {showTranslation ? (
                <div className="max-w-prose space-y-4 border-t pt-5 text-base leading-8 text-muted-foreground">
                  {content.readingTitleZh ? (
                    <p className="font-medium">{content.readingTitleZh}</p>
                  ) : null}
                  <p className="whitespace-pre-line">{reading.translationZh}</p>
                </div>
              ) : null}
              <p className="text-xs text-muted-foreground">
                {reading.wordCount} words · {reading.originalityStatement}
              </p>
            </RevisionSectionEditor>
          </section>
        </QualityEvidence>
      </div>
      <aside className="grid content-start gap-8 border-t pt-6 sm:grid-cols-2 xl:grid-cols-1 xl:border-t-0 xl:pt-0">
        <QualityEvidence target="related">
          <section className="space-y-4">
            <RevisionSectionEditor
              key={content.revisionId}
              editor={editors?.related}
              heading={<h2 className="text-sm font-medium text-muted-foreground">相关词汇</h2>}
            >
              <ul className="space-y-5">
                {lexical.relatedWords.map((word) => (
                  <li key={`${word.relation}-${word.term}`} className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span lang="en" className="ctxa-type-word text-lg font-bold">
                        {word.term}
                      </span>
                      <Badge variant="outline">
                        <BadgeLabel>{relationLabels[word.relation]}</BadgeLabel>
                      </Badge>
                    </div>
                    <p className="text-sm leading-7 text-muted-foreground">{word.note}</p>
                  </li>
                ))}
              </ul>
            </RevisionSectionEditor>
          </section>
        </QualityEvidence>
        {priority}
      </aside>
    </div>
  )
}

export function WordRevisionQuestions({
  content,
  audio,
  questionKey,
  showTranslation,
  href,
  editors,
  openReportCounts = {},
  renderReports,
}: {
  content: AdminGeneratedContent
  audio: RevisionTtsState | null
  questionKey?: string
  showTranslation: boolean
  href: (question: string) => string
  editors?: Record<string, RevisionSectionEditorConfig | undefined>
  /** Open learner reports per question key (ADR 0094). */
  openReportCounts?: Record<string, number>
  renderReports?: (questionKey: string) => ReactNode
}) {
  const questions = content.package.exercise.questions
  const index = Math.max(
    0,
    questions.findIndex((question) => question.questionKey === questionKey),
  )
  const question = questions[index]
  if (!question) return <p className="text-sm text-muted-foreground">当前版本没有题目。</p>
  const previousQuestion = questions[index - 1]
  const nextQuestion = questions[index + 1]
  const detail = content.questionDetails.find((item) => item.questionKey === question.questionKey)
  return (
    <div className="grid gap-6 lg:grid-cols-[10rem_minmax(0,1fr)] lg:gap-10">
      <QualityEvidence target="question-index">
        <nav
          aria-label="题目索引"
          className="relative isolate flex gap-2 overflow-x-auto lg:flex-col lg:overflow-visible"
        >
          <SlidingHighlight />
          {questions.map((item) => (
            <Link
              key={item.questionKey}
              data-highlight-item=""
              href={href(item.questionKey)}
              scroll={false}
              aria-current={item.questionKey === question.questionKey ? 'page' : undefined}
              className="flex shrink-0 flex-col gap-1 rounded-md p-3 hover:text-accent-muted-foreground active:bg-accent-muted active:text-accent-muted-foreground focus-visible:outline-ring aria-[current=page]:bg-accent-muted aria-[current=page]:text-accent-muted-foreground hover:[&>span:last-child]:text-inherit active:[&>span:last-child]:text-inherit aria-[current=page]:[&>span:last-child]:text-inherit lg:shrink"
            >
              <span className="text-sm font-medium">第 {item.position} 题</span>
              <span className="text-xs text-muted-foreground">
                {questionFocusLabels[item.focus]} · {questionFormatLabels[item.format]}
              </span>
              {openReportCounts[item.questionKey] ? (
                <span className="flex items-center gap-1 text-xs font-semibold">
                  <MessageSquareWarning aria-hidden="true" className="size-3.5" />
                  {openReportCounts[item.questionKey]} 条反馈
                </span>
              ) : null}
            </Link>
          ))}
        </nav>
      </QualityEvidence>
      <article key={`${content.revisionId}:${question.questionKey}`} className="min-w-0 max-w-3xl">
        <RevisionSectionEditor
          editor={editors?.[question.questionKey]}
          label="编辑本题"
          heading={
            <>
              <h2 className="mr-2 text-base font-semibold">第 {question.position} 题</h2>
              <Badge variant="outline">
                <BadgeLabel>{questionFocusLabels[question.focus]}</BadgeLabel>
              </Badge>
              <Badge variant="outline">
                <BadgeLabel>{questionFormatLabels[question.format]}</BadgeLabel>
              </Badge>
            </>
          }
        >
          {renderReports?.(question.questionKey)}
          <QualityEvidence target={`question:${question.questionKey}:context`}>
            <section className="mt-6 space-y-3" aria-label="题目语境">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-sm font-medium text-muted-foreground">题目语境</h3>
                <RevisionAudioControl
                  key={`${content.revisionId}:${question.questionKey}`}
                  item={audioForContent(audio, 'question.context', question.questionKey)}
                  label="朗读语境"
                />
              </div>
              <HighlightedTargetText
                text={question.context.text}
                targets={[question.context.targetText]}
                className="ctxa-type-word max-w-prose text-lg leading-9 wrap-break-word"
              />
              {showTranslation ? (
                <p className="text-base leading-8 text-muted-foreground">
                  {question.context.translationZh}
                </p>
              ) : null}
            </section>
          </QualityEvidence>
          <QualityEvidence target={`question:${question.questionKey}:prompt`}>
            <h3
              lang="en"
              className="ctxa-type-word mt-7 mb-4 text-xl font-semibold leading-relaxed"
            >
              {question.prompt}
            </h3>
            {showTranslation && detail?.promptZh ? (
              <p className="mb-4 text-sm leading-7 text-muted-foreground">{detail.promptZh}</p>
            ) : null}
          </QualityEvidence>
          <QualityEvidence target={`question:${question.questionKey}:options`}>
            {question.format === 'single_choice' ? (
              <ol className="space-y-2">
                {question.options.map((option) => (
                  <li
                    key={option.key}
                    className="flex items-start gap-4 rounded-lg border px-4 py-3"
                  >
                    <span className="mt-1 text-sm text-muted-foreground">
                      {option.key.toUpperCase()}
                    </span>
                    <div className="space-y-1">
                      <p lang="en" className="ctxa-type-word text-base leading-7">
                        {option.text}
                      </p>
                      {showTranslation ? (
                        <p className="text-sm leading-7 text-muted-foreground">
                          {option.translationZh}
                        </p>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <div className="flex gap-3">
                <Badge variant="outline">
                  <BadgeLabel>正确</BadgeLabel>
                </Badge>
                <Badge variant="outline">
                  <BadgeLabel>错误</BadgeLabel>
                </Badge>
              </div>
            )}
          </QualityEvidence>
          <QualityEvidence target={`question:${question.questionKey}:analysis`}>
            <details open className="mt-6 border-t pt-5">
              <summary className="cursor-pointer text-sm font-medium">答案与解析</summary>
              <div className="mt-4 space-y-4 text-base leading-8">
                <p>
                  <strong>答案：</strong>
                  {generatedQuestionAnswerLabel(question)}
                </p>
                <p>
                  <QualityEvidenceText
                    target={`question:${question.questionKey}:analysis`}
                    text={question.explanationZh}
                  />
                </p>
                <blockquote lang="en" className="ctxa-type-word border-l pl-4">
                  {question.evidence.quote}
                </blockquote>
                <p className="text-sm text-muted-foreground">{question.evidence.explanationZh}</p>
                {detail?.format === 'single_choice' ? (
                  <details>
                    <summary className="cursor-pointer text-sm font-medium">
                      选项解析与干扰项对比
                    </summary>
                    <div className="mt-3 space-y-3 text-sm">
                      {detail.optionAnalyses.map((analysis) => (
                        <p key={analysis.optionKey}>
                          <strong>{analysis.optionKey.toUpperCase()}：</strong>
                          {analysis.analysisZh}
                        </p>
                      ))}
                      <QualityEvidence
                        target={`question:${question.questionKey}:comparison`}
                        className="space-y-2 border-t pt-3"
                      >
                        <p>
                          <QualityEvidenceText
                            target={`question:${question.questionKey}:comparison`}
                            text={detail.distractorComparison.overviewZh}
                          />
                        </p>
                        <p>
                          <QualityEvidenceText
                            target={`question:${question.questionKey}:comparison`}
                            text={detail.distractorComparison.correctPointZh}
                          />
                        </p>
                        <p>
                          <QualityEvidenceText
                            target={`question:${question.questionKey}:comparison`}
                            text={detail.distractorComparison.distractorPointZh}
                          />
                        </p>
                        <p>
                          <QualityEvidenceText
                            target={`question:${question.questionKey}:comparison`}
                            text={detail.distractorComparison.conclusionZh}
                          />
                        </p>
                      </QualityEvidence>
                    </div>
                  </details>
                ) : null}
                {question.learningSupport ? (
                  <section className="space-y-2 border-t pt-4">
                    <h4 className="text-sm font-medium">词义学习支持</h4>
                    <p>{question.learningSupport.definitionZh}</p>
                    <p lang="en" className="ctxa-type-word">
                      {question.learningSupport.example.sentence}
                    </p>
                    {showTranslation ? (
                      <p className="text-sm text-muted-foreground">
                        {question.learningSupport.example.translationZh}
                      </p>
                    ) : null}
                    {question.learningSupport.additionalMeanings.map((meaning) => (
                      <p key={meaning.senseKey}>{meaning.definitionZh}</p>
                    ))}
                    <p className="text-sm text-muted-foreground">
                      {question.learningSupport.confusionNoteZh}
                    </p>
                  </section>
                ) : null}
              </div>
            </details>
          </QualityEvidence>
          <footer className="ctxa-sticky-actions sticky bottom-0 z-10 mt-10 flex items-center justify-between gap-3 py-3">
            {previousQuestion ? (
              <Button
                variant="outline"
                render={<Link href={href(previousQuestion.questionKey)} scroll={false} />}
              >
                <ChevronLeft aria-hidden="true" data-icon="inline-start" />
                上一题
              </Button>
            ) : (
              <Button variant="outline" disabled>
                <ChevronLeft aria-hidden="true" data-icon="inline-start" />
                上一题
              </Button>
            )}
            <span className="text-sm text-muted-foreground">
              {index + 1} / {questions.length}
            </span>
            {nextQuestion ? (
              <Button
                variant="outline"
                render={<Link href={href(nextQuestion.questionKey)} scroll={false} />}
              >
                下一题
                <ChevronRight aria-hidden="true" data-icon="inline-end" />
              </Button>
            ) : (
              <Button variant="outline" disabled>
                下一题
                <ChevronRight aria-hidden="true" data-icon="inline-end" />
              </Button>
            )}
          </footer>
        </RevisionSectionEditor>
      </article>
    </div>
  )
}
