import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ save: vi.fn(), permission: vi.fn(), revalidate: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }))
vi.mock('@/db/client', () => ({ db: {} }))
vi.mock('@/modules/auth/service', () => ({ requireAdminPermission: mocks.permission }))
vi.mock('@/modules/learning-rewards/admin-rule-service', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('@/modules/learning-rewards/admin-rule-service')>()
  return { ...original, saveXpRuleRow: mocks.save }
})

import { saveXpRuleRowAction } from '@/app/dashboard/(protected)/settings/rewards/actions'
import { RewardRuleError } from '@/modules/learning-rewards/admin-rule-service'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.permission.mockResolvedValue({ user: { id: 'admin-1', role: 'admin' } })
  mocks.save.mockResolvedValue(undefined)
})

function rowForm(questionType?: string) {
  const form = new FormData()
  if (questionType) form.set('questionType', questionType)
  form.set('mode:questionHandledFirst', 'custom')
  form.set('amount:questionHandledFirst', '0')
  form.set('mode:questionHandledRepeat', 'disabled')
  form.set('amount:questionHandledRepeat', '2')
  form.set('mode:correctAnswerBonus', 'inherit')
  return form
}

describe('row XP editor action', () => {
  it('submits all three modes in one authorized save and refreshes after success', async () => {
    expect(await saveXpRuleRowAction({}, rowForm('single-choice.v1'))).toEqual({
      success: 'XP 配置已保存',
    })
    expect(mocks.permission).toHaveBeenCalledWith({ rewardRule: ['write'] })
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith(
      {
        questionType: 'single-choice.v1',
        rules: [
          { eventCode: 'questionHandledFirst', mode: 'custom', amount: 0 },
          { eventCode: 'questionHandledRepeat', mode: 'disabled', amount: 2 },
          { eventCode: 'correctAnswerBonus', mode: 'inherit', amount: null },
        ],
      },
      expect.objectContaining({ adminUserId: 'admin-1', role: 'admin' }),
    )
    expect(mocks.revalidate).toHaveBeenCalledWith('/dashboard/settings/parameters')
  })

  it('sends a global row without a question type', async () => {
    const form = rowForm()
    form.set('mode:correctAnswerBonus', 'custom')
    form.set('amount:correctAnswerBonus', '5')
    await saveXpRuleRowAction({}, form)
    expect(mocks.save.mock.calls[0]?.[0].questionType).toBeNull()
  })

  it('preserves nested field errors and does not refresh failed saves', async () => {
    const fieldErrors = { 'rules.2.amount': ['请输入奖励数值'] }
    mocks.save.mockRejectedValue(
      new RewardRuleError('请检查题型 XP 配置', 'INVALID_INPUT', fieldErrors),
    )
    expect(await saveXpRuleRowAction({}, rowForm('true-false.v1'))).toEqual({
      error: '请检查题型 XP 配置',
      fieldErrors,
    })
    expect(mocks.revalidate).not.toHaveBeenCalled()
  })

  it('does not save when authorization fails', async () => {
    mocks.permission.mockRejectedValue(new Error('forbidden'))
    await expect(saveXpRuleRowAction({}, rowForm())).rejects.toThrow('forbidden')
    expect(mocks.save).not.toHaveBeenCalled()
  })
})
