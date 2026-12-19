import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  type ClientRewardsRuntime,
  handleGetGoalPlan,
  handleReportPracticeHeartbeat,
  handleReportPracticeInterval,
  handleSubmitGoalAnswers,
  handleUpdateGoalPlan,
} from '@/modules/client-api/reward-handlers'
import type { LearnerAccount } from '@/modules/learner-identity/contracts'
import { LearningFactsError } from '@/modules/learning-facts/domain'

const accountId = randomUUID()
const clientSessionId = randomUUID()
const clock = {
  clockId: randomUUID(),
  sequence: 0,
  status: 'active',
  serverTime: '2026-10-17T00:00:00.000Z',
  heartbeatIntervalSeconds: 15,
  timeoutSeconds: 45,
}
const goalPlan = {
  date: '2026-10-17',
  timezone: 'Asia/Shanghai',
  mode: 'threePart' as const,
  onboarding: 'completed' as const,
  targets: { minutes: 15, questions: 12, words: 3 },
  enabled: true,
  legacyQuestionCount: 12,
  progress: { seconds: 60, questions: 2, words: 0 },
  satisfied: false,
  achievement: null,
}
function runtime(rewards: Partial<ClientRewardsRuntime['rewards']>): ClientRewardsRuntime {
  return {
    publicAssetOrigin: 'https://api.example.com',
    allowedH5Origin: 'https://h5.example.com',
    learnerIdentity: {
      async authenticateAccessToken() {
        return {
          account: { id: accountId, status: 'active' } as LearnerAccount,
          session: { id: clientSessionId, accountId } as never,
        }
      },
    },
    rewards: rewards as ClientRewardsRuntime['rewards'],
  }
}
function request(body?: unknown, key: string | null = 'goal-key', auth = true) {
  return new Request('https://api.example.com/api/v1/me/goal-plan', {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(auth ? { authorization: 'Bearer test' } : {}),
      ...(key ? { 'Idempotency-Key': key } : {}),
      'Content-Type': 'application/json',
      Origin: 'https://h5.example.com',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}
describe('goal plan HTTP boundary', () => {
  it('returns the account projection and seven historical days with private CORS headers', async () => {
    const {
      timezone: _timezone,
      onboarding: _onboarding,
      legacyQuestionCount: _legacy,
      satisfied: _satisfied,
      ...day
    } = goalPlan
    const history = Array.from({ length: 7 }, (_, i) => ({ ...day, date: `2026-10-${11 + i}` }))
    const getGoalPlan = vi.fn(async () => ({ goalPlan, history }))
    const response = await handleGetGoalPlan(request(), runtime({ getGoalPlan }))
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://h5.example.com')
    expect(await response.json()).toMatchObject({
      goalPlan,
      history,
      requestId: expect.any(String),
    })
    expect(getGoalPlan).toHaveBeenCalledWith(accountId)
  })
  it.each([
    {
      handler: handleSubmitGoalAnswers,
      name: 'submitGoalAnswers',
      body: { schedule: 'A', intensity: 'B' },
      normalized: { schedule: 'A', intensity: 'B', intent: 'initial' },
    },
    {
      handler: handleUpdateGoalPlan,
      name: 'updateGoalPlan',
      body: { targets: goalPlan.targets, enabled: false },
      normalized: { targets: goalPlan.targets, enabled: false },
    },
    {
      handler: handleReportPracticeHeartbeat,
      name: 'reportPracticeHeartbeat',
      body: { sessionId: accountId, action: 'start' },
      normalized: { sessionId: accountId, action: 'start' },
    },
  ] as const)(
    '$name authenticates ownership, requires a key, rejects authoritative client values and preserves replay flags',
    async ({ handler, name, body, normalized }) => {
      const mutation = vi.fn(async () => ({
        goalPlan,
        ...(name === 'reportPracticeHeartbeat' ? { clock } : {}),
        replayed: true,
        achievedByRequest: false,
      }))
      const rt = runtime({ [name]: mutation })
      expect((await handler(request(body, 'goal-key', false), rt)).status).toBe(401)
      expect((await handler(request(body, null), rt)).status).toBe(400)
      expect((await handler(request({ ...body, accountId, achieved: true }), rt)).status).toBe(422)
      expect(mutation).not.toHaveBeenCalled()
      const response = await handler(request(body), rt)
      expect(response.status).toBe(200)
      expect(mutation).toHaveBeenCalledWith(
        ...(name === 'reportPracticeHeartbeat'
          ? [accountId, clientSessionId, normalized, 'goal-key']
          : [accountId, normalized, 'goal-key']),
      )
      expect(await response.json()).toMatchObject({
        goalPlan,
        replayed: true,
        achievedByRequest: false,
      })
    },
  )
  it('retires the old time interval endpoint without writing or requiring client timestamps', async () => {
    const rt = runtime({})
    const response = await handleReportPracticeInterval(request({}), rt)
    expect(response.status).toBe(410)
    expect(await response.json()).toMatchObject({ code: 'PRACTICE_INTERVALS_RETIRED' })
  })
  it('rejects client time and duration fields on the new protocol', async () => {
    const mutation = vi.fn()
    for (const extra of [
      { startedAt: '2099-01-01T00:00:00Z' },
      { seconds: 999 },
      { clientSessionId: randomUUID() },
    ]) {
      const response = await handleReportPracticeHeartbeat(
        request({ sessionId: accountId, action: 'start', ...extra }),
        runtime({ reportPracticeHeartbeat: mutation }),
      )
      expect(response.status).toBe(422)
    }
    expect(mutation).not.toHaveBeenCalled()
  })
  it('returns idempotency conflicts through the shared error contract', async () => {
    const response = await handleSubmitGoalAnswers(
      request({ schedule: 'A', intensity: 'B' }),
      runtime({
        async submitGoalAnswers() {
          throw new LearningFactsError('幂等键已用于其他请求', 'IDEMPOTENCY_KEY_CONFLICT')
        },
      }),
    )
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({
      code: 'IDEMPOTENCY_CONFLICT',
      requestId: expect.any(String),
    })
  })
})
