import { Check } from 'lucide-react'
import { HighlightedTargetText } from '@/components/highlighted-target-text'
import { Badge, BadgeLabel } from '@/components/ui/badge'
import {
  generatedQuestionAnswerLabel,
  questionFocusLabels,
  questionFormatLabels,
} from '@/modules/content/generation/admin-presentation'
import type { GeneratedQuestion } from '@/modules/content/generation/contracts'

export function GeneratedQuestionDetails({ question }: { question: GeneratedQuestion }) {
  return (
    <article data-question-format={question.format} className="rounded-lg border bg-card">
      <header className="border-b p-4">
        <div className="mb-2 flex flex-wrap gap-2">
          <Badge variant="outline">
            <BadgeLabel>{questionFormatLabels[question.format]}</BadgeLabel>
          </Badge>
          <Badge variant="outline">
            <BadgeLabel>{questionFocusLabels[question.focus]}</BadgeLabel>
          </Badge>
        </div>
        <h4 className="text-lg font-bold leading-relaxed">
          <span className="font-mono">{question.position}.</span>{' '}
          <span lang="en" className="ctxa-type-word">
            {question.prompt}
          </span>
        </h4>
        <details className="mt-3 text-xs text-muted-foreground">
          <summary className="cursor-pointer">技术信息</summary>
          <p className="mt-2">这些标识只用于定位题目与引用语境，不参与内容质量判断。</p>
          <dl className="mt-2 space-y-1 font-mono">
            <div>题目标识：{question.questionKey}</div>
            <div>语境标识：{question.context.contextKey}</div>
            <div>词义标识：{question.senseKey}</div>
          </dl>
        </details>
      </header>

      <section className="border-b bg-muted/20 p-4">
        <HighlightedTargetText
          text={question.context.text}
          targets={[question.context.targetText]}
          className="ctxa-type-word leading-relaxed"
        />
        <p className="mt-2 text-sm text-muted-foreground">{question.context.translationZh}</p>
      </section>

      {question.format === 'single_choice' ? (
        <div className="divide-y">
          {question.options.map((option) => (
            <div
              key={option.key}
              data-question-option={option.key}
              className="flex items-start gap-3 px-4 py-3"
            >
              <span className="mt-0.5 font-mono text-sm text-muted-foreground">
                {option.key.toUpperCase()}
              </span>
              <div className="min-w-0 flex-1 text-base leading-relaxed">
                <p lang="en" className="ctxa-type-word">
                  {option.text}
                </p>
                <p className="mt-1 text-muted-foreground">{option.translationZh}</p>
              </div>
              {option.key === question.answer ? (
                <Badge variant="outline">
                  <Check data-icon="inline-start" />
                  <BadgeLabel>正确答案</BadgeLabel>
                </Badge>
              ) : null}
            </div>
          ))}
        </div>
      ) : (
        <div data-no-options="true" className="flex flex-wrap items-center gap-3 p-4">
          <Badge variant="outline">
            <BadgeLabel>答案：{generatedQuestionAnswerLabel(question)}</BadgeLabel>
          </Badge>
          <span className="text-sm text-muted-foreground">判断题不包含选项</span>
        </div>
      )}

      <div className="space-y-3 border-t p-4 text-base leading-relaxed">
        <p>
          <span className="font-medium">答案：</span>
          {generatedQuestionAnswerLabel(question)}
        </p>
        <p>
          <span className="font-medium">中文解析：</span>
          {question.explanationZh}
        </p>
        <blockquote className="border-l pl-3 text-muted-foreground">
          证据：
          <span lang="en" className="ctxa-type-word">
            {question.evidence.quote}
          </span>
        </blockquote>
        <p className="text-muted-foreground">{question.evidence.explanationZh}</p>
        {question.learningSupport ? (
          <div className="space-y-2 border-t pt-3">
            <p className="font-medium">词义学习支持</p>
            <p>{question.learningSupport.definitionZh}</p>
            <p lang="en" className="ctxa-type-word">
              {question.learningSupport.example.sentence}
            </p>
            <p className="text-muted-foreground">
              {question.learningSupport.example.translationZh}
            </p>
            {question.learningSupport.additionalMeanings.length > 0 ? (
              <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                {question.learningSupport.additionalMeanings.map((meaning, index) => (
                  <li key={meaning.senseKey}>
                    其他词义 {index + 1}：{meaning.definitionZh}
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="text-muted-foreground">
              易混提示：{question.learningSupport.confusionNoteZh}
            </p>
          </div>
        ) : null}
      </div>
    </article>
  )
}
