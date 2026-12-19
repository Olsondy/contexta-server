import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  type ClientRewardsRuntime,
  handleGetBuddyForms,
  handleGetRewards,
  handleGetToday,
  handleSelectBuddyForm,
} from '@/modules/client-api/reward-handlers'
import type { LearnerAccount } from '@/modules/learner-identity/contracts'
import { LearningFactsError } from '@/modules/learning-facts/domain'
import { defaultBadgeDefinitions } from '@/modules/learning-rewards/badge-definition'

const accountId = randomUUID()
const state = {
  buddyId: 'timi',
  accountLevel: null,
  selectedFormId: 'base',
  forms: [
    {
      formId: 'base',
      name: 'Original',
      requiredLevel: null,
      unlocked: true,
      unlockedAt: new Date('2026-09-28T00:00:00Z'),
      available: true,
    },
  ],
}
function runtime(rewards: Partial<ClientRewardsRuntime['rewards']>): ClientRewardsRuntime {
  return {
    publicAssetOrigin: 'https://api.example.com',
    allowedH5Origin: 'https://h5.example.com',
    learnerIdentity: {
      async authenticateAccessToken() {
        return {
          account: { id: accountId, status: 'active' } as LearnerAccount,
          session: { accountId } as never,
        }
      },
    },
    rewards: rewards as ClientRewardsRuntime['rewards'],
  }
}
function request(body?: unknown, key?: string) {
  return new Request('https://api.example.com/api/v1/me/buddies/timi/form', {
    method: body ? 'PUT' : 'GET',
    headers: {
      authorization: 'Bearer test',
      ...(key ? { 'Idempotency-Key': key } : {}),
      'Content-Type': 'application/json',
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
}
describe('buddy form HTTP boundary', () => {
  it('returns private form state with the published Timi asset reference', async () => {
    const get = vi.fn(async () => state)
    const response = await handleGetBuddyForms(
      request(),
      { buddyId: 'timi' },
      runtime({ getBuddyForms: get }),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(get).toHaveBeenCalledWith(accountId, 'timi')
    const body = await response.json()
    expect(body.forms[0]).toMatchObject({
      available: true,
      assetBundleUrl: 'https://api.example.com/api/v1/buddies/timi/forms/base/asset-bundle',
      bundleVersion: expect.stringMatching(/^[0-9a-f]{12}$/),
    })
    expect(body.requestId).toEqual(expect.any(String))
  })
  it('requires a key and passes only the authenticated account to mutations', async () => {
    const select = vi.fn(async () => state)
    const rt = runtime({ selectBuddyForm: select })
    expect(
      (await handleSelectBuddyForm(request({ formId: 'base' }), { buddyId: 'timi' }, rt)).status,
    ).toBe(400)
    expect(select).not.toHaveBeenCalled()
    expect(
      (
        await handleSelectBuddyForm(
          request({ formId: 'base' }, 'test-key'),
          { buddyId: 'timi' },
          rt,
        )
      ).status,
    ).toBe(200)
    expect(select).toHaveBeenCalledWith(accountId, 'timi', 'base', 'test-key')
    expect(
      (
        await handleSelectBuddyForm(
          request({ formId: '../invalid' }, 'bad-key'),
          { buddyId: 'timi' },
          rt,
        )
      ).status,
    ).toBe(422)
  })
  it('maps locked and unavailable forms to stable errors', async () => {
    for (const [code, status] of [
      ['BUDDY_FORM_LOCKED', 409],
      ['BUDDY_FORM_NOT_AVAILABLE', 404],
    ] as const) {
      const response = await handleSelectBuddyForm(
        request({ formId: 'test-reading' }, 'test-key'),
        { buddyId: 'timi' },
        runtime({
          async selectBuddyForm() {
            throw new LearningFactsError('form', code)
          },
        }),
      )
      expect(response.status).toBe(status)
      expect((await response.json()).code).toBe(code)
    }
  })
})

describe('account level HTTP boundary', () => {
  it.each([
    { level: 1, levelStartXp: 0, nextLevelXp: 20 },
    { level: 3, levelStartXp: 50, nextLevelXp: 90 },
    { level: 30, levelStartXp: 20640, nextLevelXp: null },
  ])('returns the current service level projection for Lv $level', async (level) => {
    const getRewards = vi.fn(async () => ({
      goalPlan: {
        mode: 'legacy' as const,
        onboarding: 'exempt' as const,
        targets: null,
        enabled: false,
        legacyQuestionCount: null,
        date: '2026-10-17',
        timezone: 'Asia/Shanghai',
        progress: { questions: 0, seconds: 0, words: 0 },
        satisfied: false,
        achievement: null,
      },
      xpTotal: level.levelStartXp,
      level,
      pointsBalance: 0,
      daily: {
        date: '2026-09-29',
        timezone: 'Asia/Shanghai' as const,
        goalQuestionCount: null,
        handledQuestionCount: 0,
        goalReached: false,
      },
      practiceDays: { currentStreak: 0, longestStreak: 0, totalDays: 0, lastCompletedDate: null },
      badges: [],
      badgeDefinitions: [...defaultBadgeDefinitions],
      learnedWordCount: 0,
    }))
    const response = await handleGetRewards(request(), runtime({ getRewards }))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ level, xpTotal: level.levelStartXp })
    expect(getRewards).toHaveBeenCalledWith(accountId)
  })
})

describe('today summary HTTP boundary', () => {
  it('returns the private per-Wordbook split with ISO activity times', async () => {
    const wordbookId = randomUUID()
    const getToday = vi.fn(async () => ({
      goalPlan: {
        mode: 'legacy' as const,
        onboarding: 'exempt' as const,
        targets: null,
        enabled: false,
        legacyQuestionCount: null,
        date: '2026-10-17',
        timezone: 'Asia/Shanghai',
        progress: { questions: 0, seconds: 0, words: 0 },
        satisfied: false,
        achievement: null,
      },
      date: '2026-10-11',
      timezone: 'Asia/Shanghai' as const,
      handledQuestionCount: 9,
      xpGranted: 74,
      pointsGranted: 2,
      wordbooks: [
        {
          wordbookId,
          name: '学术阅读词汇',
          handledQuestionCount: 9,
          completedWordCount: 2,
          xpGranted: 74,
          pointsGranted: 2,
          lastActivityAt: new Date('2026-10-11T02:42:00Z'),
        },
      ],
    }))
    const response = await handleGetToday(request(), runtime({ getToday }))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toMatchObject({
      handledQuestionCount: 9,
      wordbooks: [{ wordbookId, lastActivityAt: '2026-10-11T02:42:00.000Z' }],
    })
    expect(getToday).toHaveBeenCalledWith(accountId)
  })

  it('reports an unavailable account with the shared error shape', async () => {
    const response = await handleGetToday(
      request(),
      runtime({
        async getToday() {
          throw new LearningFactsError('学习者账户当前不可用', 'ACCOUNT_UNAVAILABLE')
        },
      }),
    )
    expect(response.status).toBeGreaterThanOrEqual(400)
    expect(await response.json()).toMatchObject({
      code: expect.any(String),
      requestId: expect.any(String),
    })
  })
})
