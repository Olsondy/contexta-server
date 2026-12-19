import { readdir, readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

describe('admin Nginx static allowlist', () => {
  it('lets both admin hosts reach every admin-facing public/ directory', async () => {
    const [nginx, entries] = await Promise.all([
      readFile(new URL('../deploy/nginx/contexta.conf', import.meta.url), 'utf8'),
      readdir(new URL('../public/', import.meta.url), { withFileTypes: true }),
    ])
    const directories = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)

    for (const host of ['admin.mycontexta.com', 'admin-staging.mycontexta.com']) {
      const start = nginx.indexOf(`server_name ${host};`)
      const block = nginx.slice(start, nginx.indexOf('\nserver {', start))
      const allowlist = block.match(/location ~ \^\/\(\?:login[^\n]*/)?.[0] ?? ''
      expect(allowlist, host).not.toBe('')
      for (const directory of directories)
        expect(allowlist, `${host} ${directory}`).toContain(`|${directory}/|`)
    }
  })
})
