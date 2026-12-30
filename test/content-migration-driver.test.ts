import { execFileSync, spawnSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { writeContentMigrationArchive } from '../scripts/content-migration/archive'
import {
  CONTENT_MIGRATION_SCHEMA_VERSION,
  writeContentMigrationManifest,
} from '../scripts/content-migration/package'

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

it
  .skipIf(process.platform === 'win32')
  .each(['valid', 'mismatched', 'missing', 'malformed archive'] as const)(
  'checks an explicit package with %s checksum input before contacting the host',
  async (condition) => {
    const root = await mkdtemp(join(tmpdir(), 'content-driver-checksum-'))
    try {
      const bin = join(root, 'bin')
      const sent = join(root, 'sent')
      await mkdir(bin)
      await mkdir(sent)
      const calls = join(root, 'calls')
      const path = join(root, 'export.ctxa')
      await writeContentMigrationManifest(root, {
        schemaVersion: CONTENT_MIGRATION_SCHEMA_VERSION,
        sourceEnvironment: 'local',
        exportedAt: new Date().toISOString(),
        words: [],
        wordbooks: [],
        wordbookWords: [],
        learningPurposes: [],
        contentThemes: [],
        contentThemeScopeRevisions: [],
        revisions: [],
      })
      const { sha256 } = await writeContentMigrationArchive(root, path)
      if (condition === 'mismatched') await writeFile(`${path}.sha256`, '0'.repeat(64))
      if (condition === 'missing' || condition === 'malformed archive')
        await unlink(`${path}.sha256`)
      if (condition === 'malformed archive') await writeFile(path, 'not a content archive')
      await writeFile(join(bin, 'ssh'), '#!/bin/bash\nprintf "%s\\n" "$*" >> "$CALLS"\n')
      await writeFile(
        join(bin, 'rsync'),
        [
          '#!/bin/bash',
          'source=""',
          'destination=""',
          'for arg in "$@"; do source="$destination"; destination="$arg"; done',
          'if [[ "$destination" == *package.ctxa.sha256 ]]; then',
          '  cp "$source" "$SENT/package.ctxa.sha256"',
          'fi',
        ].join('\n'),
      )
      await chmod(join(bin, 'ssh'), 0o755)
      await chmod(join(bin, 'rsync'), 0o755)
      const execution = spawnSync(
        process.execPath,
        [
          '--import',
          'tsx',
          resolve('scripts/content-migration/import.ts'),
          '--ssh-host',
          'contexta-test.invalid',
          '--env',
          'production',
          '--admin-email',
          'admin@example.com',
          '--package',
          path,
        ],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${bin}${delimiter}${process.env.PATH}`,
            CALLS: calls,
            SENT: sent,
          },
        },
      )
      if (condition === 'mismatched' || condition === 'malformed archive') {
        expect(execution.status).toBe(1)
        expect(execution.stderr).toContain(
          condition === 'mismatched' ? 'Local archive SHA-256 mismatch' : 'Truncated archive index',
        )
        await expect(readFile(calls)).rejects.toMatchObject({ code: 'ENOENT' })
      } else {
        expect(execution.stderr).toBe('')
        expect(execution.status).toBe(0)
        expect((await readFile(join(sent, 'package.ctxa.sha256'), 'utf8')).trim()).toBe(sha256)
      }
      if (condition === 'missing')
        await expect(readFile(`${path}.sha256`)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)
