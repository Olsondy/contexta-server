import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import dotenv from 'dotenv'
import postgres from 'postgres'
import { captureCatalog } from './content-theme-catalog'
import {
  applyContentThemeCutover,
  type CutoverManifest,
  captureData,
  captureOwnership,
  captureRegistration,
  fingerprint,
} from './content-theme-cutover'
import { synchronizeContentThemeLedger } from './content-theme-ledger'
import { resolveMigrationDatabaseUrl } from './local-database-env'

const [mode, directory] = process.argv.slice(2)
if (
  !['preview', 'apply', 'rehearse'].includes(mode ?? '') ||
  !directory ||
  process.argv.length !== 4
)
  throw new Error(
    'Usage: tsx scripts/db/finalize-content-themes.ts preview|rehearse|apply <archive-directory>',
  )
dotenv.config({ quiet: true })
const url = new URL(resolveMigrationDatabaseUrl() ?? '')
if (
  !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
  !['/contexta', '/contexta_test'].includes(url.pathname) ||
  ['staging', 'production'].includes(process.env.APP_ENV ?? '')
)
  throw new Error('Local development/test database required')
const archive = resolve(directory)
const connection = postgres(url.toString(), { max: 1, prepare: false, onnotice: () => {} })
const write = async (name: string, data: unknown) =>
  writeFile(resolve(archive, name), JSON.stringify(data, null, 2), { mode: 0o600 })
const backupHash = async () =>
  createHash('sha256')
    .update(await readFile(resolve(archive, 'before.dump')))
    .digest('hex')
try {
  const [owner] = await connection`select current_user=pg_get_userbyid(nspowner) as permitted
    from pg_namespace where nspname=current_schema()`
  if (!owner?.permitted) throw new Error('Schema owner/migrator required')
  if (mode === 'preview') {
    await mkdir(archive, { recursive: true, mode: 0o700 })
    // No credentials in process arguments or output. Fail if a previous backup would be replaced.
    await writeFile(resolve(archive, 'before.dump'), '', { flag: 'wx', mode: 0o600 })
    execFileSync('pg_dump', ['--format=custom', '--file', resolve(archive, 'before.dump')], {
      env: {
        ...process.env,
        PGHOST: url.hostname,
        PGPORT: url.port || '5432',
        PGDATABASE: url.pathname.slice(1),
        PGUSER: decodeURIComponent(url.username),
        PGPASSWORD: decodeURIComponent(url.password),
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    const manifest = await connection.begin(
      'isolation level repeatable read read only',
      async (tx) => {
        const handle = tx as unknown as typeof connection
        const [actor] =
          await tx`select id from admin_users where role='admin' and banned=false order by id limit 1`
        if (!actor) throw new Error('Active administrator required for migration audit')
        const registration = await captureRegistration(handle)
        if (!registration) throw new Error('Word source already removed; use the original archive')
        await write('registration-evidence.json', registration)
        return {
          operation: `content-theme-cutover:${new Date().toISOString()}`,
          database: url.pathname.slice(1),
          actorId: String(actor.id),
          backupSha256: await backupHash(),
          registrationHash: fingerprint(registration),
          registrationCount: registration.length,
          data: await captureData(handle),
          ownership: await captureOwnership(handle),
        } satisfies CutoverManifest
      },
    )
    await write('manifest.json', manifest)
    console.info(`Preview archived ${manifest.registrationCount} registrations; no database writes`)
  } else {
    const manifest: CutoverManifest = JSON.parse(
      await readFile(resolve(archive, 'manifest.json'), 'utf8'),
    )
    if (manifest.backupSha256 !== (await backupHash())) throw new Error('Backup hash mismatch')
    const registration = JSON.parse(
      await readFile(resolve(archive, 'registration-evidence.json'), 'utf8'),
    )
    if (mode === 'apply') {
      const rehearsal = JSON.parse(await readFile(resolve(archive, 'rehearsal.json'), 'utf8'))
      const restore = JSON.parse(
        await readFile(resolve(archive, 'restore-verification.json'), 'utf8'),
      )
      const baseline = JSON.parse(await readFile(resolve(archive, 'baseline-catalog.json'), 'utf8'))
      const ledger = JSON.parse(await readFile(resolve(archive, 'ledger-before.json'), 'utf8'))
      if (
        rehearsal.manifestHash !== fingerprint(manifest) ||
        restore.backupSha256 !== manifest.backupSha256 ||
        restore.verified !== true ||
        restore.finalSchemaMatches !== true ||
        restore.catalogHash !== fingerprint(baseline) ||
        restore.ledgerHash !== fingerprint(ledger)
      )
        throw new Error('Matching rollback rehearsal and verified backup restoration required')
    }
    const result = await applyContentThemeCutover(connection, manifest, registration, {
      rollback: mode === 'rehearse',
    })
    if (mode === 'apply') {
      const restore = JSON.parse(
        await readFile(resolve(archive, 'restore-verification.json'), 'utf8'),
      )
      const baseline = JSON.parse(await readFile(resolve(archive, 'baseline-catalog.json'), 'utf8'))
      const ledger = JSON.parse(await readFile(resolve(archive, 'ledger-before.json'), 'utf8'))
      if (
        restore.finalSchemaMatches !== true ||
        restore.catalogHash !== fingerprint(baseline) ||
        restore.ledgerHash !== fingerprint(ledger) ||
        fingerprint(await captureCatalog(connection)) !== fingerprint(baseline)
      )
        throw new Error('Verified baseline catalog and original ledger required')
      await write(
        'ledger-result.json',
        await synchronizeContentThemeLedger(connection, baseline, ledger),
      )
    }
    await write(mode === 'apply' ? 'apply-result.json' : 'rehearsal.json', result)
    console.info(JSON.stringify(result))
  }
} finally {
  await connection.end()
}
