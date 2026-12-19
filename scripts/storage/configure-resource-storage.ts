import 'dotenv/config'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import dotenv from 'dotenv'

const { values } = parseArgs({
  options: {
    apply: { type: 'boolean', default: false },
    'admin-id': { type: 'string' },
    'shared-assets-s3': { type: 'boolean', default: false },
    'migrate-references': { type: 'boolean', default: false },
    's3-env': { type: 'string' },
  },
  strict: true,
})

// This optional file supplies storage connections only; it cannot select a database or policy.
if (values['s3-env']) {
  const connections = dotenv.parse(await readFile(values['s3-env'], 'utf8'))
  for (const [key, value] of Object.entries(connections)) {
    if (key.startsWith('OBJECT_STORAGE_') && key !== 'OBJECT_STORAGE_BACKEND') {
      process.env[key] = value
    }
  }
}

const { and, eq } = await import('drizzle-orm')
const { db, sql } = await import('@/db/client')
const { ttsReferenceAssets, adminUsers } = await import('@/db/schema')
const { getServerEnvironment } = await import('@/config/env')
const { appendAuditLog } = await import('@/modules/audit/service')
const { getObjectStorageProvider, sha256Bytes } = await import('@/modules/object-storage')
const { validateReferenceAudio } = await import('@/modules/content/tts/audio-validation')
const { getStorageRoutingConfiguration, listStorageRouting, saveStorageRouting } = await import(
  '@/modules/system-parameters/service'
)

try {
  const environment = getServerEnvironment()
  if (values['shared-assets-s3'] && environment.APP_ENV !== 'local') {
    throw new Error('--shared-assets-s3 is restricted to the local environment')
  }
  if (values.apply && !values['admin-id']) throw new Error('--apply requires --admin-id')
  const [admin] = values['admin-id']
    ? await db.select().from(adminUsers).where(eq(adminUsers.id, values['admin-id']))
    : []
  if (values['admin-id'] && admin?.role !== 'admin') throw new Error('Administrator not found')
  const actor = {
    adminUserId: admin?.id ?? '',
    role: 'admin' as const,
    requestId: `resource-storage-${randomUUID()}`,
  }
  const current = await getStorageRoutingConfiguration()
  const next = values['shared-assets-s3']
    ? {
        ...current.overrides,
        tts_reference: 's3' as const,
        learner_avatar: 's3' as const,
        avatar_preset: 's3' as const,
      }
    : { ...current.overrides }
  for (const purpose of Object.keys(next) as (keyof typeof next)[]) {
    if (next[purpose] === current.defaultBackend) delete next[purpose]
  }
  console.log(
    JSON.stringify({
      apply: values.apply,
      environment: environment.APP_ENV,
      defaultBackend: current.defaultBackend,
      currentOverrides: current.overrides,
      nextOverrides: next,
    }),
  )

  if (values.apply && values['shared-assets-s3']) {
    const routing = await listStorageRouting(actor)
    await saveStorageRouting(
      actor,
      { defaultBackend: current.defaultBackend, overrides: next },
      routing.revision,
    )
  }

  if (values['migrate-references']) {
    const assets = await db.select().from(ttsReferenceAssets)
    for (const asset of assets) {
      if (asset.storageBackend === 's3') {
        console.log(JSON.stringify({ id: asset.id, status: 'already_s3' }))
        continue
      }
      try {
        const source = getObjectStorageProvider(asset.storageBackend)
        const object = await source.getObject({
          bucketRole: 'media',
          objectKey: asset.objectKey,
          expectedSha256: asset.sha256,
        })
        if (
          object.bytes.length !== asset.byteSize ||
          object.mimeType !== asset.mimeType ||
          sha256Bytes(object.bytes) !== asset.sha256
        )
          throw new Error('Source metadata or hash mismatch')
        validateReferenceAudio(object.bytes, asset.mimeType)
        if (values.apply) {
          // Hold the asset lock so cleanup cannot delete it while its location changes.
          await db.transaction(async (tx) => {
            const [locked] = await tx
              .select()
              .from(ttsReferenceAssets)
              .where(eq(ttsReferenceAssets.id, asset.id))
              .for('update')
            if (
              !locked ||
              locked.storageBackend !== asset.storageBackend ||
              locked.objectKey !== asset.objectKey ||
              locked.sha256 !== asset.sha256
            )
              throw new Error('Reference changed; rerun the preview')
            const target = getObjectStorageProvider('s3')
            await target.putImmutable({
              bucketRole: 'media',
              objectKey: asset.objectKey,
              bytes: object.bytes,
              mimeType: asset.mimeType,
            })
            const verified = await target.getObject({
              bucketRole: 'media',
              objectKey: asset.objectKey,
              expectedSha256: asset.sha256,
            })
            if (verified.bytes.length !== asset.byteSize || verified.mimeType !== asset.mimeType)
              throw new Error('Target metadata mismatch')
            await tx
              .update(ttsReferenceAssets)
              .set({ storageBackend: 's3' })
              .where(
                and(
                  eq(ttsReferenceAssets.id, asset.id),
                  eq(ttsReferenceAssets.storageBackend, asset.storageBackend),
                ),
              )
            await appendAuditLog(
              actor,
              {
                action: 'tts.reference.storage_migrated',
                targetType: 'tts_reference_asset',
                targetId: asset.id,
                metadata: {
                  oldBackend: asset.storageBackend,
                  newBackend: 's3',
                  objectKey: asset.objectKey,
                  sha256: asset.sha256,
                  byteSize: asset.byteSize,
                },
              },
              tx,
            )
          })
        }
        console.log(
          JSON.stringify({
            id: asset.id,
            status: values.apply ? 'migrated' : 'ready',
            sha256: asset.sha256,
          }),
        )
      } catch (error) {
        console.log(
          JSON.stringify({
            id: asset.id,
            status: 'skipped',
            error: error instanceof Error ? error.message : 'Unknown failure',
          }),
        )
        process.exitCode = 1
      }
    }
  }
} finally {
  await sql.end()
}
