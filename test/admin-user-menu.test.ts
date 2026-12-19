import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/app/dashboard/actions', () => ({
  logoutAdmin: vi.fn(async () => {
    throw new Error('logout is not invoked while rendering')
  }),
}))

vi.mock('@/components/ui/dropdown-menu', async (importOriginal) => {
  const React = await import('react')
  const actual = await importOriginal<typeof import('@/components/ui/dropdown-menu')>()

  return {
    ...actual,
    DropdownMenuContent: ({ children }: { children?: React.ReactNode }) =>
      React.createElement('div', { 'data-slot': 'forced-dropdown-menu-content' }, children),
  }
})

async function renderOpenedUserMenu(): Promise<string> {
  const [{ AdminUserMenu }, { SidebarProvider }] = await Promise.all([
    import('@/components/admin-user-menu'),
    import('@/components/ui/sidebar'),
  ])

  return renderToStaticMarkup(
    createElement(
      SidebarProvider,
      null,
      createElement(AdminUserMenu, {
        userName: '内容管理员',
        userEmail: 'admin@contexta.local',
      }),
    ),
  )
}

describe('AdminUserMenu', () => {
  it('keeps the original horizontal segmented theme switcher in the opened menu', async () => {
    const html = await renderOpenedUserMenu()

    expect(html).toContain('data-slot="theme-toggle"')
    expect(html).toContain('data-orientation="horizontal"')
    expect(html).toContain('data-slot="theme-toggle-indicator"')
    expect(html.match(/type="radio"/g)).toHaveLength(3)
    expect(html).not.toContain('data-slot="dropdown-menu-radio-item"')
  })

  it('groups the theme icon, title, and switcher in one menu row', async () => {
    const html = await renderOpenedUserMenu()
    const themeRow = html.match(
      /<div data-slot="admin-theme-menu-row"[^>]*>([\s\S]*?)<\/fieldset><\/div>/,
    )?.[1]

    expect(themeRow, 'theme controls should share one menu row').toBeDefined()
    if (!themeRow) return
    expect(themeRow).toContain('lucide-palette')
    expect(themeRow).toContain('>主题</span>')
    expect(themeRow).toContain('data-slot="theme-toggle"')
  })
})
