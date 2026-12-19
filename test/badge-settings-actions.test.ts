import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  deleteBadgeDefinitionAction,
  saveBadgeDefinitionAction,
  setBadgeEnabledAction,
} from '@/app/dashboard/(protected)/settings/parameters/actions'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
  toggle: vi.fn(),
  revalidate: vi.fn(),
}))
vi.mock('@/modules/auth/service', () => ({ requireAdminPermission: mocks.auth }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }))
vi.mock('@/modules/learning-rewards/admin-badge-service', () => ({
  saveBadgeDefinition: mocks.save,
  deleteBadgeDefinition: mocks.remove,
  setBadgeEnabled: mocks.toggle,
  BadgeCatalogError: class extends Error {
    fieldErrors: Record<string, string[]> | undefined
    constructor(message: string, _code: string, fields?: Record<string, string[]>) {
      super(message)
      this.fieldErrors = fields
    }
  },
}))

function form() {
  const data = new FormData()
  data.set('name', '百词同行')
  data.set('description', '学完一百个不同单词。')
  data.set('material', 'silver')
  data.set('action', 'wordCompletion')
  data.set('threshold', '100')
  return data
}
beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ user: { id: 'operator', role: 'admin' } })
  mocks.save.mockResolvedValue(undefined)
})
describe('badge settings save boundary', () => {
  it('requires admin badge write access and passes the original upload bytes with the definition', async () => {
    const data = form()
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    data.set('image', new File([bytes], 'badge.png', { type: 'image/png' }))
    expect(await saveBadgeDefinitionAction({}, data)).toEqual({ success: '勋章已新增' })
    expect(mocks.auth).toHaveBeenCalledWith({ badgeCatalog: ['write'] })
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({ adminUserId: 'operator', role: 'admin' }),
      expect.objectContaining({
        name: '百词同行',
        description: '学完一百个不同单词。',
        material: 'silver',
        action: 'wordCompletion',
        threshold: 100,
      }),
      bytes,
    )
    expect(mocks.revalidate).toHaveBeenCalledWith('/dashboard/settings/parameters')
  })
  it('preserves restore-default choices and the badge identity for an edit', async () => {
    const data = form()
    data.set('badgeId', 'firstWordCompletion')
    data.set('resetText', 'true')
    data.set('resetImage', 'true')
    expect(await saveBadgeDefinitionAction({}, data)).toEqual({ success: '勋章定义已保存' })
    expect(mocks.save).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        badgeId: 'firstWordCompletion',
        resetText: true,
        resetImage: true,
      }),
      undefined,
    )
  })
  it('rejects an oversized file before reading or saving it', async () => {
    const data = form()
    data.set('image', new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'large.png'))
    expect(await saveBadgeDefinitionAction({}, data)).toMatchObject({
      fieldErrors: { image: [expect.stringContaining('5 MB')] },
    })
    expect(mocks.save).not.toHaveBeenCalled()
    expect(mocks.revalidate).not.toHaveBeenCalled()
  })
  it('retains field errors from image or definition validation and does not refresh failed saves', async () => {
    const { BadgeCatalogError } = await import('@/modules/learning-rewards/admin-badge-service')
    mocks.save.mockRejectedValue(
      new BadgeCatalogError('图片无效', 'INVALID_INPUT', { image: ['请选择完整的 PNG 图片。'] }),
    )
    expect(await saveBadgeDefinitionAction({}, form())).toEqual({
      error: '图片无效',
      fieldErrors: { image: ['请选择完整的 PNG 图片。'] },
    })
    expect(mocks.revalidate).not.toHaveBeenCalled()
  })
  it('does not expose unexpected infrastructure errors', async () => {
    mocks.save.mockRejectedValue(new Error('private-storage-path'))
    expect(await saveBadgeDefinitionAction({}, form())).toEqual({
      error: '保存暂时不可用，请稍后重试。',
    })
  })
  it('does not call the service when authentication fails', async () => {
    mocks.auth.mockRejectedValue(new Error('forbidden'))
    await expect(saveBadgeDefinitionAction({}, form())).rejects.toThrow('forbidden')
    expect(mocks.save).not.toHaveBeenCalled()
  })
  it('requires the same write permission for delete and availability changes and refreshes after success', async () => {
    expect(await deleteBadgeDefinitionAction('badge_example', {}, new FormData())).toEqual({
      success: '勋章已删除',
    })
    expect(await setBadgeEnabledAction('badge_example', false, {}, new FormData())).toEqual({
      success: '勋章已停用',
    })
    expect(await setBadgeEnabledAction('badge_example', true, {}, new FormData())).toEqual({
      success: '勋章已恢复',
    })
    expect(mocks.auth).toHaveBeenCalledWith({ badgeCatalog: ['write'] })
    expect(mocks.remove).toHaveBeenCalledWith(
      expect.objectContaining({ adminUserId: 'operator', role: 'admin' }),
      'badge_example',
    )
    expect(mocks.toggle).toHaveBeenCalledWith(expect.anything(), 'badge_example', false)
    expect(mocks.revalidate).toHaveBeenCalledTimes(3)
  })
  it('keeps a rejected delete visible as a domain error and never refreshes failed operations', async () => {
    const { BadgeCatalogError } = await import('@/modules/learning-rewards/admin-badge-service')
    mocks.remove.mockRejectedValueOnce(
      new BadgeCatalogError('该勋章已被获得，不能删除，可以停用', 'INVALID_INPUT'),
    )
    expect(await deleteBadgeDefinitionAction('badge_example', {}, new FormData())).toMatchObject({
      error: expect.stringContaining('不能删除'),
    })
    mocks.toggle.mockRejectedValueOnce(new Error('private connection detail'))
    expect(await setBadgeEnabledAction('badge_example', false, {}, new FormData())).toEqual({
      error: '操作暂时不可用，请稍后重试。',
    })
    expect(mocks.revalidate).not.toHaveBeenCalled()
    mocks.auth.mockRejectedValueOnce(new Error('forbidden'))
    await expect(deleteBadgeDefinitionAction('badge_example', {}, new FormData())).rejects.toThrow(
      'forbidden',
    )
    expect(mocks.remove).toHaveBeenCalledTimes(1)
  })
})
