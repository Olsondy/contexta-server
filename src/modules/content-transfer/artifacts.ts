import 'server-only'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import type { ServerEnvironment } from '@/config/env'
import { exportPackageFilename } from './contracts'

export function exportArtifact(environment: ServerEnvironment['APP_ENV'], packageId: string) {
  const id = z.uuid().parse(packageId)
  if (environment !== 'local' && environment !== 'test')
    throw new Error('Export storage unavailable')
  const directory = resolve('.local', 'content-migration', 'exports', environment, id)
  return { directory, archive: join(directory, exportPackageFilename(id)) }
}
