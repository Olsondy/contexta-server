import 'dotenv/config'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { paymentEnvironmentAllowed, storeConfigurationSchema } from '@/modules/purchases/domain'

const { values } = parseArgs({
  options: {
    file: { type: 'string' },
    'admin-id': { type: 'string' },
    'retry-order': { type: 'string' },
    apply: { type: 'boolean', default: false },
  },
  strict: true,
})
if (Boolean(values.file) === Boolean(values['retry-order']))
  throw new Error('Choose --file or --retry-order')
if (!values['admin-id']) throw new Error('--admin-id is required')

const { and, eq, isNull } = await import('drizzle-orm')
const { db, sql } = await import('@/db/client')
const { adminUsers, purchaseOrders, purchaseReconciliations } = await import('@/db/schema')
const { appendAuditLog } = await import('@/modules/audit/service')
const { getServerEnvironment } = await import('@/config/env')
const { listStoreConfiguration, saveStoreConfiguration } = await import(
  '@/modules/system-parameters/service'
)

try {
  const env = getServerEnvironment()
  if (!paymentEnvironmentAllowed(env.APP_ENV, env.WECHAT_VIRTUAL_PAYMENT_ENVIRONMENT))
    throw new Error('Application and payment environment do not match')
  const [admin] = await db.select().from(adminUsers).where(eq(adminUsers.id, values['admin-id']))
  if (admin?.role !== 'admin') throw new Error('Administrator not found')
  const actor = {
    adminUserId: admin.id,
    role: 'admin' as const,
    requestId: `store-${randomUUID()}`,
  }
  if (values.file) {
    const next = storeConfigurationSchema.parse(JSON.parse(await readFile(values.file, 'utf8')))
    const current = await listStoreConfiguration(actor)
    console.info(
      JSON.stringify({
        apply: values.apply,
        environment: env.APP_ENV,
        current: current.value,
        next,
      }),
    )
    if (values.apply) await saveStoreConfiguration(actor, next, current.revision)
  } else {
    const [order] = await db
      .select()
      .from(purchaseOrders)
      .where(eq(purchaseOrders.id, values['retry-order'] ?? ''))
    if (
      order?.environment !== env.WECHAT_VIRTUAL_PAYMENT_ENVIRONMENT ||
      order.applicationEnvironment !== env.APP_ENV
    )
      throw new Error('Order not found in the selected payment environment')
    console.info(
      JSON.stringify({
        apply: values.apply,
        orderId: order.id,
        outTradeNo: order.outTradeNo,
        action: 'retry_reconciliation',
      }),
    )
    if (values.apply)
      await db.transaction(async (tx) => {
        const rows = await tx
          .update(purchaseReconciliations)
          .set({ attempts: 0, availableAt: new Date(), lastFailureCode: null })
          .where(
            and(
              eq(purchaseReconciliations.orderId, order.id),
              isNull(purchaseReconciliations.lockedAt),
              isNull(purchaseReconciliations.completedAt),
            ),
          )
          .returning()
        if (!rows.length) throw new Error('Reconciliation is locked or complete')
        await appendAuditLog(
          actor,
          {
            action: 'purchase.reconciliationRetry',
            targetType: 'purchaseOrder',
            targetId: order.id,
            metadata: { outTradeNo: order.outTradeNo },
          },
          tx,
        )
      })
  }
} catch {
  console.error('Store operation failed; verify payment environment, administrator and input.')
  process.exitCode = 1
} finally {
  await sql.end({ timeout: 5 })
}
