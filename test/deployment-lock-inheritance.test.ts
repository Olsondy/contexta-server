import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

const scripts = [
  'deploy-environment',
  'rollback-environment',
  'build-release',
  'prune-application-images',
  'run-learner-identity-maintenance',
  'run-content-migration',
]
const read = async (name: string) =>
  (await readFile(new URL(`../scripts/deploy/${name}.sh`, import.meta.url), 'utf8')).replaceAll(
    '\r\n',
    '\n',
  )

it.each(scripts)('%s routes every Podman call through the fd-closing boundary', async (name) => {
  const script = await read(name)
  expect(script).toMatch(/podman\(\) \{\n {2}command podman "\$@" (?:8>&- )?9>&-\n\}/)
  // There must be exactly one external invocation, in the boundary function. Calls elsewhere
  // (including cleanup and command substitutions) must resolve to that function.
  expect(script.match(/command podman/g)).toHaveLength(1)
})

it('closes both descriptors at the detached systemd launch boundary', async () => {
  const script = await read('run-content-migration')
  expect(script.match(/systemd-run --user[\s\S]*?; then/)?.[0]).toMatch(/8>&- 9>&-; then$/)
})

it.skipIf(process.platform !== 'linux').each(scripts)(
  '%s keeps the parent lock while Podman and detached descendants cannot inherit it',
  async (name) => {
    const root = await mkdtemp(join(tmpdir(), 'deployment-lock-test-'))
    try {
      const bin = join(root, 'bin')
      await mkdir(bin)
      const fake = join(bin, 'podman')
      await writeFile(
        fake,
        `#!/usr/bin/env bash
set -euo pipefail
[[ ! -e /proc/self/fd/9 ]]
[[ ! -e /proc/self/fd/8 ]]
# A separate open description cannot acquire the parent's lock while this child runs.
if flock --exclusive --nonblock "$LOCK_PATH" true; then exit 91; fi
# Model a long-lived conmon/rootlessport. It must never own either descriptor.
(bash -c '[[ ! -e /proc/self/fd/9 && ! -e /proc/self/fd/8 ]]' && touch "$DESCENDANT_OK") &
wait
`,
      )
      await chmod(fake, 0o755)
      const script = await read(name)
      const boundary = script.match(/podman\(\) \{[\s\S]*?\n\}/)?.[0]
      expect(boundary).toBeDefined()
      const harness = join(root, 'probe.sh')
      await writeFile(
        harness,
        `set -euo pipefail
${boundary}
exec 9>"$LOCK_PATH"
flock --exclusive --nonblock 9
${name === 'run-content-migration' ? 'exec 8>"$START_PATH"\nflock --nonblock 8' : ''}
podman compose up -d
# Closing child descriptors must not release the parent's open description.
if flock --exclusive --nonblock "$LOCK_PATH" true; then exit 92; fi
`,
      )
      const exec = promisify(execFile)
      const env = {
        ...process.env,
        PATH: `${bin}${delimiter}${process.env.PATH}`,
        LOCK_PATH: join(root, 'deployment.lock'),
        START_PATH: join(root, 'start.lock'),
        DESCENDANT_OK: join(root, 'descendant-ok'),
      }
      await exec('bash', [harness], { env })
      expect(await readFile(env.DESCENDANT_OK, 'utf8')).toBe('')
      // Once the parent has exited, neither fake Podman nor its child retains the lock.
      await exec('flock', ['--exclusive', '--nonblock', env.LOCK_PATH, 'true'])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)

it.skipIf(process.platform !== 'linux')(
  'closes both start.lock and deployment.lock before systemd-run',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'deployment-start-lock-test-'))
    try {
      const script = await read('run-content-migration')
      const invocation = script
        .match(/systemd-run --user[\s\S]*?; then/)?.[0]
        .replace(/; then$/, '')
      expect(invocation).toBeDefined()
      const fake = join(root, 'systemd-run')
      await writeFile(
        fake,
        '#!/usr/bin/env bash\nset -eu\n[[ ! -e /proc/self/fd/8 && ! -e /proc/self/fd/9 ]]\nif flock --nonblock "$START_PATH" true; then exit 93; fi\n',
      )
      await chmod(fake, 0o755)
      const harness = join(root, 'probe.sh')
      await writeFile(
        harness,
        `set -euo pipefail
exec 8>"$START_PATH"
exec 9>"$LOCK_PATH"
flock --nonblock 8
flock --nonblock 9
unit=test DEPLOY_ROOT=/unused environment=staging job=test mode=import
${invocation}
if flock --nonblock "$START_PATH" true; then exit 94; fi
`,
      )
      const exec = promisify(execFile)
      const env = {
        ...process.env,
        PATH: `${root}${delimiter}${process.env.PATH}`,
        START_PATH: join(root, 'start.lock'),
        LOCK_PATH: join(root, 'deployment.lock'),
      }
      await exec('bash', [harness], { env })
      await exec('flock', ['--nonblock', env.START_PATH, 'true'])
      await exec('flock', ['--nonblock', env.LOCK_PATH, 'true'])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)
