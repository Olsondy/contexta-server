import 'server-only'
import { and, eq } from 'drizzle-orm'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import { adminUsers, contentTransferPushNonces, contentTransferReceiverKeys } from '@/db/schema'
import type { DbHandle } from '@/modules/audit/service'
import { contentTransferAccess } from './access'
import { ContentPushError } from './push-contracts'
import { pushOrigin, readPushSignature } from './push-signature'

export type PushOwner = { keyId: string }

async function receiver(
  tx: DbHandle,
  environment: ReturnType<typeof getServerEnvironment>['APP_ENV'],
  lookup: { keyId: string } | { fingerprint: string },
) {
  const [entry] = await tx
    .select({
      key: contentTransferReceiverKeys,
      admin: { adminUserId: adminUsers.id, role: adminUsers.role, banned: adminUsers.banned },
    })
    .from(contentTransferReceiverKeys)
    .innerJoin(adminUsers, eq(adminUsers.id, contentTransferReceiverKeys.registeredBy))
    .where(
      and(
        eq(contentTransferReceiverKeys.environment, environment),
        'keyId' in lookup
          ? eq(contentTransferReceiverKeys.id, lookup.keyId)
          : eq(contentTransferReceiverKeys.fingerprint, lookup.fingerprint),
      ),
    )
    // An import holds a share lock on its admin for a whole wordbook, so leave that row unlocked.
    .for('update', { of: contentTransferReceiverKeys })
  if (
    !entry ||
    entry.key.revokedAt ||
    entry.admin.banned ||
    !contentTransferAccess(environment, entry.admin.role).canImport
  )
    throw new ContentPushError('authentication')
  return entry
}

export async function lockPushOwner(tx: DbHandle, keyId: string) {
  return receiver(tx, getServerEnvironment().APP_ENV, { keyId })
}

export async function authenticateContentPush(request: Request, payload: Uint8Array) {
  const { APP_ENV: environment, BETTER_AUTH_URL } = getServerEnvironment()
  if (!contentTransferAccess(environment, 'admin').canImport)
    throw new ContentPushError('not_found')
  const target = pushOrigin(new URL(BETTER_AUTH_URL).origin, environment === 'test')
  const signature = readPushSignature(request, payload, target)
  return db.transaction(async (tx) => {
    const { key, admin } = await receiver(tx, environment, { fingerprint: signature.fingerprint })
    if (!signature.verifies(key.publicKey)) throw new ContentPushError('authentication')
    const [nonce] = await tx
      .insert(contentTransferPushNonces)
      .values({
        keyId: key.id,
        nonce: signature.nonce,
        expiresAt: signature.expiresAt,
      })
      .onConflictDoNothing()
      .returning({ nonce: contentTransferPushNonces.nonce })
    // A request may have waited for another transaction or for expiry cleanup.
    if (+signature.expiresAt <= Date.now()) throw new ContentPushError('expired_signature')
    if (!nonce) throw new ContentPushError('replay')
    await tx
      .update(contentTransferReceiverKeys)
      .set({ lastUsedAt: new Date() })
      .where(eq(contentTransferReceiverKeys.id, key.id))
    return { actor: { adminUserId: admin.adminUserId, role: admin.role }, owner: { keyId: key.id } }
  })
}
