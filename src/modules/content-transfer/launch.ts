import 'server-only'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { logger } from '@/lib/logger'

/** The IPC channel ties background work to Web's process lifetime, independent of requests and tabs. */
export async function launchTransferProcess(
  kind: 'export' | 'check' | 'import' | 'push',
  runId: string,
): Promise<void> {
  const args =
    process.env.NODE_ENV === 'production'
      ? [resolve(`dist/content-transfer/content-transfer/${kind}-process.js`), runId]
      : [
          '--conditions=react-server',
          '--import',
          'tsx',
          resolve(`scripts/content-transfer/${kind}-process.ts`),
          runId,
        ]
  await new Promise<void>((resolveSpawn, reject) => {
    const child = spawn(process.execPath, args, {
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      env: { ...process.env, DATABASE_MAX_CONNECTIONS: '2' },
    })
    child.on('error', (error) => {
      logger.error({ err: error, kind, runId }, 'Content transfer process failed to launch')
      reject(error)
    })
    child.once('spawn', () => {
      child.unref()
      child.channel?.unref()
      resolveSpawn()
    })
  })
}
