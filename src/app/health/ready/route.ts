import { db } from '@/db/client'
import { apiError, apiOk } from '@/lib/api-response'
import { assertBusinessCalendar } from '@/modules/learning-facts/calendar-state'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    await assertBusinessCalendar(db)
    return apiOk({ status: 'ready' })
  } catch {
    return apiError('SERVICE_NOT_READY', 'The database connection is not ready.', 503)
  }
}
