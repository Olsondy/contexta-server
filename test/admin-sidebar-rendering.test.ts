import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  usePathname: () => '/dashboard',
  useRouter: () => ({ push: vi.fn() }),
}))

vi.mock('@/modules/auth/service', () => ({
  getOptionalAdminSession: vi.fn(async () => ({
    user: {
      id: 'admin-test-id',
      name: '内容管理员',
      email: 'admin@contexta.local',
      role: 'admin',
    },
    session: {
      id: 'session-test-id',
      expiresAt: new Date('2027-01-01T00:00:00.000Z'),
    },
  })),
}))

vi.mock('@/modules/content/service', () => ({
  countReviewQueue: vi.fn(async () => 3),
}))

async function renderAdminLayout(): Promise<string> {
  process.env.DATABASE_URL ??= 'postgresql://contexta:contexta@127.0.0.1:5432/contexta'
  process.env.BETTER_AUTH_SECRET ??= 'contexta-test-secret-at-least-32-characters'
  const { default: ProtectedAdminLayout } = await import('@/app/dashboard/(protected)/layout')
  const layout = await ProtectedAdminLayout({ children: createElement('main', null, 'Content') })

  return renderToStaticMarkup(layout)
}

async function renderAdminLogin(): Promise<string> {
  const { default: AdminLoginPage } = await import('@/app/login/page')

  return renderToStaticMarkup(createElement(AdminLoginPage))
}

async function renderNavigation(
  role: 'editor' | 'publisher' | 'admin',
  pendingReviewCount = 0,
): Promise<string> {
  const [{ AdminNavigation }, { SidebarProvider }] = await Promise.all([
    import('@/components/admin-navigation'),
    import('@/components/ui/sidebar'),
  ])
  return renderToStaticMarkup(
    createElement(
      SidebarProvider,
      null,
      createElement(AdminNavigation, { role, pendingReviewCount }),
    ),
  )
}

describe('Admin sidebar rendering', () => {
  it('uses the compact desktop sidebar width', async () => {
    const html = await renderAdminLayout()

    expect(html).toContain('--sidebar-width:14rem')
  })

  it('keeps content management and operations navigation structured without a questions root entry', async () => {
    const html = await renderAdminLayout()

    expect(html).toContain('运营概览')
    expect(html).toContain('>资产<')
    expect(html).toContain('内容管理')
    expect(html).toContain('词本')
    expect(html).toContain('用途主题')
    expect(html).toContain('>创作<')
    expect(html).not.toContain('内容运营')
    expect(html).toContain('href="/dashboard/content-plans"')
    expect(html).toContain('内容助手')
    expect(html).toContain('href="/dashboard/tasks"')
    expect(html).toContain('任务中心')
    expect(html).not.toContain('href="/dashboard/review"')
    expect(html).not.toContain('href="/dashboard/releases"')
    expect(html).not.toContain('href="/dashboard/generation-schemes"')
    expect(html).not.toContain('href="/dashboard/questions"')
  })

  it('keeps operations visible while restricting system settings by role', async () => {
    const [editorHtml, publisherHtml, adminHtml] = await Promise.all([
      renderNavigation('editor'),
      renderNavigation('publisher'),
      renderNavigation('admin'),
    ])

    for (const html of [editorHtml, publisherHtml, adminHtml]) {
      expect(html).toContain('href="/dashboard/content-plans"')
      expect(html).toContain('href="/dashboard/tasks"')
    }
    expect(editorHtml).toContain('href="/dashboard/settings/agent"')
    expect(editorHtml).not.toContain('href="/dashboard/settings/generation"')
    expect(publisherHtml).toContain('href="/dashboard/settings/agent"')
    expect(adminHtml).toContain('href="/dashboard/settings/generation"')
    expect(`${editorHtml}${publisherHtml}${adminHtml}`).not.toContain(
      'href="/dashboard/generation-schemes"',
    )
    expect(`${editorHtml}${publisherHtml}${adminHtml}`).not.toContain(
      'href="/dashboard/agent-workbench"',
    )
  })

  it('shows learner account support only to administrators', async () => {
    const [editorHtml, publisherHtml, adminHtml] = await Promise.all([
      renderNavigation('editor'),
      renderNavigation('publisher'),
      renderNavigation('admin'),
    ])

    expect(editorHtml).not.toContain('href="/dashboard/learners"')
    expect(publisherHtml).not.toContain('href="/dashboard/learners"')
    expect(adminHtml).toContain('>账户<')
    expect(adminHtml).toContain('href="/dashboard/learners"')
  })

  it('shows the user name and email in one compact menu trigger', async () => {
    const html = await renderAdminLayout()

    expect(html).toContain('data-slot="admin-user-menu-trigger"')
    expect(html).toContain('data-slot="avatar-fallback"')
    expect(html).toContain('内容管理员')
    expect(html).toContain('admin@contexta.local')
    expect(html).not.toContain(' · admin')
    expect(html).not.toContain('data-slot="theme-toggle-label"')
  })

  it('keeps the brand silhouette on a transparent surface across the product', async () => {
    const [layoutHtml, loginHtml] = await Promise.all([renderAdminLayout(), renderAdminLogin()])
    const containerClasses = [
      layoutHtml.match(/<span data-slot="admin-brand-mark" class="([^"]*)">/)?.[1],
      loginHtml.match(/<span data-slot="admin-brand-mark" class="([^"]*)">/)?.[1],
    ]

    for (const containerClass of containerClasses) {
      expect(containerClass, 'the rendered brand container should be identifiable').toBeDefined()
      expect(containerClass).not.toContain('bg-accent-muted')
      expect(containerClass).not.toContain('bg-foreground')
      expect(containerClass).not.toContain('text-background')
    }
  })

  it('uses the Edition Loom identity across product surfaces', async () => {
    const [layoutHtml, loginHtml] = await Promise.all([renderAdminLayout(), renderAdminLogin()])

    for (const html of [layoutHtml, loginHtml]) {
      expect(html).toContain('Edition Loom')
      expect(html).toContain('Content Operations Studio')
    }
  })

  it('uses the template brand proportions across admin surfaces', async () => {
    const [layoutHtml, loginHtml] = await Promise.all([renderAdminLayout(), renderAdminLogin()])
    const adminBrandMarkPattern =
      /<span data-slot="admin-brand-mark" class="([^"]*)"><span aria-hidden="true" class="([^"]*)"/
    const layoutBrandMark = layoutHtml.match(adminBrandMarkPattern)
    const loginBrandMark = loginHtml.match(adminBrandMarkPattern)

    expect(layoutBrandMark?.[1]).toContain('size-8')
    expect(layoutBrandMark?.[2]).toContain('size-8')
    expect(loginBrandMark?.[1]).toContain('size-8')
    expect(loginBrandMark?.[2]).toContain('size-8')
    expect(loginHtml).toContain('mb-8 flex items-center gap-2')
    expect(loginHtml).toContain('font-brand text-lg leading-tight font-bold')
  })

  it('keeps the generated mark decorative alongside the accessible brand name', async () => {
    const html = await renderAdminLogin()
    const brandMark = html.match(
      /<span data-slot="admin-brand-mark"[^>]*>(<span[^>]*>[\s\S]*?<\/span>)/,
    )?.[1]

    expect(brandMark, 'the rendered brand mark should be identifiable').toBeDefined()
    expect(brandMark).toContain('aria-hidden="true"')
    expect(brandMark).toContain('edition-loom-mark')
    expect(html).toContain('Edition Loom')
  })
})

describe('Admin sidebar destinations', () => {
  it('renders exactly the shared top-level destinations the role may open', async () => {
    const { adminSidebarDestinations } = await import('@/components/admin-destinations')
    for (const role of ['editor', 'publisher', 'admin'] as const) {
      const html = await renderNavigation(role)
      const rendered = [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1])
      expect(rendered).toEqual(adminSidebarDestinations(role).map((item) => item.href))
    }
  })

  it('shows the pending review count beside word management only when there is work', async () => {
    const withWork = await renderNavigation('editor', 3)
    expect(withWork).toContain('data-slot="sidebar-menu-badge"')
    expect(withWork).toContain('审核队列中有 3 个版本')
    const overHundred = await renderNavigation('editor', 120)
    expect(overHundred).toContain('>120<')
    expect(overHundred).not.toContain('99+')
    const thousands = await renderNavigation('editor', 1234)
    expect(thousands).toContain('>1.2k<')
    expect(thousands).toContain('审核队列中有 1234 个版本')
    expect(await renderNavigation('editor')).not.toContain('data-slot="sidebar-menu-badge"')
  })

  it('opens the command panel from the header instead of submitting to the lookup page', async () => {
    const html = await renderAdminLayout()

    expect(html).toContain('搜索页面或粘贴 ID')
    expect(html).toContain('aria-haspopup="dialog"')
    expect(html).not.toContain('action="/dashboard/lookup"')
  })
})
