import 'server-only'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { logger } from '@/lib/logger'

/** The IPC channel ties packing to Web's process lifetime, independent of requests and tabs. */
export async function launchExportProcess(runId: string): Promise<void> {
  const args =
    process.env.NODE_ENV === 'production'
      ? [resolve('dist/content-transfer/content-transfer/export-process.js'), runId]
      : [
          '--conditions=react-server',
          '--import',
          'tsx',
          resolve('scripts/content-transfer/export-process.ts'),
          runId,
        ]
  await new Promise<void>((resolveSpawn, reject) => {
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
    child.on('error', (error) => {
      logger.error({ err: error, runId }, 'Content export process failed to launch')
      reject(error)
    })
    child.once('spawn', () => {
      child.unref()
      child.channel?.unref()
      resolveSpawn()
    })
  })
}
