import { db } from '@/db/client'
import { auditLogs } from '@/db/schema'

export type AuditActor = {
  adminUserId: string | null
  requestId?: string
  ipAddress?: string
  userAgent?: string
}

export const systemAuditActor: AuditActor = { adminUserId: null }

export type AuditEvent = {
  action: string
  targetType: string
  targetId?: string
  metadata?: Record<string, unknown>
}

export type DbExecutor = typeof db
export type DbTransaction = Parameters<Parameters<DbExecutor['transaction']>[0]>[0]
export type DbHandle = DbExecutor | DbTransaction

/**
 * 追加审计记录。默认使用共享数据库连接；传入事务句柄时，
 * 审计写入与业务变更在同一事务内提交，避免业务成功但审计丢失。
 */
export async function appendAuditLog(
  actor: AuditActor,
  event: AuditEvent,
  handle: DbHandle = db,
): Promise<void> {
  await handle.insert(auditLogs).values({
    actorAdminUserId: actor.adminUserId,
    action: event.action,
    targetType: event.targetType,
    targetId: event.targetId,
    metadata: event.metadata ?? {},
    requestId: actor.requestId,
    ipAddress: actor.ipAddress,
    userAgent: actor.userAgent,
  })
}
