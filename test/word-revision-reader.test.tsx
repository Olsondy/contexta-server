import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
  audioForContent,
  WordRevisionQuestions,
  WordRevisionReading,
} from '@/components/word-revision-reader'
import type { AdminGeneratedContent } from '@/modules/content/generation/admin-service'
import type { ContentModule } from '@/modules/content/generation/content-modules/registry'
import {
  projectContentPackageV2ToAdminDto,
  projectContentPackageV2ToAdminReadModel,
} from '@/modules/content/generation/content-package-v2-adapter'
import { MockAgentContentGenerationProvider } from '@/modules/content/generation/mock-agent-provider'
import { runGenerationStages } from '@/modules/content/generation/stage-runner'
import {
  getRevisionSectionForm,
  type RevisionSection,
} from '@/modules/content/revision-section-edit'
import type { RevisionAudioItem, RevisionTtsState } from '@/modules/content/tts/contracts'
import { validGenerationInput } from './fixtures/generation-input'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

let content: AdminGeneratedContent
let audio: RevisionTtsState
let modules: ContentModule[]
beforeAll(async () => {
  const result = await runGenerationStages(
    validGenerationInput(),
    new MockAgentContentGenerationProvider(),
  )
  if (result.status !== 'succeeded') throw new Error('Expected valid mock content')
  modules = result.package.modules
  content = {
    wordId: 'word',
    lemma: 'ubiquitous',
    revisionId: 'revision',
    revisionNumber: 3,
    revisionStatus: 'draft',
    revisionNote: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    contentHash: 'a'.repeat(64),
    contentCompatibility: 'current',
    package: projectContentPackageV2ToAdminReadModel(result.package),
    readingTitleZh: projectContentPackageV2ToAdminDto(result.package).exercise.anchorReading
      .titleZh,
    questionDetails: projectContentPackageV2ToAdminDto(result.package).exercise.questions,
    scheme: { title: 'Scheme', conversationId: 'conversation' },
    run: {
      runId: 'run',
      jobId: 'job',
      status: 'succeeded',
      jobStatus: 'succeeded',
      approvedSchemeId: 'scheme',
      inputSchemaVersion: 'generation-input.v1',
      regenerationKey: 'initial',
      provider: 'mock',
      model: 'mock',
      trigger: 'initial',
      revisionId: 'revision',
      errorMessage: null,
      createdAt: new Date(),
      startedAt: null,
      completedAt: new Date(),
    },
  }
  const items: RevisionAudioItem[] = content.package.exercise.questions.map((question) => ({
    slotKey: 'question.context',
    accent: 'american',
    slotInstanceKey: `question.context:${question.questionKey}`,
    contentRef: question.questionKey,
    label: `第 ${question.position} 题`,
    sourceText: question.context.text,
    status: 'succeeded',
    audioAssetId: question.questionKey,
    playbackPath: `/dashboard/audio-assets/${question.questionKey}/playback`,
    error: null,
  }))
  audio = {
    configured: true,
    autoGenerateByDefault: false,
    latestJob: null,
    items: items.reverse(),
  }
})

describe('word detail reading presentation', () => {
  function editor(section: RevisionSection) {
    const form = getRevisionSectionForm(modules, section)
    if (!form) throw new Error('Expected section form')
    return { form, contentHash: content.contentHash, action: async () => ({ success: '保存成功' }) }
  }

  it('offers section editing next to reading content when the page provides an editable draft', () => {
    const senses = Object.fromEntries(
      content.package.lexical.senses.map((sense) => [
        sense.senseKey,
        editor({ kind: 'sense', senseKey: sense.senseKey }),
      ]),
    )
    const html = renderToStaticMarkup(
      createElement(WordRevisionReading, {
        content,
        audio,
        showTranslation: true,
        editors: {
          senses,
          reading: editor({ kind: 'reading' }),
          related: editor({ kind: 'related' }),
        },
      }),
    )
    expect(html).toContain('aria-label="编辑词义与例句"')
    expect(html).toContain(content.readingTitleZh)
    expect(html).toContain('aria-label="编辑词卡阅读"')
    expect(html).toContain('aria-label="编辑相关词汇"')
    expect(html).not.toContain('<form')
  })

  it('offers only the selected question editor while read-only readers have no editing entry', () => {
    const question = content.package.exercise.questions[1]
    if (!question) throw new Error('Expected question')
    const props = {
      content,
      audio,
      questionKey: question.questionKey,
      showTranslation: true,
      href: (key: string) => `?question=${key}`,
    }
    const html = renderToStaticMarkup(
      createElement(WordRevisionQuestions, {
        ...props,
        editors: {
          [question.questionKey]: editor({ kind: 'question', questionKey: question.questionKey }),
        },
      }),
    )
    expect(html).toContain(`aria-label="编辑第 ${question.position} 题"`)
    expect(html).not.toContain('aria-label="编辑第 1 题"')
    expect(renderToStaticMarkup(createElement(WordRevisionQuestions, props))).not.toContain(
      '编辑本题',
    )
  })
  it('associates question audio by content reference even when the audio list is reordered', () => {
    const question = content.package.exercise.questions[0]
    if (!question) throw new Error('Expected a question')
    expect(audioForContent(audio, 'question.context', question.questionKey)?.sourceText).toBe(
      question.context.text,
    )
    expect(audioForContent(audio, 'question.context', 'missing-question')).toBeUndefined()
    expect(audioForContent(audio, 'word.pronunciation.us')).toBeUndefined()
  })

  it('shows only the selected question and its own audio, with the context before the prompt', () => {
    const question = content.package.exercise.questions[1]
    const other = content.package.exercise.questions[0]
    if (!question || !other) throw new Error('Expected multiple questions')
    const html = renderToStaticMarkup(
      createElement(WordRevisionQuestions, {
        content,
        audio,
        questionKey: question.questionKey,
        showTranslation: true,
        href: (key) => `?question=${key}`,
      }),
    )
    expect(html).toContain(`/dashboard/audio-assets/${question.questionKey}/playback`)
    expect(html).not.toContain(`/dashboard/audio-assets/${other.questionKey}/playback`)
    expect(html.indexOf('aria-label="题目语境"')).toBeLessThan(
      html.indexOf('class="ctxa-type-word mt-7'),
    )
    expect(html).toContain('答案与解析')
    expect(html).toContain(`2 / ${content.package.exercise.questions.length}`)
  })

  it('keeps the card reading separate from question contexts and can hide its translation', () => {
    const html = renderToStaticMarkup(
      createElement(WordRevisionReading, { content, audio, showTranslation: false }),
    )
    expect(html).toContain('词卡阅读')
    expect(html).not.toContain(content.package.exercise.anchorReading.translationZh)
    expect(html).not.toContain(content.readingTitleZh)
    expect(html).not.toContain('/dashboard/audio-assets/')
    expect(html).not.toContain('编辑阅读')
  })

  it('does not offer playback for stale audio', () => {
    const question = content.package.exercise.questions[0]
    const item = audioForContent(audio, 'question.context', question?.questionKey)
    if (!question || !item) throw new Error('Expected audio')
    const stale: RevisionTtsState = { ...audio, items: [{ ...item, status: 'stale' }] }
    const html = renderToStaticMarkup(
      createElement(WordRevisionQuestions, {
        content,
        audio: stale,
        questionKey: question.questionKey,
        showTranslation: true,
        href: (key) => `?question=${key}`,
      }),
    )
    expect(html).toContain('音频待更新')
    expect(html).not.toContain(item.playbackPath)
  })
})
