import type { ServerEnvironment } from '@/config/env'
import type {
  MultipartTransferStorage,
  TransferPart,
  TransferUpload,
} from '@/modules/object-storage'
import { transferPartBytes } from './import-contracts'

export class ContentUploadError extends Error {}

export function importObjectKey(environment: ServerEnvironment['APP_ENV'], packageId: string) {
  return `content-transfer/${environment}/${packageId}.ctxa`
}

export function partSize(size: number, number: number) {
  const remaining = size - (number - 1) * transferPartBytes
  if (!Number.isInteger(number) || number < 1 || remaining <= 0)
    throw new ContentUploadError('上传分块编号无效。')
  return Math.min(remaining, transferPartBytes)
}

export async function receivedTransferParts(
  storage: MultipartTransferStorage,
  upload: TransferUpload,
  expectedBytes: number,
) {
  const count = Math.ceil(expectedBytes / transferPartBytes)
  return (await storage.list(upload))
    .filter(
      (part) =>
        part.number >= 1 &&
        part.number <= count &&
        part.size === partSize(expectedBytes, part.number),
    )
    .sort((a, b) => a.number - b.number)
}

export async function completeTransferUpload(
  storage: MultipartTransferStorage,
  upload: TransferUpload,
  expectedBytes: number,
) {
  const { objectKey } = upload
  // A response lost after S3 completion can be retried against the same server-owned key.
  if ((await storage.size(objectKey)) === null) {
    const parts: TransferPart[] = await receivedTransferParts(storage, upload, expectedBytes)
    if (
      parts.length !== Math.ceil(expectedBytes / transferPartBytes) ||
      parts.some(({ number }, index) => number !== index + 1)
    )
      throw new ContentUploadError('内容包尚未传完整，请继续上传缺少的分块。')
    await storage.complete(upload, parts)
  }
  const size = await storage.size(objectKey)
  if (size === null || size !== expectedBytes)
    throw new ContentUploadError('存储中的内容包大小不符，请重新选择内容包。')
  return size
}
