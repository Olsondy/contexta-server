import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const lookupAdminObject = vi.fn()
const redirect = vi.fn((href: string) => {
  throw new Error(`redirect:${href}`)
})

vi.mock('next/navigation', () => ({ redirect: (href: string) => redirect(href) }))
vi.mock('@/modules/auth/service', () => ({
  requireAdminSession: vi.fn(async () => ({ user: { id: 'admin-1', role: 'editor' } })),
}))
vi.mock('@/modules/lookup/service', () => ({
  lookupAdminObject: (...args: unknown[]) => lookupAdminObject(...args),
}))

import AdminLookupPage from '@/app/dashboard/(protected)/lookup/page'

async function render(id?: string) {
  const page = await AdminLookupPage({ searchParams: Promise.resolve(id ? { id } : {}) })
  return renderToStaticMarkup(page)
}

describe('admin ID lookup page', () => {
  beforeEach(() => {
    lookupAdminObject.mockReset()
    redirect.mockClear()
  })

  it('opens the only object a pasted ID resolves to', async () => {
    lookupAdminObject.mockResolvedValue({
      status: 'found',
      matches: [{ kind: 'batch', label: '生成批次', href: '/dashboard/tasks?batch=b-1' }],
    })

    await expect(render(' b-1 ')).rejects.toThrow('redirect:/dashboard/tasks?batch=b-1')
    expect(lookupAdminObject).toHaveBeenCalledWith('b-1', { role: 'editor' })
  })

  it('explains an incomplete ID and an ID with nothing to open, keeping the input', async () => {
    lookupAdminObject.mockResolvedValueOnce({ status: 'invalid' })
    const invalid = await render('3319e700')
    expect(invalid).toContain('这不是一个完整的 ID')
    expect(invalid).toContain('aria-invalid="true"')
    expect(invalid).toContain('value="3319e700"')

    lookupAdminObject.mockResolvedValueOnce({ status: 'not_found' })
    const missing = await render('00000000-0000-4000-8000-000000000000')
    expect(missing).toContain('没有找到可以打开的对象')
    expect(missing).not.toContain('权限')
    expect(redirect).not.toHaveBeenCalled()
  })

  it('lets the reader choose when one ID matches several objects', async () => {
    lookupAdminObject.mockResolvedValue({
      status: 'found',
      matches: [
        {
          kind: 'turn',
          label: '对话轮次',
          href: '/dashboard/content-plans?conversationId=c&turnId=t',
        },
        { kind: 'word', label: '词条', href: '/dashboard/words/t' },
      ],
    })

    const html = await render('t')
    expect(html).toContain('这个 ID 对应多个对象')
    expect(html).toContain('href="/dashboard/words/t"')
    expect(html).toContain('对话轮次')
  })

  it('shows only the empty form before anything is searched', async () => {
    const html = await render()
    expect(lookupAdminObject).not.toHaveBeenCalled()
    expect(html).toContain('粘贴对话、任务、词条、词本、发布版本或调用的 ID')
  })
})
