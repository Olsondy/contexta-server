import { z } from 'zod'
import { validateTimeZone } from '@/lib/business-calendar'

export const ianaTimeZoneSchema = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (value) => {
      try {
        validateTimeZone(value)
        return true
      } catch {
        return false
      }
    },
    { message: 'Expected a valid IANA timezone identifier' },
  )
  .describe('IANA timezone of the server business calendar, for example UTC or America/New_York')
