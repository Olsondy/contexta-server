import 'dotenv/config'
import { sql } from '@/db/client'
import { backfillAccountWelcome } from '@/modules/learning-rewards/welcome-backfill'

function argument(name: string) {
  const index = process.argv.indexOf(name)
  if (index === -1) return undefined
  const value = process.argv[index + 1]
  if (!value || value.startsWith('--')) throw new Error(`${name} requires a value`)
  return value
}

try {
  const batchSize = argument('--batch-size')
  const accountId = argument('--account-id')
  const result = await backfillAccountWelcome({
    apply: process.argv.includes('--apply'),
    batchSize: batchSize === undefined ? undefined : Number(batchSize),
    cursor: argument('--cursor'),
    accountIds: accountId ? [accountId] : undefined,
  })
  console.info(JSON.stringify(result, null, 2))
  if (result.failed > 0) process.exitCode = 1
} finally {
  await sql.end()
}
