import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import postgres from 'postgres'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { readLocalDatabaseEnv, resolveMigrationDatabaseUrl } from '../scripts/db/local-database-env'

describe('local database credential isolation', () => {
  it('resolves migration credentials without injecting role passwords or replacing runtime credentials', () => {
    const directory = mkdtempSync(join(tmpdir(), 'contexta-database-env-test-'))
    const file = join(directory, 'credentials.txt')
    const migrationUrl = 'postgres://127.0.0.1/contexta_test'
    const fixturePassword = 'test-value'
    const environmentBefore = { ...process.env }
    try {
      writeFileSync(
        file,
        `MIGRATION_DATABASE_URL="${migrationUrl}"\nCONTEXTA_MIGRATOR_PASSWORD=${fixturePassword}\nDATABASE_URL=must-not-be-injected\n`,
      )
      vi.stubEnv('MIGRATION_DATABASE_URL', undefined)
      const environmentWithoutMigrationUrl = { ...process.env }
      expect(readLocalDatabaseEnv(file).CONTEXTA_MIGRATOR_PASSWORD).toBe(fixturePassword)
      expect(resolveMigrationDatabaseUrl(file)).toBe(migrationUrl)
      expect(process.env).toEqual(environmentWithoutMigrationUrl)

      vi.stubEnv('MIGRATION_DATABASE_URL', 'explicit-migration-url')
      expect(resolveMigrationDatabaseUrl(file)).toBe('explicit-migration-url')
      expect(resolveMigrationDatabaseUrl(join(directory, 'missing.txt'))).toBe(
        'explicit-migration-url',
      )

      vi.stubEnv('MIGRATION_DATABASE_URL', undefined)
      expect(readLocalDatabaseEnv(join(directory, 'missing.txt'))).toEqual({})
      expect(resolveMigrationDatabaseUrl(join(directory, 'missing.txt'))).toBeUndefined()
    } finally {
      vi.unstubAllEnvs()
      rmSync(directory, { recursive: true, force: true })
    }
    expect(process.env).toEqual(environmentBefore)
  })
})

function requireEnvironment(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for database integration tests`)
  return value
}

const host = requireEnvironment('CONTEXTA_DATABASE_HOST')
const port = requireEnvironment('CONTEXTA_DATABASE_PORT')
const database = requireEnvironment('CONTEXTA_DATABASE_NAME')
const migratorRole = requireEnvironment('CONTEXTA_MIGRATOR_ROLE')
const migratorPassword = requireEnvironment('CONTEXTA_MIGRATOR_PASSWORD')
const appRole = requireEnvironment('CONTEXTA_APP_ROLE')
const appPassword = requireEnvironment('CONTEXTA_APP_PASSWORD')
const readerRole = requireEnvironment('CONTEXTA_MCP_READER_ROLE')
const readerPassword = requireEnvironment('CONTEXTA_MCP_READER_PASSWORD')

function connectionUrl(role: string, password: string): string {
  const url = new URL('postgres://localhost')
  url.username = role
  url.password = password
  url.hostname = host
  url.port = port
  url.pathname = database
  url.searchParams.set('search_path', process.env.CONTEXTA_TEST_SCHEMA ?? 'public')
  return url.toString()
}

const migrator = postgres(connectionUrl(migratorRole, migratorPassword), { max: 1 })
const app = postgres(connectionUrl(appRole, appPassword), { max: 1 })
const reader = postgres(connectionUrl(readerRole, readerPassword), { max: 1 })

afterAll(async () => {
  await Promise.all([migrator.end(), app.end(), reader.end()])
})

describe('local PostgreSQL role separation', () => {
  it('assigns database and public schema ownership to the migrator', async () => {
    const [ownership] = await migrator<Array<{ databaseOwner: string; schemaOwner: string }>>`
      select
        pg_get_userbyid(database.datdba) as "databaseOwner",
        pg_get_userbyid(namespace.nspowner) as "schemaOwner"
      from pg_database database
      cross join pg_namespace namespace
      where database.datname = current_database()
        and namespace.nspname = ${process.env.CONTEXTA_TEST_SCHEMA ?? 'public'}
    `

    expect(ownership).toEqual({ databaseOwner: migratorRole, schemaOwner: migratorRole })
  })

  it('allows the application role to read and write migrated tables', async () => {
    const payload = { source: 'database-role-integration-test' }
    const [inserted] = await app<Array<{ id: string }>>`
      insert into background_jobs (type, payload)
      values ('integration-test', ${app.json(payload)})
      returning id
    `

    const insertedId = inserted?.id
    expect(insertedId).toBeTypeOf('string')
    if (!insertedId) throw new Error('The application role did not return an inserted job id')

    const [selected] = await app<Array<{ type: string }>>`
      select type from background_jobs where id = ${insertedId}
    `
    expect(selected?.type).toBe('integration-test')

    await app`delete from background_jobs where id = ${insertedId}`

    const [schemaAccess] = await app<Array<{ canSelect: boolean; canInsert: boolean }>>`
      select
        has_table_privilege(current_user, 'admin_users', 'select') as "canSelect",
        has_table_privilege(current_user, 'audit_logs', 'insert') as "canInsert"
    `
    expect(schemaAccess).toEqual({ canSelect: true, canInsert: true })
  })

  it('keeps audit records append-only at the database level', async () => {
    const [admin] = await app<Array<{ id: string }>>`
      select id from admin_users order by created_at limit 1
    `
    if (!admin) throw new Error('The integration database requires a bootstrap administrator')

    const [audit] = await app<Array<{ id: string }>>`
      insert into audit_logs (
        actor_admin_user_id,
        action,
        target_type,
        metadata
      )
      values (
        ${admin.id},
        'integration.audit_append_only',
        'integration_test',
        '{}'::jsonb
      )
      returning id
    `
    if (!audit) throw new Error('The audit insert did not return an id')

    await expect(
      app`update audit_logs set action = 'mutated' where id = ${audit.id}`,
    ).rejects.toMatchObject({ code: '55000' })
    await expect(app`delete from audit_logs where id = ${audit.id}`).rejects.toMatchObject({
      code: '55000',
    })
  })

  it('keeps administrator and content constraints enforceable', async () => {
    await expect(
      app`
        insert into admin_users (id, name, email, role)
        values ('invalid-role-test', 'Invalid Role', 'invalid-role@contexta.local', 'owner')
      `,
    ).rejects.toMatchObject({ code: '22P02' })

    await expect(
      app`
        insert into word_revisions (
          word_id,
          purpose_id,
          theme_id,
          theme_scope_revision_id,
          revision_number,
          created_by_admin_user_id
        )
        values (
          '00000000-0000-0000-0000-000000000000',
          '00000000-0000-0000-0000-000000000000',
          '00000000-0000-0000-0000-000000000000',
          '00000000-0000-0000-0000-000000000000',
          0,
          'missing-admin'
        )
      `,
    ).rejects.toSatisfy((error: unknown) => {
      if (!error || typeof error !== 'object' || !('code' in error)) return false
      return error.code === '23514' || error.code === '23503'
    })
  })

  it('does not allow the application role to create schema objects', async () => {
    await expect(app`create table app_must_not_create_tables (id integer)`).rejects.toMatchObject({
      code: '42501',
    })
  })

  it('keeps the MCP reader role read-only at the database level', async () => {
    const [setting] = await reader<Array<{ readOnly: string }>>`
      select current_setting('default_transaction_read_only') as "readOnly"
    `
    expect(setting?.readOnly).toBe('on')

    const [count] = await reader<Array<{ count: string }>>`
      select count(*)::text as count from background_jobs
    `
    expect(Number(count?.count)).toBeGreaterThanOrEqual(0)

    await expect(
      reader`
        insert into background_jobs (type, payload)
        values ('reader-must-not-write', '{}'::jsonb)
      `,
    ).rejects.toMatchObject({ code: '25006' })
  })
})
