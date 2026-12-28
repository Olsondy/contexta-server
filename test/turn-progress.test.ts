import { describe, expect, it } from 'vitest'
import { moonIsStill, setMoonMode, stepMoon, stillMoon } from '@/components/agent/moon/geometry'
import { proposalNeedsReminder } from '@/components/agent/pending-proposal-bar'
import {
  conversationAvatar,
  paceSteps,
  type TurnFacts,
  turnProgress,
  turnSummary,
} from '@/components/agent/turn-progress'
import type { AgentTurnStage } from '@/modules/content/generation/agent-turn-presentation'
import type { SchemeAgentToolActivity } from '@/modules/content/generation/scheme-chat-contracts'

const step = (
  callId: string,
  status: SchemeAgentToolActivity['status'],
  tool: SchemeAgentToolActivity['tool'] = 'get_wordbook_summary',
): SchemeAgentToolActivity => ({ callId, status, tool, summary: `步骤 ${callId}` })
const completed = (
  intervention: 'none' | 'input_required' | 'confirmation_required' = 'none',
): AgentTurnStage => ({ phase: 'completed', artifactKind: 'text', intervention })
const facts = (input: Partial<TurnFacts>): TurnFacts => ({
  activities: [],
  running: false,
  ...input,
})
const live = (input: Partial<TurnFacts>) => {
  const { mode, label, steps } = turnProgress(facts({ running: true, ...input }))
  return { mode, label, steps: steps.map((item) => item.id) }
}
const confirmation = { kind: 'confirmation', actionable: true } as const

describe('Turn progress', () => {
  it('moves one started step at a time from the live line into the settled steps', () => {
    const acting = { phase: 'acting' } as const
    expect(live({})).toEqual({ mode: 'thinking', label: '思考中', steps: [] })
    expect(live({ stage: acting, activities: [step('a', 'started')] })).toEqual({
      mode: 'working',
      label: '步骤 a',
      steps: [],
    })
    expect(
      live({ stage: acting, activities: [step('a', 'started'), step('a', 'completed')] }),
    ).toEqual({ mode: 'thinking', label: '思考中', steps: ['a'] })
    // One failed step does not fail the Turn.
    expect(live({ stage: acting, activities: [step('a', 'failed')] })).toMatchObject({
      mode: 'thinking',
      steps: ['a'],
    })
  })

  it('ends on what the Turn needs, and only claims an end that was reported', () => {
    expect(turnProgress(facts({ stage: completed() })).mode).toBe('done')
    expect(turnProgress(facts({ stage: { phase: 'failed' } })).mode).toBe('failed')
    expect(turnProgress(facts({ stage: { phase: 'interrupted' } })).mode).toBe('stopped')
    expect(turnProgress(facts({ running: true, requestFailed: true })).mode).toBe('failed')
    expect(turnProgress(facts({ stage: completed(), need: confirmation }))).toMatchObject({
      mode: 'waiting',
      label: '等待你确认',
    })
    expect(
      turnProgress(facts({ stage: completed(), need: { kind: 'input', actionable: false } })).label,
    ).toBe('等待补充信息')
    const unfinished = turnProgress(facts({ activities: [step('a', 'started')], unfinished: true }))
    expect(unfinished).toMatchObject({ mode: 'stopped', label: '处理未完成' })
    expect(unfinished.steps).toHaveLength(1)
  })

  it('shows task creation while the server decides, and waits again if it fails', () => {
    const stage = completed('confirmation_required')
    const creating = { kind: 'creating', actionable: true } as const
    expect(turnProgress(facts({ stage, need: creating }))).toMatchObject({
      mode: 'working',
      label: '正在创建任务',
    })
    expect(turnProgress(facts({ stage, need: confirmation })).mode).toBe('waiting')
    expect(turnProgress(facts({ stage, need: null })).mode).toBe('done')
  })

  it('keeps unfinished steps readable in the end line', () => {
    const progress = turnProgress(
      facts({ stage: completed(), activities: [step('a', 'completed'), step('b', 'failed')] }),
    )
    expect(turnSummary(progress, { tookMs: 12_400, modelLabel: 'Codex' })).toBe(
      '2 步（1 步未完成） · 用时 12 秒 · Codex',
    )
    expect(turnSummary(turnProgress(facts({ stage: completed() })), {})).toBe('已完成')
  })

  it('paces steps that arrive together and releases them once the reply starts', () => {
    const pace = (shown: number, sinceLastMs: number, flush = false) =>
      paceSteps({ shown, total: 3, flush, sinceLastMs })
    expect(pace(0, Number.POSITIVE_INFINITY).shown).toBe(1)
    expect(pace(1, 100)).toEqual({ shown: 1, waitMs: 200 })
    expect(pace(1, 300).shown).toBe(2)
    expect(pace(0, 0, true)).toEqual({ shown: 3, waitMs: null })
  })
})

describe('Conversation avatar', () => {
  const pose = (input: Partial<Parameters<typeof conversationAvatar>[0]>) =>
    conversationAvatar({ empty: false, created: false, ...input }).state

  it('keeps the working pose through short thinking gaps', () => {
    const turn = (activities: SchemeAgentToolActivity[], stage?: AgentTurnStage) =>
      pose({ turn: { activities, running: true, stage }, need: confirmation })
    expect(turn([])).toBe('understanding')
    expect(turn([step('u', 'completed', 'understand_request')])).toBe('understanding')
    expect(turn([step('a', 'started')])).toBe('acting')
    expect(turn([step('a', 'completed')])).toBe('acting')
    expect(
      turn([step('a', 'completed')], {
        phase: 'composing',
        artifactKind: 'text',
        intervention: 'none',
      }),
    ).toBe('composing')
  })

  it('rests on whether the operator has something to do', () => {
    const turn = (stage: AgentTurnStage) => facts({ stage })
    expect(pose({ turn: turn(completed()) })).toBe('completed')
    expect(pose({ turn: turn({ phase: 'failed' }), need: confirmation })).toBe('failed')
    // An older open proposal outlives a later finished or stopped Turn.
    expect(pose({ turn: turn(completed()), need: confirmation })).toBe('confirmation')
    expect(pose({ turn: turn({ phase: 'interrupted' }), need: confirmation })).toBe('confirmation')
    expect(pose({ turn: turn({ phase: 'interrupted' }) })).toBe('interrupted')
    expect(pose({ turn: turn(completed()), created: true })).toBe('created')
    expect(pose({ need: { kind: 'creating', actionable: true } })).toBe('acting')
    expect(conversationAvatar({ empty: false, created: false })).toMatchObject({
      state: 'idle',
      animated: false,
    })
  })
})

describe('Turn moon', () => {
  const run = (moon: ReturnType<typeof stillMoon>, seconds: number) => {
    let next = moon
    for (let time = 0; time < seconds; time += 1 / 30) next = stepMoon(next, 1 / 30)
    return next
  }

  it('carries its phase across modes and comes to rest once nothing runs', () => {
    const thinking = run(setMoonMode(stillMoon('thinking'), 'thinking'), 5)
    expect(moonIsStill(thinking)).toBe(false)
    expect(setMoonMode(thinking, 'working').phase).toBe(thinking.phase)
    for (const mode of ['done', 'failed', 'stopped'] as const) {
      const ended = run(setMoonMode(thinking, mode), 0.5)
      expect(ended).toMatchObject({ disc: 0, glyph: 1 })
      expect(moonIsStill(ended)).toBe(true)
    }
    const waiting = setMoonMode(thinking, 'waiting')
    expect(moonIsStill(run(waiting, 2))).toBe(false)
    expect(moonIsStill(run(waiting, 10))).toBe(true)
  })
})

it('reminds of a proposal without flickering at the edge of the view', () => {
  expect(proposalNeedsReminder(false, 0.2)).toBe(false)
  expect(proposalNeedsReminder(false, -0.5)).toBe(true)
  expect(proposalNeedsReminder(true, 0.2)).toBe(true)
  expect(proposalNeedsReminder(true, 0.5)).toBe(false)
})
