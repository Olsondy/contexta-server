import 'dotenv/config'
import { chmod, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadContentMigrationArchive, writeContentMigrationArchive } from './archive'
import { ContentMigrationError, writeMigrationFailure } from './failure'
import { migrationRequestSchema } from './request'

async function main(args: string[]) {
  const [command, requestPath, archivePath, outputDirectory] = args
  if (
    !command ||
    !['export', 'import'].includes(command) ||
    !requestPath ||
    !archivePath ||
    !outputDirectory
  )
    throw new ContentMigrationError(
      'Usage: operations <export|import> <request.json> <archive> <output-directory>',
    )
  const request = migrationRequestSchema.parse(JSON.parse(await readFile(requestPath, 'utf8')))
  if (!['staging', 'production'].includes(process.env.APP_ENV ?? ''))
    throw new ContentMigrationError('Operations requires a deployed environment')
  if (!process.env.DATABASE_URL) throw new ContentMigrationError('DATABASE_URL is required')
  const { initializeBusinessCalendarRuntime } = await import('@/modules/business-calendar/runtime')
  const { getResourceStorageProvider } = await import('@/modules/object-storage/runtime')
  const { openMigrationDatabase } = await import('./database')
  const { exportContentMigrationPackage } = await import('./export-package')
  const connection = openMigrationDatabase(process.env.DATABASE_URL)
  try {
    await initializeBusinessCalendarRuntime()
    const storage = await getResourceStorageProvider('content', connection.database)
    let report: unknown
    if (command === 'export') {
      report = await exportContentMigrationPackage({
        database: connection.database,
        outputDirectory: join(outputDirectory, 'source'),
        sourceEnvironment: process.env.APP_ENV ?? '',
        storage,
        wordbookCodes: request.wordbookCodes,
        lemmas: request.lemmas,
        statuses: request.statuses,
        skipAudio: request.skipAudio,
        skipMissingAudio: request.skipMissingAudio,
        audioSlots: request.audioSlots,
        audioWorkerUrl: new URL(
          import.meta.url.endsWith('.ts') ? './audio-worker.ts' : './audio-worker.js',
          import.meta.url,
        ),
      })
      await writeContentMigrationArchive(join(outputDirectory, 'source'), archivePath)
      await chmod(archivePath, 0o644)
      await chmod(`${archivePath}.sha256`, 0o644)
      await rm(join(outputDirectory, 'source'), { recursive: true, force: true })
    } else {
      const { importContentMigrationPackage } = await import('./import-package')
      report = await importContentMigrationPackage({
        database: connection.database,
        package: await loadContentMigrationArchive(archivePath),
        adminEmail: request.adminEmail,
        storage,
        dryRun: request.dryRun,
        audioOnly: request.audioOnly,
        forceWords: request.forceWords,
      })
    }
    const path = join(outputDirectory, `${command}-report.json`)
    await writeFile(
      `${path}.partial`,
      `${JSON.stringify({ environment: process.env.APP_ENV, ...(report as object) }, null, 2)}\n`,
    )
    await chmod(`${path}.partial`, 0o644)
    await rename(`${path}.partial`, path)
  } finally {
    await connection.close()
    await (await import('@/db/client')).sql.end({ timeout: 5 })
  }
}

/** Capture failures before CLI termination, including request validation and cleanup failures. */
export async function runOperations(
  args: string[],
  execute: (args: string[]) => Promise<void> = main,
): Promise<boolean> {
  try {
    await execute(args)
    return true
  } catch (error) {
    const [command, , , outputDirectory] = args
    if ((command === 'import' || command === 'export') && outputDirectory) {
      try {
        await writeMigrationFailure(command, outputDirectory, error)
      } catch {
        console.error(
          'Content migration failure report could not be saved; check output directory permissions and capacity.',
        )
      }
    }
    console.error(
      'Content migration did not complete; retrieve the failure report before retrying.',
    )
    return false
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!(await runOperations(process.argv.slice(2)))) process.exitCode = 1
}
