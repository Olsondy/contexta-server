import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { BeianFooter, LEGAL_SUBJECT_NAME } from '@/components/beian-footer'

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  usePathname: () => '/dashboard',
}))

vi.mock('@/modules/auth/service', () => ({
  getOptionalAdminSession: vi.fn(async () => null),
}))

process.env.DATABASE_URL ??= 'postgresql://contexta:contexta@127.0.0.1:5432/contexta'
process.env.BETTER_AUTH_SECRET ??= 'contexta-test-secret-at-least-32-characters'

describe('BeianFooter Component', () => {
  it('renders Variant B brand header and legal subject by default', () => {
    const html = renderToStaticMarkup(createElement(BeianFooter))

    expect(html).toContain('Edition Loom')
    expect(html).toContain('Content Operations Studio')
    expect(html).toContain(LEGAL_SUBJECT_NAME)
    expect(html).toContain('广州增城奥尔森迪网络科技工作室')
    expect(html).toContain('>粤ICP备2026122136号</a>')
    expect(html).toContain('href="https://beian.miit.gov.cn"')
  })

  it('renders official link when icpNumber is provided', () => {
    const html = renderToStaticMarkup(
      createElement(BeianFooter, { icpNumber: '粤ICP备2026091501号-1' }),
    )

    expect(html).toContain('粤ICP备2026091501号-1')
    expect(html).toContain('href="https://beian.miit.gov.cn"')
    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noreferrer"')
  })

  it('renders login page with the restrained backdrop and beian footer', async () => {
    const { default: AdminLoginPage } = await import('@/app/login/page')
    const html = renderToStaticMarkup(createElement(AdminLoginPage))

    expect(html).toContain('data-slot="loom-ambient-backdrop"')
    expect(html).toContain('data-slot="loom-ambient-glow"')
    expect(html).toContain('data-slot="loom-dot-matrix"')
    expect(html).toContain('data-slot="loom-workflow-route"')
    expect(html).toContain('data-slot="loom-workflow-pulse"')
    expect(html).toContain('data-slot="loom-workflow-node"')
    expect(html).toContain('data-slot="loom-workflow-label"')
    expect(html).toContain('pathLength="1600"')
    expect(html).toContain('01. Content Input')
    expect(html).toContain('03. Review &amp; Refine')
    expect(html).toContain('06. Delivery')
    expect(html).toContain('欢迎使用 Edition Loom 内容运营系统')
    expect(html).toContain('欢迎回来')
    expect(html).toContain('>邮箱</label>')
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>[\s\S]*?>登录<\/span><\/button>/)
    expect(html).not.toContain('管理员')
    expect(html).toContain('data-slot="beian-footer"')
    expect(html).toContain(LEGAL_SUBJECT_NAME)

    const globalStyles = readFileSync(resolve(process.cwd(), 'src/styles/globals.css'), 'utf8')
    expect(globalStyles).toContain('animation: ctxa-loom-workflow-flow 12s linear infinite')
    expect(globalStyles).toContain('@keyframes ctxa-loom-workflow-flow')
    expect(globalStyles).toContain('background-size: 24px 24px')
    expect(globalStyles).toContain(
      'animation: ctxa-loom-ambient-breathe 8s ease-in-out infinite alternate',
    )
  })
})
