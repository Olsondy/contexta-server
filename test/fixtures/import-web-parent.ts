import { sql } from '@/db/client'
import { confirmContentImport } from '@/modules/content-transfer/import-run-service'

// This separate process owns the same child IPC channel that Web owns after a Server Action.
const [packageId, planId, actorId] = process.argv.slice(2)
if (!packageId || !planId || !actorId || process.env.CONTEXTA_DATABASE_NAME !== 'contexta_test')
  throw new Error('Expected an isolated test import')
try {
  const result = await confirmContentImport(packageId, planId, {
    adminUserId: actorId,
    role: 'admin',
  })
  process.send?.(result)
  process.on('message', () => {})
} catch (error) {
  process.send?.({ error: error instanceof Error ? error.message : String(error) })
  await sql.end()
  process.disconnect?.()
}
