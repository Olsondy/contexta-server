import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import postgres from 'postgres'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createDeterministicFakeWav } from '@/lib/fakes/deterministic-audio'

const local = vi.hoisted(() => ({ root: '' }))
vi.mock('@/config/env', async (original) => {
  const actual = await original<typeof import('@/config/env')>()
  return {
    ...actual,
    getServerEnvironment: () => ({
      ...actual.getServerEnvironment(),
      APP_ENV: 'local',
      OBJECT_STORAGE_BACKEND: 'local',
      OBJECT_STORAGE_LOCAL_ROOT: local.root,
      OBJECT_STORAGE_ENDPOINT: 'https://objects.example.com',
      OBJECT_STORAGE_REGION: 'garage',
      OBJECT_STORAGE_MEDIA_BUCKET: 'local-media',
      OBJECT_STORAGE_MEDIA_ACCESS_KEY_ID: 'test',
      OBJECT_STORAGE_MEDIA_SECRET_ACCESS_KEY: 'test',
      OBJECT_STORAGE_TRANSFER_BUCKET: 'local-transfer',
      OBJECT_STORAGE_TRANSFER_ACCESS_KEY_ID: 'test',
      OBJECT_STORAGE_TRANSFER_SECRET_ACCESS_KEY: 'test',
    }),
  }
})
vi.mock('@/modules/object-storage/s3-provider', async () => {
  const { FakeObjectStorageProvider } = await import('@/modules/object-storage/fake-provider')
  return {
    S3CompatibleObjectStorageProvider: class extends FakeObjectStorageProvider {
      constructor() {
        super()
        Object.defineProperty(this, 'adapterKey', { value: 's3' })
      }
    },
  }
})

const url = process.env.DATABASE_URL
if (!url || new URL(url).pathname !== '/contexta_test') throw new Error('Requires contexta_test')
const sql = postgres(url, { max: 1 })
const key = 'storage.resource_overrides'
const references: string[] = []
let saved: { value: unknown; revision: number } | undefined
let adminId = ''

beforeAll(async () => {
  local.root = await mkdtemp(join(tmpdir(), 'contexta-reference-routing-'))
  ;[saved] = await sql`select value, revision from system_parameter_overrides where key=${key}`
  const [admin] = await sql`select id from admin_users where role='admin' limit 1`
  if (!admin) throw new Error('Missing test admin')
  adminId = admin.id
  await sql`delete from system_parameter_overrides where key=${key}`
})

afterAll(async () => {
  await sql`delete from tts_reference_assets where id=any(${references}::uuid[])`
  await sql`delete from system_parameter_overrides where key=${key}`
  if (saved) {
    await sql`insert into system_parameter_overrides(key,value,revision)
      values(${key},${JSON.stringify(saved.value)}::jsonb,${saved.revision})`
  }
  await sql.end()
  await (await import('@/db/client')).sql.end()
  await rm(local.root, { recursive: true, force: true })
})

it('shares new reference audio through S3 and reads old local references after policy changes', async () => {
  const { uploadTtsReference, loadTtsReference } = await import(
    '@/modules/content/tts/reference-audio'
  )
  const { getResourceStorageProvider, getObjectStorageProvider } = await import(
    '@/modules/object-storage'
  )
  const { saveStorageRouting, listStorageRouting } = await import(
    '@/modules/system-parameters/service'
  )
  const actor = { adminUserId: adminId, role: 'admin' as const, requestId: randomUUID() }
  // An empty override uses the same global local backend as content.
  await saveStorageRouting(actor, { defaultBackend: 'local', overrides: {} }, null)
  const old = await uploadTtsReference(
    {
      bytes: createDeterministicFakeWav('old-reference'),
      mimeType: 'audio/wav',
      fileName: 'old.wav',
    },
    actor,
  )
  references.push(old.id)
  const current = await listStorageRouting(actor)
  await saveStorageRouting(
    actor,
    { defaultBackend: 'local', overrides: { tts_reference: 's3', learner_avatar: 's3' } },
    current.revision,
  )
  const shared = await uploadTtsReference(
    {
      bytes: createDeterministicFakeWav('shared-reference'),
      mimeType: 'audio/wav',
      fileName: 'shared.wav',
    },
    actor,
  )
  references.push(shared.id)
  const oldAsset = (await loadTtsReference(old.id, old.sha256)).asset
  const sharedAsset = (await loadTtsReference(shared.id, shared.sha256)).asset
  expect(oldAsset.storageBackend).toBe('local')
  expect(sharedAsset.storageBackend).toBe('s3')
  expect((await getResourceStorageProvider('content')).adapterKey).toBe('local')
  expect((await getResourceStorageProvider('tts_reference')).adapterKey).toBe('s3')

  // Cleanup must delete each abandoned upload from its recorded backend, not today's route.
  await sql`update tts_reference_assets set created_at='2020-01-01' where id=any(${references}::uuid[])`
  const { runStorageCleanup } = await import('../scripts/storage/maintenance')
  await runStorageCleanup({ now: new Date('2020-02-01') })
  await expect(loadTtsReference(old.id)).rejects.toMatchObject({ code: 'INVALID_STATE' })
  await expect(loadTtsReference(shared.id)).rejects.toMatchObject({ code: 'INVALID_STATE' })
  for (const asset of [oldAsset, sharedAsset]) {
    await expect(
      getObjectStorageProvider(asset.storageBackend).getMetadata({
        bucketRole: 'media',
        objectKey: asset.objectKey,
      }),
    ).rejects.toMatchObject({ category: 'not_found' })
  }
})
