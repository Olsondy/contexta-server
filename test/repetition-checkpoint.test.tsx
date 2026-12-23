import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { BatchRunControls, RepetitionStopStatus } from '@/components/agent/repetition-stop-notice'
import { summarizeRepetitionStops } from '@/modules/content/generation/repetition-checkpoint'
import { taskRunError } from '@/modules/content/generation/task-center-presentation'
import type { GenerationTaskRunDto } from '@/modules/content/generation/task-center-service'
import {
  inspectRepetition,
  type RepetitionInput,
  repetitionInputOf,
  repetitionStopOf,
} from '@/modules/content/quality/repetition'

vi.mock('@/db/client', () => ({ db: {}, sql: {} }))

const distinct = [
  'the bus left early because',
  'after lunch the committee reviewed',
  'a small leak in the',
  'every spring our neighbours plant',
  'several readers wrote in asking',
  'during the storm two volunteers',
  'nobody expected the quiet library',
  'once the market opened its',
]

function inputs(reading: (index: number) => string): RepetitionInput[] {
  return distinct.map((_, index) => ({
    readingParagraphs: [reading(index)],
    questionContexts: [`Question ${index} asks about the text.`],
  }))
}

describe('repetition stop verdict', () => {
  it('stops on repeated reading openings', () => {
    expect(
      repetitionStopOf(
        inspectRepetition(inputs((index) => `On a rainy morning we met (${index}).`)),
      ),
    ).toEqual({ signal: 'reading-openings', value: 1 })
  })

  it('flags a name in a quarter of readings for review without stopping, and stops at 40%', () => {
    const named = (share: number) =>
      inspectRepetition(
        inputs((index) => `${distinct[index]} ${index < share ? 'a call from Maya' : 'a call'}.`),
      )
    const review = named(2)
    expect(review?.needsReview).toBe(true)
    expect(repetitionStopOf(review)).toBeNull()
    expect(repetitionStopOf(named(4))).toEqual({ signal: 'proper-noun', value: 0.5, word: 'Maya' })
  })

  it('does not judge fewer than four drafts', () => {
    expect(
      repetitionStopOf(inspectRepetition(inputs(() => 'Same start every time here.').slice(0, 3))),
    ).toBeNull()
  })

  it('reads readings and question contexts from content modules, ignoring unknown shapes', () => {
    expect(
      repetitionInputOf([
        {
          moduleType: 'anchor-reading',
          payload: { paragraphs: [{ textEn: 'One.' }, { textEn: 2 }] },
        },
        {
          moduleType: 'practice-set',
          payload: { questions: [{ context: { text: { en: 'Two.' } } }, {}] },
        },
        null,
      ]),
    ).toEqual({ readingParagraphs: ['One.'], questionContexts: ['Two.'] })
  })
})

describe('repetition stop summary', () => {
  const stop = {
    code: 'REPETITION_GUARD_STOPPED',
    repetition: { signal: 'reading-openings', value: 0.5 },
  }

  it('counts stopped runs per group and marks a group continued once any is retried', () => {
    const summaries = summarizeRepetitionStops([
      {
        id: 'a',
        status: 'cancelled',
        lastError: stop,
        retryOfGenerationRunId: null,
        batchPurposeId: 'g1',
      },
      {
        id: 'b',
        status: 'cancelled',
        lastError: stop,
        retryOfGenerationRunId: null,
        batchPurposeId: 'g1',
      },
      {
        id: 'c',
        status: 'cancelled',
        lastError: stop,
        retryOfGenerationRunId: null,
        batchPurposeId: 'g2',
      },
      {
        id: 'd',
        status: 'pending',
        lastError: null,
        retryOfGenerationRunId: 'c',
        batchPurposeId: 'g2',
      },
      {
        id: 'e',
        status: 'cancelled',
        lastError: { code: 'OPERATOR_CANCELLED' },
        retryOfGenerationRunId: null,
        batchPurposeId: 'g3',
      },
    ])
    expect(summaries).toEqual([
      {
        batchPurposeId: 'g1',
        stop: { signal: 'reading-openings', value: 0.5 },
        stoppedCount: 2,
        continued: false,
      },
      {
        batchPurposeId: 'g2',
        stop: { signal: 'reading-openings', value: 0.5 },
        stoppedCount: 1,
        continued: true,
      },
    ])
  })
})

describe('repetition stop header', () => {
  const stop = (id: string, purposeName: string, stoppedCount: number) => ({
    batchPurposeId: id,
    purposeName,
    themeName: '办公室',
    signal: 'proper-noun' as const,
    value: 0.5,
    word: 'Maya',
    stoppedCount,
  })

  it('states each stopped group in one line without internal codes', () => {
    const single = renderToStaticMarkup(
      <RepetitionStopStatus stops={[stop('g1', '职场沟通', 12)]} />,
    )
    expect(single).toContain('题材重复')
    expect(single).toContain('人名 Maya 出现在 50% 的主阅读中，已停止 12 个排队任务')
    expect(single).not.toContain('职场沟通')
    expect(single).not.toContain('REPETITION_GUARD_STOPPED')
    const multi = renderToStaticMarkup(
      <RepetitionStopStatus stops={[stop('g1', '职场沟通', 12), stop('g2', '商务写作', 5)]} />,
    )
    expect(multi.match(/role="status"/g)).toHaveLength(2)
    expect(multi).toContain('职场沟通 · 办公室：')
    expect(multi).toContain('商务写作 · 办公室：')
    expect(renderToStaticMarkup(<RepetitionStopStatus stops={[]} />)).toBe('')
  })

  it('offers pause while runs are queued and continue while some are stopped or paused', () => {
    const controls = (
      batch: Partial<Parameters<typeof BatchRunControls>[0]['batch']> & { queued?: number },
    ) =>
      renderToStaticMarkup(
        <BatchRunControls
          batch={{
            schemeName: '雅思·综合词汇',
            counts: { queued: batch.queued ?? 0 } as Parameters<
              typeof BatchRunControls
            >[0]['batch']['counts'],
            pausedCount: batch.pausedCount ?? 0,
            repetitionStops: batch.repetitionStops ?? [],
            outputStops: batch.outputStops ?? [],
          }}
          busy={false}
          onPause={vi.fn()}
          onContinue={vi.fn()}
        />,
      )

    expect(controls({})).toBe('')
    const running = controls({ queued: 116 })
    expect(running).toContain('aria-label="暂停 雅思·综合词汇"')
    expect(running).not.toContain('继续生成')
    expect(controls({ repetitionStops: [stop('g1', '职场沟通', 12)] })).toContain('继续生成')
    const paused = controls({ pausedCount: 116 })
    expect(paused).toContain('aria-label="继续生成 雅思·综合词汇"')
    expect(paused).not.toContain('暂停 雅思')
  })
})

describe('output stop header', () => {
  const stop = {
    batchPurposeId: 'g1',
    purposeName: '职场语境',
    themeName: '综合词汇',
    badCount: 4,
    sampleCount: 5,
    averageReasoningTokens: 49 as number | null,
    stoppedCount: 215,
  }

  it('states the evidence and leaves out thinking tokens the Provider did not report', () => {
    const html = renderToStaticMarkup(<RepetitionStopStatus stops={[]} outputStops={[stop]} />)
    expect(html).toContain('输出异常')
    expect(html).toContain('平均思考 49 token')
    expect(html).toContain('已停止 215 个排队任务')
    expect(
      renderToStaticMarkup(
        <RepetitionStopStatus
          stops={[]}
          outputStops={[{ ...stop, averageReasoningTokens: null }]}
        />,
      ),
    ).not.toContain('思考')
  })
})

describe('stopped run reason', () => {
  it('explains a repetition stop in operator words, without the internal code', () => {
    const run = {
      status: 'cancelled',
      stoppedByRepetition: true,
      stoppedByOutput: false,
      waitingForProvider: false,
      lastError: {
        code: 'REPETITION_GUARD_STOPPED',
        message: 'Stopped by the repetition checkpoint',
      },
      job: { lastError: 'REPETITION_GUARD_STOPPED: Stopped by the repetition checkpoint' },
      stages: [],
    } as unknown as GenerationTaskRunDto
    expect(taskRunError(run)).toBe('题材重复，已自动停止；可在批次详情中继续生成。')
  })
})
