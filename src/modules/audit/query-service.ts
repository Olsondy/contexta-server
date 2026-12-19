import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  like,
  lte,
  not,
  or,
  type SQL,
} from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import { adminUsers, auditLogs } from '@/db/schema'
import { redactSensitiveData } from '@/lib/redaction'
import {
  AUDIT_LOG_PAGE_SIZE,
  type AuditLogDomain,
  type AuditLogDomainSpec,
  auditLogDomains,
  auditLogFilterSchema,
  domainOfAuditRecord,
  SYSTEM_AUDIT_ACTOR,
} from '@/modules/audit/contracts'
import { auditActionLabel, auditTargetTypeLabel } from '@/modules/audit/labels'
import { type AdminRole, hasAdminPermission } from '@/modules/auth/roles'

export type AuditLogReader = { adminUserId: string; role: AdminRole }

export class AuditLogQueryError extends Error {
  constructor(
    message: string,
    readonly code: 'INSUFFICIENT_PERMISSION' | 'VALIDATION_FAILED',
  ) {
    super(message)
    this.name = 'AuditLogQueryError'
  }
}

function escapeLike(value: string) {
  return value.replaceAll(/[\\%_]/gu, (character) => `\\${character}`)
}

function domainPredicate(domain: AuditLogDomain): SQL | undefined {
  const spec = (auditLogDomains as readonly AuditLogDomainSpec[]).find(
    (item) => item.value === domain,
  )
  if (!spec) return undefined
  return or(
    spec.targetTypes?.length ? inArray(auditLogs.targetType, [...spec.targetTypes]) : undefined,
    ...(spec.targetTypePrefixes ?? []).map((prefix) =>
      like(auditLogs.targetType, `${escapeLike(prefix)}%`),
    ),
    ...(spec.actionPrefixes ?? []).map((prefix) =>
      like(auditLogs.action, `${escapeLike(prefix)}%`),
    ),
  )
}

function assertReader(actor: AuditLogReader) {
  if (!hasAdminPermission(actor.role, { audit: ['read'] })) {
    throw new AuditLogQueryError('没有查看审计日志的权限', 'INSUFFICIENT_PERMISSION')
  }
}

/** Audit access never widens the learner data boundary. */
function visibilityPredicate(actor: AuditLogReader): SQL | undefined {
  if (hasAdminPermission(actor.role, { learner: ['read'] })) return undefined
  const learnerRecords = domainPredicate('learner')
  return learnerRecords ? not(learnerRecords) : undefined
}

/** Admin pages that open an object from its ID alone, if the reader may open them. */
function objectHref(targetType: string, targetId: string | null, role: AdminRole) {
  if (!targetId) return null
  const id = encodeURIComponent(targetId)
  const canReadContent = hasAdminPermission(role, { content: ['read'] })
  if (targetType === 'word' && canReadContent) return `/dashboard/words/${id}`
  if (targetType === 'wordbook' && canReadContent) return `/dashboard/wordbooks/${id}`
  if (targetType === 'agent_conversation' && canReadContent) {
    return `/dashboard/content-plans?conversationId=${id}`
  }
  if (targetType === 'generation_batch' && canReadContent) return `/dashboard/tasks?batch=${id}`
  if (targetType === 'learner_account' && hasAdminPermission(role, { learner: ['read'] })) {
    return `/dashboard/learners?account=${id}`
  }
  return null
}

function parseFilter(rawFilter: unknown) {
  const parsed = auditLogFilterSchema.safeParse(rawFilter)
  if (!parsed.success) {
    throw new AuditLogQueryError(
      parsed.error.issues[0]?.message ?? '审计日志筛选条件不正确',
      'VALIDATION_FAILED',
    )
  }
  return parsed.data
}

function present(row: {
  id: string
  action: string
  targetType: string
  targetId: string | null
  requestId: string | null
  createdAt: Date
  actorId: string | null
  actorName: string | null
}) {
  const { actorId, actorName, createdAt, ...record } = row
  return {
    ...record,
    actionLabel: auditActionLabel(record.action),
    targetTypeLabel: auditTargetTypeLabel(record.targetType),
    domain: domainOfAuditRecord(record),
    actor: actorId ? { id: actorId, name: actorName ?? '已删除的管理员' } : null,
    createdAt: createdAt.toISOString(),
  }
}

const recordColumns = {
  id: auditLogs.id,
  action: auditLogs.action,
  targetType: auditLogs.targetType,
  targetId: auditLogs.targetId,
  requestId: auditLogs.requestId,
  createdAt: auditLogs.createdAt,
  actorId: auditLogs.actorAdminUserId,
  actorName: adminUsers.name,
}

/** Options for other admin views that present a slice of the same audit records. */
export type AuditLogListOptions = {
  /** Return each record's redacted metadata, for views that read it per row. */
  includeMetadata?: boolean
  /** Page size for embedded views; the audit page itself always uses the default. */
  pageSize?: number
}

export async function listAuditLogs(
  rawFilter: unknown,
  actor: AuditLogReader,
  options: AuditLogListOptions = {},
) {
  assertReader(actor)
  const filter = parseFilter(rawFilter)
  const pageSize = Math.min(Math.max(options.pageSize ?? AUDIT_LOG_PAGE_SIZE, 1), 100)
  const isUuid = filter.id ? z.uuid().safeParse(filter.id).success : false
  const where = and(
    visibilityPredicate(actor),
    filter.domain ? domainPredicate(filter.domain) : undefined,
    filter.from ? gte(auditLogs.createdAt, filter.from) : undefined,
    filter.to ? lte(auditLogs.createdAt, filter.to) : undefined,
    filter.action
      ? or(
          eq(auditLogs.action, filter.action),
          like(auditLogs.action, `${escapeLike(filter.action)}.%`),
        )
      : undefined,
    filter.targetType ? eq(auditLogs.targetType, filter.targetType) : undefined,
    filter.id
      ? or(
          eq(auditLogs.targetId, filter.id),
          eq(auditLogs.requestId, filter.id),
          isUuid ? eq(auditLogs.id, filter.id) : undefined,
        )
      : undefined,
    filter.actor === SYSTEM_AUDIT_ACTOR
      ? isNull(auditLogs.actorAdminUserId)
      : filter.actor
        ? eq(auditLogs.actorAdminUserId, filter.actor)
        : undefined,
  )
  const [rows, totals] = await Promise.all([
    db
      .select({ ...recordColumns, metadata: auditLogs.metadata })
      .from(auditLogs)
      .leftJoin(adminUsers, eq(adminUsers.id, auditLogs.actorAdminUserId))
      .where(where)
      .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
      .limit(pageSize)
      .offset((filter.page - 1) * pageSize),
    db.select({ value: count() }).from(auditLogs).where(where),
  ])
  return {
    items: rows.map(({ metadata, ...row }) => ({
      ...present(row),
      ...(options.includeMetadata
        ? { metadata: redactSensitiveData(metadata).value as Record<string, unknown> }
        : {}),
    })),
    total: Number(totals[0]?.value ?? 0),
    page: filter.page,
    pageSize,
  }
}

export async function getAuditLogEntry(rawId: unknown, actor: AuditLogReader) {
  assertReader(actor)
  const id = z.uuid().safeParse(rawId)
  if (!id.success) return null
  const visible = visibilityPredicate(actor)
  const [row] = await db
    .select({ ...recordColumns, metadata: auditLogs.metadata })
    .from(auditLogs)
    .leftJoin(adminUsers, eq(adminUsers.id, auditLogs.actorAdminUserId))
    .where(and(eq(auditLogs.id, id.data), visible))
    .limit(1)
  if (!row) return null
  const { metadata, ...record } = row
  const sameRequest = record.requestId
    ? await db
        .select({ value: count() })
        .from(auditLogs)
        .where(and(eq(auditLogs.requestId, record.requestId), visible))
    : []
  const redacted = redactSensitiveData(metadata)
  return {
    ...present(record),
    metadata: redacted.value,
    redactedFieldCount: redacted.redactions.length,
    sameRequestCount: Number(sameRequest[0]?.value ?? 0),
    objectHref: objectHref(record.targetType, record.targetId, actor.role),
  }
}

/** Filter choices drawn from what the visible records actually contain. */
export async function listAuditLogFilterOptions(
  domain: AuditLogDomain | undefined,
  actor: AuditLogReader,
) {
  assertReader(actor)
  const visible = visibilityPredicate(actor)
  const scoped = and(visible, domain ? domainPredicate(domain) : undefined)
  const [actions, targetTypes, actors, systemRecords] = await Promise.all([
    db.selectDistinct({ value: auditLogs.action }).from(auditLogs).where(scoped),
    db.selectDistinct({ value: auditLogs.targetType }).from(auditLogs).where(scoped),
    db
      .selectDistinct({ id: adminUsers.id, name: adminUsers.name })
      .from(auditLogs)
      .innerJoin(adminUsers, eq(adminUsers.id, auditLogs.actorAdminUserId))
      .where(visible)
      .orderBy(asc(adminUsers.name)),
    db
      .select({ value: count() })
      .from(auditLogs)
      .where(and(visible, isNull(auditLogs.actorAdminUserId))),
  ])
  const byLabel = (a: { label: string }, b: { label: string }) =>
    a.label.localeCompare(b.label, 'zh-CN')
  return {
    actions: actions.map(({ value }) => ({ value, label: auditActionLabel(value) })).sort(byLabel),
    targetTypes: targetTypes
      .map(({ value }) => ({ value, label: auditTargetTypeLabel(value) }))
      .sort(byLabel),
    actors,
    hasSystemRecords: Number(systemRecords[0]?.value ?? 0) > 0,
  }
}

export type AuditLogListDto = Awaited<ReturnType<typeof listAuditLogs>>
export type AuditLogRecordDto = AuditLogListDto['items'][number]
export type AuditLogEntryDto = NonNullable<Awaited<ReturnType<typeof getAuditLogEntry>>>
export type AuditLogFilterOptionsDto = Awaited<ReturnType<typeof listAuditLogFilterOptions>>
