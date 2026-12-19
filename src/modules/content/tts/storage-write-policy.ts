import { ContentServiceError } from '@/modules/content/service-contracts'
import {
  assertObjectStorageWritable,
  ObjectStorageError,
  type ObjectStorageProvider,
} from '@/modules/object-storage'

export async function ensureTtsStorageWritable(storage: ObjectStorageProvider): Promise<void> {
  try {
    await assertObjectStorageWritable(storage)
  } catch (error) {
    if (error instanceof ObjectStorageError && error.category === 'unavailable') {
      throw new ContentServiceError(error.message, 'INVALID_STATE')
    }
    throw error
  }
}
