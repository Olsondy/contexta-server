import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it, vi } from 'vitest'
import { runLearnerIdentityMaintenance } from '../scripts/learner-identity/maintenance'

describe('learner identity maintenance entry', () => {
  it('isolates task failures, omits raw errors and permits the next invocation', async () => {
    const service = {
      finalizeDueClosures: vi
        .fn()
        .mockRejectedValueOnce(new Error('postgres://secret@host/db provider-subject token'))
        .mockResolvedValueOnce({ completed: 2, deferred: 1 })
        .mockResolvedValueOnce({ completed: 1, deferred: 0 }),
      pruneExpiredLearnerIdentityRecords: vi.fn().mockResolvedValue(3),
    }
    const report = vi.fn()
    const dependencies = { createService: () => service, report }
    expect(await runLearnerIdentityMaintenance(['finalize-closures'], dependencies)).toBe(1)
    expect(await runLearnerIdentityMaintenance(['finalize-closures'], dependencies)).toBe(1)
    expect(await runLearnerIdentityMaintenance(['finalize-closures'], dependencies)).toBe(0)
    expect(await runLearnerIdentityMaintenance(['prune-records'], dependencies)).toBe(0)
    expect(service.finalizeDueClosures.mock.calls).toEqual([[], [], []])
    expect(service.pruneExpiredLearnerIdentityRecords.mock.calls).toEqual([[]])
    expect(report.mock.calls.map(([event]) => event.event)).toEqual([
      'started',
      'failed',
      'started',
      'finished',
      'started',
      'finished',
      'started',
      'finished',
    ])
    expect(report.mock.calls[3]?.[0]).toMatchObject({
      completed: 2,
      deferred: 1,
      outcome: 'deferred',
    })
    expect(report.mock.calls[7]?.[0]).toMatchObject({ deleted: 3, outcome: 'succeeded' })
    expect(JSON.stringify(report.mock.calls)).not.toMatch(/secret|provider-subject|token/)
    expect(new Set(report.mock.calls.map(([event]) => event.runId)).size).toBe(4)
  })

  it('rejects unsupported commands and retention/batch overrides before creating a service', async () => {
    const createService = vi.fn()
    const report = vi.fn()
    for (const args of [
      [],
      ['wrong'],
      ['prune-records', '2099-01-01'],
      ['finalize-closures', '100'],
    ]) {
      expect(await runLearnerIdentityMaintenance(args, { createService, report })).toBe(1)
    }
    expect(createService).not.toHaveBeenCalled()
  })

  it('logs service initialization failures without disclosing configuration', async () => {
    const report = vi.fn()
    expect(
      await runLearnerIdentityMaintenance(['prune-records'], {
        createService() {
          throw new Error('DATABASE_URL=postgres://password@host/db')
        },
        report,
      }),
    ).toBe(1)
    expect(report.mock.calls[1]?.[0]).toMatchObject({
      event: 'failed',
      failureCode: 'MAINTENANCE_FAILED',
    })
    expect(JSON.stringify(report.mock.calls)).not.toContain('password')
  })
})

describe('learner maintenance deployment wiring', () => {
  const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), 'utf8')

  it('uses each environment runtime and release without migration credentials', async () => {
    for (const environment of ['staging', 'production']) {
      const compose = await read(`deploy/compose/${environment}.yml`)
      const operation = compose.split('  learner-identity-ops:')[1]?.split('\nnetworks:')[0]
      expect(operation).toContain('<<: *contexta-app')
      expect(operation).toContain('profiles: [operations]')
      expect(operation).toContain('DATABASE_MAX_CONNECTIONS: 1')
      expect(operation).toContain('dist/ops/learner-identity/maintenance.js')
      expect(operation).not.toMatch(/migration.env|migrator/)
      expect(compose.split('\nservices:')[0]).toContain(`/etc/contexta/${environment}/runtime.env`)
    }
    const runner = await read('scripts/deploy/run-learner-identity-maintenance.sh')
    expect(runner).toContain('release_env="/etc/contexta/$environment/release.env"')
    expect(runner).toContain('flock --shared --nonblock 9')
    expect(runner).toContain('--rm --no-deps --name "$container_name" learner-identity-ops')
    const install = await read('scripts/deploy/install-host-files.sh')
    for (const task of ['closures', 'retention']) {
      expect(install).toContain(`contexta-learner-${task}@.{service,timer}`)
      const timer = await read(`deploy/systemd/contexta-learner-${task}@.timer`)
      expect(timer).toContain('Persistent=true')
      expect(timer).toContain(`Unit=contexta-learner-${task}@%i.service`)
      expect(timer).toContain('WantedBy=timers.target')
    }
  })

  it.skipIf(process.platform === 'win32')(
    'rejects invalid shell arguments before calling Podman',
    async () => {
      const exec = promisify(execFile)
      await expect(
        exec('bash', [
          'scripts/deploy/run-learner-identity-maintenance.sh',
          'local',
          'prune-records',
        ]),
      ).rejects.toMatchObject({ code: 2 })
    },
  )

  it.skipIf(process.platform === 'win32')(
    'cleans up its container on failure and permits a subsequent environment invocation',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'contexta-identity-schedule-'))
      try {
        await mkdir(join(root, 'state'))
        await mkdir(join(root, 'bin'))
        for (const environment of ['staging', 'production']) {
          await mkdir(join(root, environment))
          await writeFile(join(root, environment, 'release.env'), 'CONTEXTA_APPLICATION_IMAGE=test')
        }
        const binaries = {
          id: '#!/bin/sh\nprintf "contexta\\n"\n',
          flock: '#!/bin/sh\nexit 0\n',
          podman: `#!/bin/sh
printf '%s\\n' "$*" >> "$PROBE_LOG"
if [ "$1" = compose ]; then exit "\${PROBE_EXIT:-0}"; fi
exit 0
`,
        }
        for (const [name, contents] of Object.entries(binaries)) {
          const path = join(root, 'bin', name)
          await writeFile(path, contents)
          await chmod(path, 0o755)
        }
        // Redirect only the host configuration path; execute the real runner body.
        const runner = (await read('scripts/deploy/run-learner-identity-maintenance.sh')).replace(
          '/etc/contexta/',
          `${root}/`,
        )
        const path = join(root, 'runner.sh')
        await writeFile(path, runner)
        const exec = promisify(execFile)
        const env = {
          ...process.env,
          PATH: `${join(root, 'bin')}${delimiter}${process.env.PATH}`,
          CONTEXTA_STATE_ROOT: root,
          CONTEXTA_DEPLOY_ROOT: '/test/deploy',
          PROBE_LOG: join(root, 'commands'),
        }
        await expect(
          exec('bash', [path, 'staging', 'finalize-closures'], {
            env: { ...env, PROBE_EXIT: '1' },
          }),
        ).rejects.toMatchObject({ code: 1 })
        await exec('bash', [path, 'production', 'prune-records'], { env })
        const commands = (await readFile(env.PROBE_LOG, 'utf8')).trim().split('\n')
        expect(commands).toHaveLength(4)
        expect(commands[0]).toContain(`--env-file ${root}/staging/release.env`)
        expect(commands[0]).toContain('/test/deploy/compose/staging.yml')
        expect(commands[0]).toContain('maintenance.js finalize-closures')
        expect(commands[1]).toMatch(
          /^rm --force --ignore contexta-staging-learner-finalize-closures-/,
        )
        expect(commands[2]).toContain(`--env-file ${root}/production/release.env`)
        expect(commands[2]).toContain('maintenance.js prune-records')
        expect(commands[3]).toMatch(
          /^rm --force --ignore contexta-production-learner-prune-records-/,
        )
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    },
  )
})
