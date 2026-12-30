import 'server-only'
import { createPrivateKey, generateKeyPairSync } from 'node:crypto'
import { and, desc, eq, isNull } from 'drizzle-orm'
import { z } from 'zod'
import type { ServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import {
  contentTransferReceiverKeys,
  contentTransferSenderKeys,
  contentTransferTargets,
} from '@/db/schema'
import { appendAuditLog, type DbHandle } from '@/modules/audit/service'
import {
  createProviderSecretCodec,
  ProviderSecretError,
} from '@/modules/content/generation/provider-secret'
import { type ExportActor, requireExport } from './export-access'
import type { ImportActor } from './import-service'
import { requireImport } from './import-service'
import { requestContentPush } from './push-client'
import { ContentPushError, pushTargetSchema } from './push-contracts'
import { decodePushPublicKey, pushOrigin } from './push-signature'

const codec = createProviderSecretCodec('contexta:content-transfer-sender-private-key:v1')

type Environment = ServerEnvironment['APP_ENV']

export async function readPushSettings(actor: ExportActor) {
  const environment = requireExport(actor)
  const [[sender], targets] = await Promise.all([
    db
      .select({
        fingerprint: contentTransferSenderKeys.fingerprint,
        publicKey: contentTransferSenderKeys.publicKey,
        createdAt: contentTransferSenderKeys.createdAt,
      })
      .from(contentTransferSenderKeys)
      .where(eq(contentTransferSenderKeys.environment, environment)),
    activePushTargets(environment),
  ])
  return {
    sender: sender ?? null,
    targets,
    configured: Boolean(process.env.PROVIDER_SECRET_ENCRYPTION_KEY),
  }
}

export function activePushTargets(environment: Environment, tx: DbHandle = db) {
  return tx
    .select({
      id: contentTransferTargets.id,
      name: contentTransferTargets.name,
      origin: contentTransferTargets.origin,
    })
    .from(contentTransferTargets)
    .where(
      and(
        eq(contentTransferTargets.environment, environment),
        isNull(contentTransferTargets.removedAt),
      ),
    )
    .orderBy(contentTransferTargets.name, contentTransferTargets.id)
}

export async function requirePushTarget(environment: Environment, id: string, tx: DbHandle = db) {
  const [target] = await tx
    .select({
      id: contentTransferTargets.id,
      name: contentTransferTargets.name,
      origin: contentTransferTargets.origin,
    })
    .from(contentTransferTargets)
    .where(
      and(
        eq(contentTransferTargets.id, z.uuid().parse(id)),
        eq(contentTransferTargets.environment, environment),
        isNull(contentTransferTargets.removedAt),
      ),
    )
  if (!target) throw new ContentPushError('not_found')
  return target
}

export async function rotatePushKey(previousFingerprint: string | null, actor: ExportActor) {
  const environment = requireExport(actor)
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const publicInfo = decodePushPublicKey(
    publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
  )
  let encryptedPrivateKey: string
  try {
    encryptedPrivateKey = codec.encrypt(
      privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url'),
    )
  } catch (error) {
    if (error instanceof ProviderSecretError) throw new ContentPushError('encryption')
    throw error
  }
  await db.transaction(async (tx) => {
    const next = {
      environment,
      fingerprint: publicInfo.fingerprint,
      publicKey: publicInfo.publicKey,
      encryptedPrivateKey,
      createdAt: new Date(),
    }
    // Return only the public fingerprint. This also prevents a stale confirmation from rotating a newer key.
    const [changed] = previousFingerprint
      ? await tx
          .update(contentTransferSenderKeys)
          .set(next)
          .where(
            and(
              eq(contentTransferSenderKeys.environment, environment),
              eq(contentTransferSenderKeys.fingerprint, previousFingerprint),
            ),
          )
          .returning({ fingerprint: contentTransferSenderKeys.fingerprint })
      : await tx
          .insert(contentTransferSenderKeys)
          .values(next)
          .onConflictDoNothing()
          .returning({ fingerprint: contentTransferSenderKeys.fingerprint })
    if (!changed) throw new ContentPushError('key_changed')
    await appendAuditLog(
      actor,
      {
        action: previousFingerprint
          ? 'content_transfer.sender_key_rotated'
          : 'content_transfer.sender_key_created',
        targetType: 'content_transfer_sender_key',
        targetId: changed.fingerprint,
      },
      tx,
    )
  })
}

export async function loadPushSigner(environment: Environment) {
  if (!process.env.PROVIDER_SECRET_ENCRYPTION_KEY) throw new ContentPushError('encryption')
  const [entry] = await db
    .select({
      fingerprint: contentTransferSenderKeys.fingerprint,
      envelope: contentTransferSenderKeys.encryptedPrivateKey,
    })
    .from(contentTransferSenderKeys)
    .where(eq(contentTransferSenderKeys.environment, environment))
  if (!entry) throw new ContentPushError('no_key')
  try {
    return {
      fingerprint: entry.fingerprint,
      key: createPrivateKey({
        key: Buffer.from(codec.decrypt(entry.envelope), 'base64url'),
        type: 'pkcs8',
        format: 'der',
      }),
    }
  } catch {
    throw new ContentPushError('encryption')
  }
}

export async function addPushTarget(input: unknown, actor: ExportActor) {
  const environment = requireExport(actor)
  const { origin: value, name } = pushTargetSchema.parse(input)
  const origin = pushOrigin(value, environment === 'test')
  return db.transaction(async (tx) => {
    const [target] = await tx
      .insert(contentTransferTargets)
      .values({ environment, origin, name })
      .onConflictDoNothing()
      .returning({ id: contentTransferTargets.id })
    if (!target) throw new ContentPushError('target_exists')
    await appendAuditLog(
      actor,
      {
        action: 'content_transfer.target_added',
        targetType: 'content_transfer_target',
        targetId: target.id,
        metadata: { name, origin },
      },
      tx,
    )
    return target
  })
}

export async function removePushTarget(id: string, actor: ExportActor) {
  const environment = requireExport(actor)
  return db.transaction(async (tx) => {
    const [target] = await tx
      .update(contentTransferTargets)
      .set({ removedAt: new Date() })
      .where(
        and(
          eq(contentTransferTargets.id, z.uuid().parse(id)),
          eq(contentTransferTargets.environment, environment),
          isNull(contentTransferTargets.removedAt),
        ),
      )
      .returning({ id: contentTransferTargets.id, name: contentTransferTargets.name })
    if (!target) throw new ContentPushError('not_found')
    await appendAuditLog(
      actor,
      {
        action: 'content_transfer.target_removed',
        targetType: 'content_transfer_target',
        targetId: target.id,
        metadata: { name: target.name },
      },
      tx,
    )
  })
}

export async function testPushTarget(id: string, actor: ExportActor) {
  const environment = requireExport(actor)
  const target = await requirePushTarget(environment, id)
  const signer = await loadPushSigner(environment)
  const result = await requestContentPush(target.origin, signer, 'GET', '/ping')
  if (!z.object({ ok: z.literal(true) }).safeParse(result).success)
    throw new ContentPushError('unavailable')
}

export function readReceiverKeys(actor: ImportActor) {
  const environment = requireImport(actor)
  return db
    .select({
      id: contentTransferReceiverKeys.id,
      name: contentTransferReceiverKeys.name,
      fingerprint: contentTransferReceiverKeys.fingerprint,
      publicKey: contentTransferReceiverKeys.publicKey,
      lastUsedAt: contentTransferReceiverKeys.lastUsedAt,
      revokedAt: contentTransferReceiverKeys.revokedAt,
    })
    .from(contentTransferReceiverKeys)
    .where(eq(contentTransferReceiverKeys.environment, environment))
    .orderBy(desc(contentTransferReceiverKeys.createdAt))
}

export async function registerReceiverKey(input: unknown, actor: ImportActor) {
  const environment = requireImport(actor)
  const value = z
    .object({
      name: z.string().trim().min(1).max(80),
      publicKey: z.string().trim().min(1).max(512),
    })
    .parse(input)
  const { fingerprint, publicKey } = decodePushPublicKey(value.publicKey)
  return db.transaction(async (tx) => {
    const [entry] = await tx
      .insert(contentTransferReceiverKeys)
      .values({
        environment,
        name: value.name,
        fingerprint,
        publicKey,
        registeredBy: actor.adminUserId,
      })
      .onConflictDoNothing()
      .returning({ id: contentTransferReceiverKeys.id })
    if (!entry) throw new ContentPushError('key_exists')
    await appendAuditLog(
      actor,
      {
        action: 'content_transfer.receiver_key_registered',
        targetType: 'content_transfer_receiver_key',
        targetId: entry.id,
        metadata: { name: value.name, fingerprint },
      },
      tx,
    )
    return entry
  })
}

export async function revokeReceiverKey(id: string, actor: ImportActor) {
  const environment = requireImport(actor)
  return db.transaction(async (tx) => {
    const [entry] = await tx
      .update(contentTransferReceiverKeys)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(contentTransferReceiverKeys.id, z.uuid().parse(id)),
          eq(contentTransferReceiverKeys.environment, environment),
          isNull(contentTransferReceiverKeys.revokedAt),
        ),
      )
      .returning({ id: contentTransferReceiverKeys.id })
    if (!entry) throw new ContentPushError('not_found')
    await appendAuditLog(
      actor,
      {
        action: 'content_transfer.receiver_key_revoked',
        targetType: 'content_transfer_receiver_key',
        targetId: entry.id,
      },
      tx,
    )
  })
}
