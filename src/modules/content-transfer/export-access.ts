import 'server-only'
import { getServerEnvironment } from '@/config/env'
import type { AdminRole } from '@/modules/auth/roles'
import { contentTransferAccess } from './access'

export type ExportActor = { adminUserId: string; role: AdminRole }

export class ExportAccessDenied extends Error {}

export function requireExport(actor: ExportActor) {
  const environment = getServerEnvironment().APP_ENV
  if (!contentTransferAccess(environment, actor.role).canExport) throw new ExportAccessDenied()
  return environment
}
