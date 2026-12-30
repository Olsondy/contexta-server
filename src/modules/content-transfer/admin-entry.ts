import 'server-only'
import { notFound } from 'next/navigation'
import { getServerEnvironment } from '@/config/env'
import { getOptionalAdminSession } from '@/modules/auth/service'
import { contentTransferAccess } from './access'

export async function requireContentExportActor() {
  const session = await getOptionalAdminSession()
  if (
    !session ||
    !contentTransferAccess(getServerEnvironment().APP_ENV, session.user.role).canExport
  )
    notFound()
  return { adminUserId: session.user.id, role: session.user.role }
}

export async function requireContentImportActor() {
  const session = await getOptionalAdminSession()
  if (
    !session ||
    !contentTransferAccess(getServerEnvironment().APP_ENV, session.user.role).canImport
  )
    notFound()
  return { adminUserId: session.user.id, role: session.user.role }
}
