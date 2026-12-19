import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import postgres from 'postgres'
import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  ContentMigrationError,
  migrationFailureDiagnostic,
} from '../scripts/content-migration/failure'
import { runOperations } from '../scripts/content-migration/operations'

it('preserves migration diagnostics but hides unknown Error messages', () => {
  expect(
    migrationFailureDiagnostic(new ContentMigrationError('目标环境没有管理员：admin@example.com')),
  ).toEqual({ name: 'Error', message: '目标环境没有管理员：admin@example.com' })
  expect(migrationFailureDiagnostic(new ContentMigrationError('Archive SHA-256 mismatch'))).toEqual(
    { name: 'Error', message: 'Archive SHA-256 mismatch' },
  )
  expect(migrationFailureDiagnostic(new Error('postgres://password@host/db'))).toEqual({
    name: 'Error',
  })
  expect(migrationFailureDiagnostic(new SyntaxError('private manifest text'))).toEqual({
    name: 'SyntaxError',
  })
})

it('keeps only Zod issue paths and codes, omitting values and custom messages', () => {
  const result = z
    .object({ secret: z.literal('private-expected-value') })
    .safeParse({ secret: 'private-input-value' })
  if (result.success) throw new Error('Expected validation failure')
  const diagnostic = migrationFailureDiagnostic(result.error)
  expect(diagnostic).toEqual({
    name: 'ZodError',
    issues: [{ path: ['secret'], code: 'invalid_value' }],
  })
  expect(JSON.stringify(diagnostic)).not.toContain('private')
})

it.each([false, true])(
  'whitelists PostgreSQL fields even through a Drizzle wrapper (wrapped=%s)',
  (wrapped) => {
    const driverError = Object.assign(new postgres.PostgresError('private SQL message'), {
      code: '42703',
      table_name: 'word_revisions',
      column_name: 'theme_id',
      constraint_name: 'revision_theme_fk',
      detail: 'private row data',
      query: 'private SQL',
      parameters: ['password'],
      connection: 'postgres://password@host/db',
    })
    const error = wrapped
      ? new Error('private SQL and parameters', { cause: driverError })
      : driverError
    expect(migrationFailureDiagnostic(error)).toEqual({
      name: 'PostgresError',
      code: '42703',
      table: 'word_revisions',
      column: 'theme_id',
      constraint: 'revision_theme_fk',
    })
    expect(JSON.stringify(migrationFailureDiagnostic(error))).not.toMatch(
      /private|password|postgres:\/\//,
    )
  },
)

it.each(['import', 'export'])(
  'atomically saves readable %s failures without leaking raw errors to journal',
  async (command) => {
    const directory = await mkdtemp(join(tmpdir(), 'migration-failure-test-'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(
        await runOperations([command, 'request', 'archive', directory], async () => {
          throw new ContentMigrationError('Archive SHA-256 mismatch')
        }),
      ).toBe(false)
      const path = join(directory, `${command}-failure.json`)
      expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
        command,
        diagnostic: { name: 'Error', message: 'Archive SHA-256 mismatch' },
      })
      if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o644)
      expect(await readdir(directory)).toEqual([`${command}-failure.json`])
      expect(JSON.stringify(log.mock.calls)).not.toContain('SHA-256')
    } finally {
      log.mockRestore()
      await rm(directory, { recursive: true, force: true })
    }
  },
)

it('captures request validation failures from the real entry before initializing database access', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'migration-request-failure-test-'))
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const { writeFile } = await import('node:fs/promises')
    const requestPath = join(directory, 'request.json')
    await writeFile(requestPath, JSON.stringify({ adminEmail: 'private-invalid-email' }))
    expect(await runOperations(['import', requestPath, 'unused.ctxa', directory])).toBe(false)
    expect(JSON.parse(await readFile(join(directory, 'import-failure.json'), 'utf8'))).toEqual({
      command: 'import',
      diagnostic: { name: 'ZodError', issues: [{ path: ['adminEmail'], code: 'invalid_format' }] },
    })
    expect(JSON.stringify(log.mock.calls)).not.toContain('private-invalid-email')
  } finally {
    log.mockRestore()
    await rm(directory, { recursive: true, force: true })
  }
})
