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

it('exposes only the signed transfer prefix on admin hosts and drops admin credentials', async () => {
  const nginx = await readFile(new URL('../deploy/nginx/contexta.conf', import.meta.url), 'utf8')
  const hosts = new Map(
    nginx.split('\nserver {').flatMap((block) => {
      const name = /^ {4}server_name ([\w.-]+);$/mu.exec(block)?.[1]
      return name ? [[name, block] as const] : []
    }),
  )
  const prefix = 'location ^~ /api/content-transfer/ {'
  expect(nginx.split(prefix)).toHaveLength(3)
  for (const [host, upstream] of [
    ['admin.mycontexta.com', 'production'],
    ['admin-staging.mycontexta.com', 'staging'],
  ] as const) {
    const block = hosts.get(host) ?? ''
    expect(block).toContain(prefix)
    const route = block.slice(block.indexOf(prefix)).split('\n    }')[0]
    expect(route).toContain(`proxy_pass http://contexta_${upstream};`)
    expect(route).toContain('access_log off;')
    expect(route).toContain('client_max_body_size 4k;')
    expect(route).toContain('limit_req zone=contexta_api')
    expect(route).toContain('proxy_set_header Authorization "";')
    expect(route).toContain('proxy_set_header Cookie "";')
    if (upstream === 'staging') expect(route).toContain('auth_basic off;')
  }
})
