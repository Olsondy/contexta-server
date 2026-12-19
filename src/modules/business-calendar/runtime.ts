import { sql } from '@/db/client'
import { initializeRuntimeTimeZone } from '@/lib/business-calendar'

export async function initializeBusinessCalendarRuntime() {
  const [state] = await sql<{ time_zone: string }[]>`
    select time_zone from business_calendar_state
    where id = 1 and exists (
      select 1 from pg_timezone_names where name = business_calendar_state.time_zone
    )
  `
  if (!state) throw new Error('业务时区不可用，请检查数据库配置')
  initializeRuntimeTimeZone(state.time_zone)
}
