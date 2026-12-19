import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { FramePanel } from '@/components/ui/frame'

describe('Admin UI rendering', () => {
  it('renders static frame panels without elevation', () => {
    const html = renderToStaticMarkup(createElement(FramePanel, null, 'Content'))

    expect(html).not.toContain('shadow')
    expect(html).toContain('border')
  })

  it('presents Admin as a neutral content-operations interface', async () => {
    process.env.DATABASE_URL ??= 'postgresql://contexta:contexta@127.0.0.1:5432/contexta'
    process.env.BETTER_AUTH_SECRET ??= 'contexta-test-secret-at-least-32-characters'
    const { default: AdminLoginPage } = await import('@/app/login/page')

    const loginHtml = renderToStaticMarkup(createElement(AdminLoginPage))

    expect(loginHtml).toContain('欢迎使用 Edition Loom 内容运营系统')
    expect(loginHtml).toContain('欢迎回来')
    expect(loginHtml).not.toContain('管理员')
    expect(loginHtml).not.toContain('可追溯的桌面')
  }, 15000)
})
