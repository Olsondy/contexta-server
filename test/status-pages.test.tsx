import { readFile } from 'node:fs/promises'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import NotFound from '@/app/not-found'

const hostPage = (code: number) =>
  readFile(new URL(`../deploy/nginx/${code}.html`, import.meta.url), 'utf8')

describe('browser status pages', () => {
  it('offers the same recovery message for application and Nginx 404s', async () => {
    const app = renderToStaticMarkup(<NotFound />)
    const nginx = await hostPage(404)
    for (const page of [app, nginx]) {
      expect(page).toContain('这页暂时找不到了。')
      expect(page).toMatch(/href="\/"/)
      expect(page).toContain('返回首页')
    }
  })

  it('keeps the Nginx maintenance page self-contained and retryable', async () => {
    const page = await hostPage(503)
    expect(page).toContain('我们正在整理一下。')
    expect(page).toContain('重新尝试')
    expect(page).toMatch(/href=""/)
    expect(page).toContain('data:image/png;base64,')
    expect(page).not.toMatch(/<(?:script|link)\b/i)
    expect(
      JSON.parse(
        await readFile(new URL('../deploy/nginx/maintenance.json', import.meta.url), 'utf8'),
      ),
    ).toEqual({ error: 'SERVICE_MAINTENANCE' })
  })
})
