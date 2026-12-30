import type { ServerEnvironment } from '@/config/env'
import { type AdminRole, hasAdminPermission } from '@/modules/auth/roles'

export function contentTransferAccess(environment: ServerEnvironment['APP_ENV'], role: AdminRole) {
  const allowed = hasAdminPermission(role, { contentTransfer: ['manage'] })
  return {
    canExport: allowed && (environment === 'local' || environment === 'test'),
    canImport: allowed && environment !== 'local',
  }
}
