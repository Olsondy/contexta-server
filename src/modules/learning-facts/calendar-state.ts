import { sql } from 'drizzle-orm'
import type { db } from '@/db/client'
import { getSystemTimeZone } from '@/lib/business-calendar'
import type { DbTransaction } from '@/modules/audit/service'

export async function assertBusinessCalendar(handle: DbTransaction | typeof db) {
  const [state] = await handle.execute<{ timeZone: string }>(sql`
    select time_zone as "timeZone" from business_calendar_state where id = 1
      and exists (select 1 from pg_timezone_names where name = ${getSystemTimeZone()})
  `)
  if (state?.timeZone !== getSystemTimeZone()) {
    throw new Error('业务时区尚未迁移，请运行 calendar:migrate 后再启用学习服务')
  }
}

export async function lockBusinessCalendar(tx: DbTransaction) {
  await tx.execute(
    sql`select pg_advisory_xact_lock_shared(hashtextextended('business-calendar', 0))`,
  )
  await assertBusinessCalendar(tx)
}
