import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for audit log integration tests`)
  return value
}

const host = required('CONTEXTA_DATABASE_HOST')
const port = required('CONTEXTA_DATABASE_PORT')
const database = required('CONTEXTA_DATABASE_NAME')
const appRole = required('CONTEXTA_APP_ROLE')
const appPassword = required('CONTEXTA_APP_PASSWORD')

function connectionUrl(role: string, password: string) {
  const url = new URL('postgres://localhost')
  url.username = role
  url.password = password
  url.hostname = host
  url.port = port
  url.pathname = database
  url.searchParams.set('search_path', process.env.CONTEXTA_TEST_SCHEMA ?? 'public')
  return url.toString()
}

process.env.DATABASE_URL = connectionUrl(appRole, appPassword)
process.env.BETTER_AUTH_SECRET ??= 'audit-log-query-integration-secret-32-chars'

const sql = postgres(connectionUrl(appRole, appPassword), { max: 2 })
let audit: typeof import('@/modules/audit/query-service')
let adminUserId = ''
// Every row this suite writes lives under one random action namespace.
const namespace = `it_audit_${randomUUID().replaceAll('-', '').slice(0, 12)}`
const requestId = `req_${namespace}`
const targetId = randomUUID()

function reader(role: 'admin' | 'publisher' | 'editor') {
  return { adminUserId, role }
}

async function insert(row: {
  action: string
  targetType: string
  targetId?: string
  metadata?: Record<string, unknown>
  requestId?: string
  createdAt?: string
  actor?: boolean
}) {
  const [inserted] = await sql<Array<{ id: string }>>`
    insert into audit_logs (actor_admin_user_id, action, target_type, target_id, metadata, request_id, created_at)
    values (
      ${row.actor === false ? null : adminUserId},
      ${`${namespace}.${row.action}`},
      ${row.targetType},
      ${row.targetId ?? null},
      ${sql.json((row.metadata ?? {}) as postgres.JSONValue)},
      ${row.requestId ?? null},
      ${row.createdAt ?? new Date().toISOString()}
    )
    returning id
  `
  if (!inserted) throw new Error('Audit row was not inserted')
  return inserted.id
}

let detailId = ''

beforeAll(async () => {
  audit = await import('@/modules/audit/query-service')
  const [admin] = await sql<Array<{ id: string }>>`
    select id from admin_users where role = 'admin' order by created_at limit 1
  `
  if (!admin) throw new Error('The integration database requires an administrator')
  adminUserId = admin.id
  await insert({
    action: 'release.activated',
    targetType: 'wordbook_release',
    targetId,
    requestId,
    createdAt: '2026-10-01T02:00:00Z',
  })
  await insert({
    action: 'release.revoked',
    targetType: 'wordbook_release',
    targetId,
    createdAt: '2026-10-03T02:00:00Z',
  })
  detailId = await insert({
    action: 'provider.key_rotated',
    targetType: 'generation_provider_version',
    metadata: { apiKey: 'sk-should-never-show', phone: '13800138000', reason: 'rotation' },
    actor: false,
  })
  await insert({ action: 'playback.denied', targetType: 'client_audio_playback' })
  await insert({ action: 'learner.suspended', targetType: 'learner_account' })
  for (let index = 0; index < 50; index += 1) {
    await insert({ action: 'bulk.page_fill', targetType: 'word' })
  }
})

// Audit rows are append-only in PostgreSQL, so the namespace isolates runs instead of cleanup.
afterAll(async () => {
  await sql.end()
})

describe('audit log query service', () => {
  it('rejects roles without audit access', async () => {
    await expect(
      audit.listAuditLogs({ action: namespace }, reader('editor')),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
    await expect(audit.getAuditLogEntry(detailId, reader('editor'))).rejects.toMatchObject({
      code: 'INSUFFICIENT_PERMISSION',
    })
  })

  it('matches an action and every action below it, newest first, fifty per page', async () => {
    const first = await audit.listAuditLogs({ action: namespace }, reader('admin'))
    expect(first.total).toBe(55)
    expect(first.items).toHaveLength(50)
    const second = await audit.listAuditLogs({ action: namespace, page: 2 }, reader('admin'))
    expect(second.items).toHaveLength(5)
    const all = [...first.items, ...second.items]
    expect(new Set(all.map((item) => item.id)).size).toBe(55)
    const times = all.map((item) => item.createdAt)
    expect([...times].sort().reverse()).toEqual(times)

    const releases = await audit.listAuditLogs({ action: `${namespace}.release` }, reader('admin'))
    expect(releases.items.map((item) => item.action).sort()).toEqual([
      `${namespace}.release.activated`,
      `${namespace}.release.revoked`,
    ])
  })

  it('narrows by domain, target, request, operator and Shanghai calendar dates', async () => {
    const byDomain = await audit.listAuditLogs(
      { action: namespace, domain: 'release' },
      reader('admin'),
    )
    expect(byDomain.total).toBe(2)
    const byModelService = await audit.listAuditLogs({ domain: 'model_service' }, reader('admin'))
    expect(byModelService.items.every((item) => item.action.startsWith('generation.'))).toBe(true)

    const byTarget = await audit.listAuditLogs(
      { action: namespace, targetType: 'wordbook_release', id: targetId },
      reader('admin'),
    )
    expect(byTarget.total).toBe(2)
    const byRequest = await audit.listAuditLogs({ id: requestId }, reader('admin'))
    expect(byRequest.items.map((item) => item.action)).toEqual([`${namespace}.release.activated`])
    const bySystem = await audit.listAuditLogs({ action: `${namespace}.provider` }, reader('admin'))
    expect(bySystem.items[0]?.actor).toBeNull()
    const byOperator = await audit.listAuditLogs(
      { action: `${namespace}.release`, actor: adminUserId },
      reader('admin'),
    )
    expect(byOperator.total).toBe(2)
    expect(byOperator.items[0]?.actor?.id).toBe(adminUserId)

    const byDate = await audit.listAuditLogs(
      {
        action: `${namespace}.release`,
        from: '2026-10-01T00:00:00+08:00',
        to: '2026-10-02T23:59:59.999+08:00',
      },
      reader('admin'),
    )
    expect(byDate.items.map((item) => item.action)).toEqual([`${namespace}.release.activated`])
  })

  it('finds a pasted record, target or request ID and system-written records', async () => {
    const byTarget = await audit.listAuditLogs({ action: namespace, id: targetId }, reader('admin'))
    expect(byTarget.total).toBe(2)
    const byRequest = await audit.listAuditLogs({ id: requestId }, reader('admin'))
    expect(byRequest.items.map((item) => item.action)).toEqual([`${namespace}.release.activated`])
    const byRecord = await audit.listAuditLogs({ id: detailId }, reader('admin'))
    expect(byRecord.items.map((item) => item.id)).toEqual([detailId])
    const bySystem = await audit.listAuditLogs(
      { action: namespace, actor: 'system' },
      reader('admin'),
    )
    expect(bySystem.items.map((item) => item.action)).toEqual([`${namespace}.provider.key_rotated`])
    await expect(
      audit.listAuditLogs(
        { from: '2026-10-05T00:00:00Z', to: '2026-10-01T00:00:00Z' },
        reader('admin'),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED', message: '开始日期不能晚于结束日期' })
    await expect(
      audit.listAuditLogs({ id: 'x'.repeat(161) }, reader('admin')),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  })

  it('labels records in operator vocabulary with their business domain', async () => {
    const [release] = (await audit.listAuditLogs({ id: requestId }, reader('admin'))).items
    expect(release).toMatchObject({
      targetTypeLabel: '词本发布版本',
      domain: 'release',
    })
    const [unknown] = (
      await audit.listAuditLogs({ action: `${namespace}.provider` }, reader('admin'))
    ).items
    // Unknown codes stay readable as themselves instead of being guessed.
    expect(unknown?.actionLabel).toBe(`${namespace}.provider.key_rotated`)
    expect(unknown?.targetTypeLabel).toBe('模型供应商')
  })

  it('offers only filter choices the visible records contain', async () => {
    const options = await audit.listAuditLogFilterOptions('release', reader('admin'))
    expect(options.actions.map((item) => item.value)).toEqual(
      expect.arrayContaining([`${namespace}.release.activated`, `${namespace}.release.revoked`]),
    )
    expect(options.actions.every((item) => !item.value.includes('.bulk.'))).toBe(true)
    expect(options.targetTypes.map((item) => item.value)).toContain('wordbook_release')
    expect(options.actors.map((item) => item.id)).toContain(adminUserId)
    expect(options.hasSystemRecords).toBe(true)
    const publisherOptions = await audit.listAuditLogFilterOptions(undefined, reader('publisher'))
    expect(publisherOptions.targetTypes.map((item) => item.value)).not.toContain('learner_account')
  })

  it('counts the records of the same request and links openable objects', async () => {
    const [release] = (await audit.listAuditLogs({ id: requestId }, reader('admin'))).items
    const entry = await audit.getAuditLogEntry(release?.id, reader('admin'))
    expect(entry?.sameRequestCount).toBe(1)
    expect(entry?.objectHref).toBeNull()
    const [learnerRow] = await sql<Array<{ id: string }>>`
      select id from audit_logs where action = ${`${namespace}.learner.suspended`}
    `
    const learner = await audit.getAuditLogEntry(learnerRow?.id, reader('admin'))
    expect(learner?.objectHref).toBeNull()
  })

  it('keeps learner-related records from roles without learner access', async () => {
    const asPublisher = await audit.listAuditLogs({ action: namespace }, reader('publisher'))
    const asAdmin = await audit.listAuditLogs({ action: namespace }, reader('admin'))
    expect(asAdmin.total).toBe(55)
    expect(asPublisher.total).toBe(53)
    const learnerOnly = await audit.listAuditLogs(
      { action: namespace, domain: 'learner' },
      reader('publisher'),
    )
    expect(learnerOnly.total).toBe(0)
    const [learnerRow] = await sql<Array<{ id: string }>>`
      select id from audit_logs where action = ${`${namespace}.learner.suspended`}
    `
    expect(await audit.getAuditLogEntry(learnerRow?.id, reader('publisher'))).toBeNull()
    expect(await audit.getAuditLogEntry(learnerRow?.id, reader('admin'))).not.toBeNull()
  })

  it('redacts credentials and phone numbers before showing metadata', async () => {
    const entry = await audit.getAuditLogEntry(detailId, reader('publisher'))
    expect(entry?.metadata).toEqual({
      apiKey: '[REDACTED]',
      phone: '138****8000',
      reason: 'rotation',
    })
    expect(entry?.redactedFieldCount).toBe(2)
    expect(JSON.stringify(entry)).not.toContain('sk-should-never-show')
    expect(await audit.getAuditLogEntry('not-a-uuid', reader('admin'))).toBeNull()
  })
})
