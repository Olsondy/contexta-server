import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { link, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import type { MultipartTransferStorage, PresignedObjectAccess, TransferUpload } from './provider'
import { assertObjectKey, ObjectStorageError, transferByteStream } from './provider'
import { maxTransferParts, transferPartBytes } from './transfer-limits'

export type LocalTransferPart = { uploadId: string; part: number; size: number }

export function isLocalTransferPart(input: LocalTransferPart) {
  return (
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(input.uploadId) &&
    Number.isInteger(input.part) &&
    input.part >= 1 &&
    input.part <= maxTransferParts &&
    Number.isInteger(input.size) &&
    input.size >= 1 &&
    input.size <= transferPartBytes
  )
}

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === 'ENOENT'
}

function facts(file: Awaited<ReturnType<typeof open>>, number: number) {
  return file.stat({ bigint: true }).then((info) => ({
    number,
    size: Number(info.size),
    etag: `"${info.ino}-${info.mtimeNs}"`,
  }))
}

export function localMultipartTransfer(input: {
  uploadRoot: string
  objectPath: (key: string) => string
  sign: (key: string, part: LocalTransferPart) => PresignedObjectAccess
  mapError: (error: unknown) => ObjectStorageError
}): MultipartTransferStorage {
  const { uploadRoot, objectPath, sign, mapError } = input
  return {
    create(objectKey) {
      return run(async () => {
        assertObjectKey(objectKey)
        const uploadId = randomUUID()
        const directory = join(uploadRoot, uploadId)
        await mkdir(uploadRoot, { recursive: true })
        await mkdir(directory)
        try {
          await writeFile(join(directory, 'object-key'), objectKey, { flag: 'wx' })
        } catch (error) {
          await rm(directory, { recursive: true, force: true })
          throw error
        }
        return uploadId
      })
    },
    list(upload) {
      return run(async () => {
        const directory = await existingUpload(upload)
        const numbers = (await readdir(directory))
          .filter((file) => /^part-\d+$/u.test(file))
          .map((file) => Number(file.slice(5)))
        const parts = []
        for (const number of numbers) {
          const file = await open(partPath(directory, number), 'r')
          try {
            parts.push(await facts(file, number))
          } finally {
            await file.close()
          }
        }
        return parts
      })
    },
    sign(upload, part, size) {
      return run(async () => {
        const access = { uploadId: upload.uploadId, part, size }
        if (!isLocalTransferPart(access)) throw invalid('Invalid transfer part')
        await existingUpload(upload)
        return sign(upload.objectKey, access)
      })
    },
    putPart(upload, part, size, body) {
      return run(async () => {
        if (!isLocalTransferPart({ uploadId: upload.uploadId, part, size }))
          throw invalid('Invalid transfer part')
        const directory = await existingUpload(upload)
        const target = partPath(directory, part)
        const temporary = `${target}.${randomUUID()}.tmp`
        let received = 0
        try {
          await pipeline(
            Readable.fromWeb(body as NodeReadableStream<Uint8Array>),
            async function* (chunks: AsyncIterable<Buffer>) {
              for await (const chunk of chunks) {
                received += chunk.length
                if (received > size) throw invalid('Transfer part exceeds its signed size')
                yield chunk
              }
            },
            createWriteStream(temporary, { flags: 'wx' }),
          )
          if (received !== size) throw invalid('Transfer part differs from its signed size')
          await rename(temporary, target)
        } finally {
          await rm(temporary, { force: true })
        }
      })
    },
    complete(upload, parts) {
      return run(async () => {
        const directory = await existingUpload(upload)
        const target = objectPath(upload.objectKey)
        const temporary = join(directory, 'completed.tmp')
        await mkdir(dirname(target), { recursive: true })
        try {
          await pipeline(
            Readable.from(
              (async function* () {
                for (const part of parts) {
                  const file = await open(partPath(directory, part.number), 'r')
                  try {
                    const current = await facts(file, part.number)
                    if (current.size !== part.size || current.etag !== part.etag) {
                      throw new ObjectStorageError({
                        category: 'conflict',
                        message: 'Transfer part changed before completion',
                      })
                    }
                    yield* file.createReadStream({ autoClose: false })
                  } finally {
                    await file.close()
                  }
                }
              })(),
            ),
            createWriteStream(temporary, { flags: 'w' }),
          )
          await link(temporary, target)
        } finally {
          await rm(temporary, { force: true })
        }
        await rm(directory, { recursive: true, force: true })
      })
    },
    abort(upload) {
      return run(async () => {
        await rm(await existingUpload(upload), { recursive: true, force: true })
      })
    },
    async size(key) {
      try {
        return (await stat(objectPath(key))).size
      } catch (error) {
        if (missing(error)) return null
        throw mapError(error)
      }
    },
    read(key, range) {
      return run(async () => {
        const path = objectPath(key)
        const size = (await stat(path)).size
        if (range && (range.start < 0 || range.start > range.end || range.end >= size))
          throw invalid('Transfer range is out of bounds')
        return {
          stream: transferByteStream(createReadStream(path, range)),
          size: range ? range.end - range.start + 1 : size,
          contentType: extname(key) === '.zip' ? 'application/zip' : 'application/octet-stream',
        }
      })
    },
    open(key) {
      return run(async () => {
        const file = await open(objectPath(key), 'r')
        try {
          const { size } = await file.stat()
          return {
            size,
            contentType: extname(key) === '.zip' ? 'application/zip' : 'application/octet-stream',
            read: (offset, target) =>
              run(async () => {
                if (offset < 0 || offset + target.length > size)
                  throw invalid('Transfer range is out of bounds')
                let cursor = 0
                while (cursor < target.length) {
                  const { bytesRead } = await file.read(
                    target,
                    cursor,
                    target.length - cursor,
                    offset + cursor,
                  )
                  if (!bytesRead)
                    throw new ObjectStorageError({
                      category: 'integrity',
                      message: 'Transfer object ended unexpectedly',
                    })
                  cursor += bytesRead
                }
              }),
            close: () => file.close(),
          }
        } catch (error) {
          await file.close()
          throw error
        }
      })
    },
    delete(key) {
      return run(() => rm(objectPath(key), { force: true }))
    },
  }

  async function existingUpload({ uploadId, objectKey }: TransferUpload) {
    assertObjectKey(objectKey)
    if (!isLocalTransferPart({ uploadId, part: 1, size: 1 })) throw invalid('Invalid upload ID')
    const directory = join(uploadRoot, uploadId)
    if ((await readFile(join(directory, 'object-key'), 'utf8')) !== objectKey)
      throw new ObjectStorageError({ category: 'not_found', message: 'Transfer upload not found' })
    return directory
  }

  async function run<T>(operation: () => Promise<T>) {
    try {
      return await operation()
    } catch (error) {
      throw mapError(error)
    }
  }
}

function partPath(directory: string, number: number) {
  return join(directory, `part-${number}`)
}

function invalid(message: string) {
  return new ObjectStorageError({ category: 'invalid_request', message })
}
