'use server'

import { requireAdminSession } from '@/modules/auth/service'
import { type AdminObjectLookup, lookupAdminObject } from '@/modules/lookup/service'

/** Resolves a pasted ID inside the command panel (ADR 0054); same rules as the lookup page. */
export async function lookupAdminObjectAction(rawId: unknown): Promise<AdminObjectLookup> {
  const session = await requireAdminSession()
  return lookupAdminObject(typeof rawId === 'string' ? rawId.trim() : rawId, {
    role: session.user.role,
  })
}
