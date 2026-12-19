import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { expect, it } from 'vitest'

it.skipIf(process.platform === 'win32')(
  'promotes on the host without transferring archive or reading credentials, then retrieves a report',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'content-driver-test-'))
    try {
      const bin = join(root, 'bin')
      await mkdir(bin)
      const calls = join(root, 'calls')
      await writeFile(
        join(bin, 'ssh'),
        '#!/bin/bash\nprintf "%s\\n" "$*" >> "$CALLS"\nif [[ "$*" == *report* ]]; then echo \'{"revisions":{"inserted":2}}\'; fi\n',
      )
      await chmod(join(bin, 'ssh'), 0o755)
      await writeFile(join(bin, 'rsync'), '#!/bin/bash\nprintf "rsync %s\\n" "$*" >> "$CALLS"\n')
      await chmod(join(bin, 'rsync'), 0o755)
      const env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, CALLS: calls }
      const args = [
        '--import',
        'tsx',
        resolve('scripts/content-migration/import.ts'),
        '--ssh-host',
        'contexta-test.invalid',
      ]
      const result = execFileSync(
        process.execPath,
        [
          ...args,
          '--env',
          'production',
          '--source-env',
          'staging',
          '--admin-email',
          'admin@example.com',
          '--dry-run',
          '--status',
          'approved',
        ],
        { env, encoding: 'utf8' },
      )
      const { jobId } = JSON.parse(result.trim())
      const log = await readFile(calls, 'utf8')
      expect(log).toContain('contexta-test.invalid')
      expect(log).toContain("'prepare' 'production'")
      expect(log).toContain(`'start' 'production' '${jobId}' 'promote'`)
      expect(log).toContain('rsync --partial')
      expect(log).not.toContain('package.ctxa')
      expect(log).not.toContain('runtime.env')
      expect(log).not.toContain(' -L ')
      const out = join(root, 'report.json')
      execFileSync(
        process.execPath,
        [...args, '--env', 'production', '--job', jobId, '--action', 'report', '--out', out],
        { env },
      )
      expect(JSON.parse(await readFile(out, 'utf8'))).toEqual({ revisions: { inserted: 2 } })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)
