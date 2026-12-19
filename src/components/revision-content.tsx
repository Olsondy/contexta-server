import { ArrowRight } from 'lucide-react'
import Link from 'next/link'
import { GeneratedQuestionDetails } from '@/components/generated-question-details'
import { HighlightedTargetText, paragraphTargets } from '@/components/highlighted-target-text'
import { RevisionAudioControl } from '@/components/revision-audio-control'
import { Badge, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { formatDateTime } from '@/lib/format'
import {
  partOfSpeechLabels,
  summarizeGeneratedQuestionBlueprint,
} from '@/modules/content/generation/admin-presentation'
import type { AdminGeneratedContent } from '@/modules/content/generation/admin-service'
import type { RevisionAudioItem, RevisionTtsState } from '@/modules/content/tts/contracts'

const relationLabels = {
  antonym: '反义词',
  collocation: '搭配',
  derivative: '派生词',
  synonym: '近义词',
} as const

export function RevisionContent({
  content,
  audio,
  questionsHref,
}: {
  content: AdminGeneratedContent
  audio: RevisionTtsState | null
  questionsHref: string
}) {
  const output = content.package
  const pronunciationAudio = (slot: RevisionAudioItem['slotKey']) =>
    audio?.items.find((item) => item.slotKey === slot)
  const blueprint = summarizeGeneratedQuestionBlueprint(output)

  return (
    <div className="space-y-6">
      {content.contentCompatibility === 'historical' ? (
        <Badge variant="outline">
          <BadgeLabel>历史内容 · 新字段未记录</BadgeLabel>
        </Badge>
      ) : null}

      <section aria-labelledby="senses-title">
        <h3 id="senses-title" className="text-base font-semibold">
          词义与例句
        </h3>
        <div className="mt-4 space-y-6">
          <div className="min-w-0">
            {output.lexical.senses.map((sense) => (
              <article
                key={sense.senseKey}
                className="space-y-3 border-t py-4 first:border-t-0 first:pt-0"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline">
                    <BadgeLabel>{partOfSpeechLabels[sense.partOfSpeech]}</BadgeLabel>
                  </Badge>
                </div>
                <div>
                  <p className="text-base font-medium">{sense.definitionZh}</p>
                  <p lang="en" className="ctxa-type-word mt-1 text-base text-muted-foreground">
                    {sense.definitionEn}
                  </p>
                </div>
                <p className="border-l pl-3 text-sm text-muted-foreground">{sense.usageNote}</p>
                <div className="space-y-3 border-t pt-3">
                  <h4 className="flex items-center gap-2 text-sm font-medium">双语例句</h4>
                  {sense.examples.map((example) => (
                    <div key={example.position} className="space-y-1 text-base">
                      <p lang="en" className="ctxa-type-word leading-relaxed">
                        {example.sentence}
                      </p>
                      <p className="text-muted-foreground">{example.translationZh}</p>
                    </div>
                  ))}
                </div>
              </article>
            ))}
          </div>

          <aside className="border-t pt-5">
            <h4 className="flex items-center gap-2 text-sm font-medium">发音文本</h4>
            <dl className="mt-3 space-y-2 text-sm">
              <PronunciationRow
                label="美"
                value={output.lexical.pronunciationText.us}
                audio={pronunciationAudio('word.pronunciation.us')}
              />
              <PronunciationRow
                label="英"
                value={output.lexical.pronunciationText.uk}
                audio={pronunciationAudio('word.pronunciation.uk')}
              />
            </dl>
            <Separator className="my-5" />
            <h4 className="text-sm font-medium">相关词汇</h4>
            <ul className="mt-2 space-y-3">
              {output.lexical.relatedWords.map((word) => (
                <li key={`${word.relation}-${word.term}`} className="text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span lang="en" className="ctxa-type-word font-bold">
                      {word.term}
                    </span>
                    <Badge variant="outline">
                      <BadgeLabel>{relationLabels[word.relation]}</BadgeLabel>
                    </Badge>
                  </div>
                  <p className="mt-0.5 text-muted-foreground">{word.note}</p>
                </li>
              ))}
            </ul>
          </aside>
        </div>
      </section>

      <Separator />

      <section aria-labelledby="reading-title" className="space-y-3">
        <h3 id="reading-title" className="text-base font-semibold">
          词卡阅读
        </h3>
        <article className="mt-4 border-t pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 lang="en" className="ctxa-type-word text-xl font-bold">
              {output.exercise.anchorReading.title}
            </h4>
            <Badge variant="outline">{output.exercise.anchorReading.wordCount} words</Badge>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {output.exercise.anchorReading.originalityStatement}
          </p>
          <div className="mt-4 max-w-[72ch] space-y-3 text-base leading-relaxed">
            {output.exercise.anchorReading.paragraphs.map((paragraph, index) => (
              <HighlightedTargetText
                key={paragraph}
                text={paragraph}
                targets={paragraphTargets(
                  output.exercise.anchorReading.targetOccurrences,
                  index + 1,
                )}
                className="ctxa-type-word"
              />
            ))}
          </div>
          <div className="mt-4 max-w-4xl space-y-2 border-l pl-4 text-sm leading-relaxed text-muted-foreground">
            {content.readingTitleZh ? (
              <p className="font-medium">{content.readingTitleZh}</p>
            ) : null}
            <p>{output.exercise.anchorReading.translationZh}</p>
          </div>
        </article>
      </section>

      <Separator />

      <section aria-labelledby="questions-preview-title" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 id="questions-preview-title" className="text-base font-semibold">
              题目检查
            </h3>
            <p className="mt-1 text-sm text-muted-foreground">
              {blueprint.readingSingleChoice} 道阅读单选 · {blueprint.vocabularySingleChoice}{' '}
              道词汇单选 · {blueprint.readingTrueFalse} 道阅读判断 · {blueprint.vocabularyTrueFalse}{' '}
              道词汇判断
            </p>
          </div>
          <Button variant="outline" render={<Link href={questionsHref} />}>
            逐题查看
            <ArrowRight aria-hidden="true" data-icon="inline-end" />
          </Button>
        </div>
        <div className="mt-4 space-y-4">
          {output.exercise.questions.map((question, index) => (
            <details key={question.questionKey} open={index === 0} className="border-t pt-4">
              <summary className="cursor-pointer text-base leading-relaxed">
                <span className="font-mono text-sm">{question.position}.</span>{' '}
                <span lang="en" className="ctxa-type-word">
                  {question.prompt}
                </span>
              </summary>
              <div className="mt-4">
                <GeneratedQuestionDetails question={question} />
              </div>
            </details>
          ))}
        </div>
      </section>
    </div>
  )
}

export function RevisionGenerationDetails({ content }: { content: AdminGeneratedContent }) {
  const output = content.package
  return (
    <div className="grid gap-3 border-t pt-4 sm:grid-cols-2">
      <Meta label="生成时间" value={formatDateTime(content.createdAt)} />
      <Meta label="运行记录" value={content.run?.runId ?? '—'} mono />
      <Meta label="Approved Scheme" value={content.run?.approvedSchemeId ?? '—'} mono />
      <Meta
        label="运行通道"
        value={content.run ? `${content.run.provider}/${content.run.model}` : '—'}
        mono
      />
      <Meta label="内容包" value={output.schemaVersion} />
      <Meta
        label="内容兼容性"
        value={content.contentCompatibility === 'current' ? '当前标准' : '历史标准'}
      />
      <Meta label="输入快照" value={content.run?.inputSchemaVersion ?? '—'} />
      <Meta
        label="词义标识"
        value={output.lexical.senses.map((sense) => sense.senseKey).join('、')}
        mono
      />
      <Meta
        label="语境标识"
        value={output.exercise.questions.map((question) => question.context.contextKey).join('、')}
        mono
      />
      <Meta
        label="输入 token"
        value={String(output.generationMetadata.totalInputTokens ?? '未知')}
      />
      <Meta
        label="输出 token"
        value={String(output.generationMetadata.totalOutputTokens ?? '未知')}
      />
      <Meta label="总延迟" value={`${output.generationMetadata.totalLatencyMs} ms`} />
    </div>
  )
}

function Meta({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={mono ? 'mt-1 font-mono text-xs wrap-anywhere' : 'mt-1 wrap-anywhere'}>
        {value}
      </div>
    </div>
  )
}

function PronunciationRow({
  label,
  value,
  audio,
}: {
  label: string
  value: string
  audio?: RevisionAudioItem
}) {
  return (
    <div className="flex items-center gap-2">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 items-center gap-2">
        <span lang="en" className="wrap-anywhere">
          {value}
        </span>
        <RevisionAudioControl item={audio} />
      </dd>
    </div>
  )
}
