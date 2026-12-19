import { chmod, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import postgres from 'postgres'
import { ZodError } from 'zod'

/** Only errors explicitly raised by the migration may expose their message. */
export class ContentMigrationError extends Error {}

export function migrationFailureDiagnostic(error: unknown): Record<string, unknown> {
  if (error instanceof ZodError) {
    return { name: error.name, issues: error.issues.map(({ path, code }) => ({ path, code })) }
  }
  // Drizzle wraps driver errors with SQL and parameters in its own message. Inspect the
  // cause only for the PostgreSQL whitelist; never serialize the wrapper or its message.
  let driverError = error
  for (let depth = 0; depth < 5; depth += 1) {
    if (driverError instanceof postgres.PostgresError) {
      return {
        name: driverError.name,
        code: driverError.code,
        table: driverError.table_name,
        column: driverError.column_name,
        constraint: driverError.constraint_name,
      }
    }
    driverError = driverError instanceof Error ? driverError.cause : undefined
  }
  if (error instanceof ContentMigrationError) return { name: error.name, message: error.message }
  return { name: error instanceof Error ? error.name : 'UnknownError' }
}

export async function writeMigrationFailure(
  command: 'import' | 'export',
  outputDirectory: string,
  error: unknown,
): Promise<void> {
  const path = join(outputDirectory, `${command}-failure.json`)
  await writeFile(
    `${path}.partial`,
    `${JSON.stringify({ command, diagnostic: migrationFailureDiagnostic(error) }, null, 2)}\n`,
    { mode: 0o600 },
  )
  await chmod(`${path}.partial`, 0o644)
  await rename(`${path}.partial`, path)
}
