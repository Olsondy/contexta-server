import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import type { MultipartTransferStorage } from '@/modules/object-storage'
import { ContentMigrationError } from '../content-migration/failure'

export async function downloadTransferArchive(
  directory: string,
  multipart: MultipartTransferStorage,
  objectKey: string,
  size: number,
  progress: (fraction: number) => void,
) {
  await mkdir(directory, { mode: 0o700, recursive: true })
  const { bavail, bsize } = await statfs(directory)
  if (bavail * bsize < size)
    throw new ContentMigrationError('服务器暂存空间不足，请释放空间后重新检查。')
  const archive = join(directory, 'package.ctxa')
  const object = await multipart.read(objectKey)
  if (object.size !== size) {
    await object.stream.cancel()
    throw new ContentMigrationError('存储中的内容包长度与接收记录不一致。')
  }
  let bytes = 0
  const digest = createHash('sha256')
  const verify = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      try {
        bytes += chunk.length
        if (bytes > size) throw new ContentMigrationError('内容包超过接收时的大小。')
        digest.update(chunk)
        progress(bytes / size)
        callback(null, chunk)
      } catch (error) {
        callback(error as Error)
      }
    },
  })
  await pipeline(
    Readable.fromWeb(object.stream as NodeReadableStream<Uint8Array>),
    verify,
    createWriteStream(archive, { mode: 0o600 }),
  )
  if (bytes !== size) throw new ContentMigrationError('内容包下载不完整，请重新检查。')
  return { archive, sha256: digest.digest('hex') }
}
