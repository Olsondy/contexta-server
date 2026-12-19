import dotenv from 'dotenv'

dotenv.config({ quiet: true })

const batchSizeIndex = process.argv.indexOf('--batch-size')
const parsedBatchSize = Number(batchSizeIndex >= 0 ? process.argv[batchSizeIndex + 1] : '100')
if (!Number.isInteger(parsedBatchSize) || parsedBatchSize < 1 || parsedBatchSize > 500) {
  throw new Error('--batch-size must be an integer between 1 and 500')
}

const { sql } = await import('@/db/client')
const { purgeArchivedConversationTracePayloads } = await import(
  '@/modules/content/generation/conversation-trace'
)

let totalPurged = 0
try {
  let hasMore = true
  while (hasMore) {
    const result = await purgeArchivedConversationTracePayloads({ batchSize: parsedBatchSize })
    totalPurged += result.purged
    hasMore = result.hasMore
  }
  console.info(`Conversation trace retention completed: ${totalPurged} payload rows purged`)
} finally {
  await sql.end()
}
