import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import { afterAll, expect } from 'vitest'

// The theme lifecycle suite owns its own double-migration baseline harness.
if (!expect.getState().testPath?.endsWith('/content-theme.integration.test.ts')) {
  if (process.env.CONTEXTA_DATABASE_NAME !== 'contexta_test') {
    throw new Error('Isolated integration fixtures require contexta_test')
  }
  const namespace = `integration_${randomUUID().replaceAll('-', '')}`
  process.env.CONTEXTA_TEST_SCHEMA = namespace
  const url = new URL(process.env.DATABASE_URL ?? '')
  url.username = process.env.CONTEXTA_MIGRATOR_ROLE ?? ''
  url.password = process.env.CONTEXTA_MIGRATOR_PASSWORD ?? ''
  const migrator = postgres(url.toString(), { max: 1, prepare: false, onnotice: () => {} })
  const temporary = await mkdtemp(join(tmpdir(), 'contexta-integration-baseline-'))
  try {
    await migrator.unsafe(`create schema "${namespace}"`)
    await migrator.unsafe(`set search_path = "${namespace}"`)
    await mkdir(join(temporary, 'meta'))
    await writeFile(
      join(temporary, 'meta/_journal.json'),
      await readFile('drizzle/meta/_journal.json'),
    )
    for (const file of (await readdir('drizzle')).filter((file) => file.endsWith('.sql'))) {
      const baseline = await readFile(join('drizzle', file), 'utf8')
      await writeFile(
        join(temporary, file),
        baseline.replaceAll('"public"', `"${namespace}"`).replaceAll('public.', `${namespace}.`),
      )
    }
    await migrate(drizzle(migrator), { migrationsFolder: temporary, migrationsSchema: namespace })
    await migrator`insert into business_calendar_state(id,time_zone) values (1,'Asia/Shanghai')`
    const appRole = process.env.CONTEXTA_APP_ROLE ?? ''
    const readerRole = process.env.CONTEXTA_MCP_READER_ROLE ?? ''
    await migrator.unsafe(`grant usage on schema "${namespace}" to "${appRole}", "${readerRole}"`)
    await migrator.unsafe(
      `grant select, insert, update, delete on all tables in schema "${namespace}" to "${appRole}"`,
    )
    await migrator.unsafe(`grant select on all tables in schema "${namespace}" to "${readerRole}"`)
    await migrator.unsafe(
      `grant usage, select on all sequences in schema "${namespace}" to "${appRole}"`,
    )
    await migrator`insert into admin_users(id,name,email,email_verified,role) values (${randomUUID()},'Integration administrator',${`${namespace}@test.local`},true,'admin')`
  } catch (error) {
    await migrator.unsafe(`drop schema if exists "${namespace}" cascade`)
    await migrator.end()
    throw error
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
  const appUrl = new URL(process.env.DATABASE_URL ?? '')
  appUrl.searchParams.set('search_path', namespace)
  process.env.DATABASE_URL = appUrl.toString()
  delete (globalThis as { contextaSql?: unknown }).contextaSql

  afterAll(async () => {
    const global = globalThis as { contextaSql?: ReturnType<typeof postgres> }
    await global.contextaSql?.end()
    delete global.contextaSql
    await migrator.unsafe(`drop schema if exists "${namespace}" cascade`)
    await migrator.end()
  })
}
