import { sql } from '@/db/client'
import { processNextTtsImportJob } from '@/modules/content/tts/import-processor'
import { getObjectStorageProvider } from '@/modules/object-storage'

const storage = getObjectStorageProvider('local')
const stopAfter = Number(process.argv[2])
const put = storage.putImmutable.bind(storage)
let writes = 0
storage.putImmutable = async (input) => {
  if (stopAfter > 0 && ++writes > stopAfter) process.kill(process.pid, 'SIGKILL')
  return put(input)
}

try {
  const before = process.memoryUsage().rss
  const result = await processNextTtsImportJob({ workerId: 'audio-package-test-worker', storage })
  process.stdout.write(
    JSON.stringify({
      ...result,
      beforeBytes: before,
      peakBytes: process.resourceUsage().maxRSS * 1024,
    }),
  )
} finally {
  await sql.end()
}
