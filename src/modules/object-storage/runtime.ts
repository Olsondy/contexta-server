import { getServerEnvironment } from '@/config/env'
import type { DbHandle } from '@/modules/audit/service'
import { FakeObjectStorageProvider } from './fake-provider'
import { LocalObjectStorageProvider } from './local-provider'
import type { ObjectStorageProvider } from './provider'
import {
  resolveResourceStorageBackend,
  type StorageBackend,
  type StoragePurpose,
} from './routing-policy'
import { S3CompatibleObjectStorageProvider } from './s3-provider'
import { CapacityGuardedObjectStorageProvider } from './write-guard'

const cachedProviders = new Map<string, ObjectStorageProvider>()

function required(value: string | undefined, name: string): string {
  if (!value) throw new Error(`${name} is required for S3-compatible object storage`)
  return value
}

/** Resolve recorded storage identities; policy selection belongs to the resource router. */
export function getObjectStorageProvider(backend?: string): ObjectStorageProvider {
  const environment = getServerEnvironment()
  const selected = backend ?? environment.OBJECT_STORAGE_BACKEND
  if (!['s3', 'local', 'fake'].includes(selected)) {
    throw new Error(`Unsupported object storage backend: ${selected}`)
  }
  if (selected === 'fake' && environment.APP_ENV !== 'test') {
    throw new Error(`Object storage backend ${selected} is not allowed in ${environment.APP_ENV}`)
  }
  const cached = cachedProviders.get(selected)
  if (cached) return cached
  let provider: ObjectStorageProvider
  if (selected === 's3') {
    provider = new S3CompatibleObjectStorageProvider({
      endpoint: required(environment.OBJECT_STORAGE_ENDPOINT, 'OBJECT_STORAGE_ENDPOINT'),
      internalEndpoint: environment.OBJECT_STORAGE_INTERNAL_ENDPOINT,
      region: required(environment.OBJECT_STORAGE_REGION, 'OBJECT_STORAGE_REGION'),
      media: {
        bucket: required(environment.OBJECT_STORAGE_MEDIA_BUCKET, 'OBJECT_STORAGE_MEDIA_BUCKET'),
        accessKeyId: required(
          environment.OBJECT_STORAGE_MEDIA_ACCESS_KEY_ID,
          'OBJECT_STORAGE_MEDIA_ACCESS_KEY_ID',
        ),
        secretAccessKey: required(
          environment.OBJECT_STORAGE_MEDIA_SECRET_ACCESS_KEY,
          'OBJECT_STORAGE_MEDIA_SECRET_ACCESS_KEY',
        ),
      },
      transfer: {
        bucket: required(
          environment.OBJECT_STORAGE_TRANSFER_BUCKET,
          'OBJECT_STORAGE_TRANSFER_BUCKET',
        ),
        accessKeyId: required(
          environment.OBJECT_STORAGE_TRANSFER_ACCESS_KEY_ID,
          'OBJECT_STORAGE_TRANSFER_ACCESS_KEY_ID',
        ),
        secretAccessKey: required(
          environment.OBJECT_STORAGE_TRANSFER_SECRET_ACCESS_KEY,
          'OBJECT_STORAGE_TRANSFER_SECRET_ACCESS_KEY',
        ),
      },
      getUrlTtlSeconds: environment.OBJECT_STORAGE_GET_URL_TTL_SECONDS,
      putUrlTtlSeconds: environment.OBJECT_STORAGE_PUT_URL_TTL_SECONDS,
    })
  } else if (selected === 'local') {
    provider = new LocalObjectStorageProvider({
      rootDirectory: environment.OBJECT_STORAGE_LOCAL_ROOT,
      // Signed URLs reach Client devices, so they use the public Client origin when one is set.
      origin: environment.CLIENT_API_ORIGIN ?? environment.BETTER_AUTH_URL,
      signingSecret: environment.BETTER_AUTH_SECRET,
      getUrlTtlSeconds: environment.OBJECT_STORAGE_GET_URL_TTL_SECONDS,
      putUrlTtlSeconds: environment.OBJECT_STORAGE_PUT_URL_TTL_SECONDS,
    })
  } else {
    provider = new FakeObjectStorageProvider()
  }
  const guarded =
    selected === 's3' && environment.OBJECT_STORAGE_WRITE_STATE_FILE
      ? new CapacityGuardedObjectStorageProvider(
          provider,
          environment.OBJECT_STORAGE_WRITE_STATE_FILE,
        )
      : provider
  cachedProviders.set(selected, guarded)
  return guarded
}

/** Resolve the current purpose route at the operation boundary. */
export async function getResourceStorageBackend(
  purpose: StoragePurpose,
  handle?: DbHandle,
): Promise<StorageBackend | 'fake'> {
  const { getStorageRoutingConfiguration } = await import('@/modules/system-parameters/service')
  const { defaultBackend, overrides } = await getStorageRoutingConfiguration(handle)
  return resolveResourceStorageBackend(
    purpose,
    overrides,
    getServerEnvironment().APP_ENV,
    defaultBackend,
  )
}

/** Only new writes follow policy. Reads and frozen jobs use their recorded backend. */
export async function getResourceStorageProvider(
  purpose: StoragePurpose,
  handle?: DbHandle,
): Promise<ObjectStorageProvider> {
  const backend = await getResourceStorageBackend(purpose, handle)
  return getObjectStorageProvider(backend)
}
