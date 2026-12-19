import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'

const directories: string[] = []
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'content-deploy-test-'))
  directories.push(root)
  const bin = join(root, 'bin')
  await mkdir(bin)
  await mkdir(join(root, 'state'))
  const log = join(root, 'calls')
  const scripts: Record<string, string> = {
    id: '#!/bin/bash\nif [[ "$1" == -un ]]; then echo contexta; else echo 1000; fi\n',
    podman: '#!/bin/bash\nprintf "podman %s\\n" "$*" >> "$CALLS"\n',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: Bash parameter expansion
    flock: '#!/bin/bash\nprintf "flock %s\\n" "$*" >> "$CALLS"\nexit "${LOCK_RESULT:-0}"\n',
    'systemd-run': '#!/bin/bash\nprintf "systemd-run %s\\n" "$*" >> "$CALLS"\n',
    systemctl: '#!/bin/bash\nexit 1\n',
    sha256sum: '#!/bin/bash\nshasum -a 256 "$@"\n',
  }
  for (const [name, script] of Object.entries(scripts)) {
    await writeFile(join(bin, name), script)
    await chmod(join(bin, name), 0o755)
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    CONTEXTA_STATE_ROOT: root,
    CALLS: log,
  }
  const job = '12345678-1234-1234-1234-123456789abc'
  const run = (...args: string[]) =>
    execFileSync(
      'bash',
      [resolve('scripts/deploy/run-content-migration.sh'), ...args, 'staging', job],
      { env, encoding: 'utf8', stdio: 'pipe' },
    )
  run('prepare')
  const incoming = join(root, 'incoming/staging', job)
  await writeFile(join(incoming, 'request.json'), '{}')
  await writeFile(join(incoming, 'package.ctxa'), 'test')
  await writeFile(
    join(incoming, 'package.ctxa.sha256'),
    '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
  )
  return { root, run, env, log, incoming }
}
it.skipIf(process.platform === 'win32')(
  'verifies upload before detached systemd launch and returns persistent status after disconnect',
  async () => {
    const { run, incoming, log } = await fixture()
    run('start')
    expect(JSON.parse(await readFile(join(incoming, 'status.json'), 'utf8')).state).toBe('queued')
    expect(await readFile(log, 'utf8')).toContain(
      'systemd-run --user --unit contexta-content-staging-',
    )
    expect(await readFile(log, 'utf8')).toContain('--collect --property=Type=exec')
    expect(JSON.parse(run('status')).state).toBe('interrupted')
    expect(() => run('start')).toThrow()
  },
)
it.skipIf(process.platform === 'win32')(
  'refuses checksum mismatch before launching systemd',
  async () => {
    const { run, incoming, log } = await fixture()
    await writeFile(join(incoming, 'package.ctxa'), 'corrupt')
    expect(() => run('start')).toThrow()
    expect(await readFile(log, 'utf8')).not.toContain('systemd-run')
  },
)
it.skipIf(process.platform === 'win32')(
  'keeps maintenance nonblocking shared locking and records failure without running a container',
  async () => {
    const { run, env, log, incoming } = await fixture()
    env.LOCK_RESULT = '1'
    expect(() => run('run')).toThrow()
    expect(await readFile(log, 'utf8')).toContain('flock --shared --nonblock 9')
    expect(await readFile(log, 'utf8')).not.toContain('compose')
    expect(JSON.parse(await readFile(join(incoming, 'status.json'), 'utf8')).state).toBe('failed')
    expect(JSON.parse(run('report')).state).toBe('failed')
  },
)

it.skipIf(process.platform === 'win32')(
  'returns import failures before staging export failures and status, while success reports remain preferred',
  async () => {
    const { root, env } = await fixture()
    const job = '12345678-1234-1234-1234-123456789abc'
    const output = join(root, 'production/content-migration', job)
    const incoming = join(root, 'incoming/production', job)
    const staging = join(root, 'staging/content-migration', job)
    await Promise.all([output, incoming, staging].map((path) => mkdir(path, { recursive: true })))
    await writeFile(join(incoming, 'status.json'), '{"state":"failed"}')
    const report = () =>
      JSON.parse(
        execFileSync(
          'bash',
          [resolve('scripts/deploy/run-content-migration.sh'), 'report', 'production', job],
          { env, encoding: 'utf8' },
        ),
      )
    expect(report()).toEqual({ state: 'failed' })
    await writeFile(
      join(staging, 'export-failure.json'),
      '{"command":"export","diagnostic":{"name":"Error","message":"找不到词本"}}',
    )
    expect(report()).toMatchObject({ command: 'export', diagnostic: { message: '找不到词本' } })
    await writeFile(join(output, 'import-failure.json'), '{"command":"import"}')
    expect(report()).toEqual({ command: 'import' })
    await writeFile(join(output, 'import-report.json'), '{"revisions":{"inserted":1}}')
    expect(report()).toEqual({ revisions: { inserted: 1 } })
  },
)
