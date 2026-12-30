import { openAsBlob } from 'node:fs'
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { uploadMissingTransferParts } from '@/modules/content-transfer/browser-upload'
import { transferPartBytes } from '@/modules/content-transfer/import-contracts'
import { completeTransferUpload, receivedTransferParts } from '@/modules/content-transfer/multipart'
import { S3CompatibleObjectStorageProvider } from '@/modules/object-storage'
import { multipartS3Fixture } from './fixtures/multipart-s3'

it('resumes a transfer exceeding 256 MiB from authoritative paginated S3 parts', async () => {
  await mkdir(resolve('.local'), { recursive: true })
  const directory = await mkdtemp(resolve('.local/multipart-test-'))
  const fixture = await multipartS3Fixture(directory)
  try {
    const path = resolve(directory, 'large.ctxa')
    const size = 16 * transferPartBytes + 127
    await writeFile(path, 'contexta-content-archive.v1\n')
    await truncate(path, size)
    const file = await openAsBlob(path)
    const provider = new S3CompatibleObjectStorageProvider({
      endpoint: fixture.endpoint,
      internalEndpoint: fixture.endpoint,
      region: 'garage',
      media: { bucket: 'media', accessKeyId: 'test-media', secretAccessKey: 'test-media' },
      transfer: {
        bucket: 'transfer',
        accessKeyId: 'test-transfer',
        secretAccessKey: 'test-transfer',
      },
      getUrlTtlSeconds: 60,
      putUrlTtlSeconds: 60,
    }).multipartTransfer
    const objectKey = 'content-transfer/test/large.ctxa'
    const upload = { objectKey, uploadId: await provider.create(objectKey) }
    const sign = async (part: number) => {
      const { url } = await provider.sign(
        upload,
        part,
        Math.min(transferPartBytes, size - (part - 1) * transferPartBytes),
      )
      expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe('60')
      return url
    }
    fixture.rejectPart(8)
    await expect(uploadMissingTransferParts(file, [], sign, () => {})).rejects.toThrow(
      '分块上传失败',
    )
    await expect(completeTransferUpload(provider, upload, size)).rejects.toThrow('尚未传完整')
    const uploaded = await receivedTransferParts(provider, upload, size)
    expect(uploaded.map(({ number }) => number)).toEqual([1, 2, 3, 4, 5, 6, 7])
    fixture.rejectPart()
    const progress: number[] = []
    await uploadMissingTransferParts(
      file,
      uploaded.map(({ number }) => number),
      sign,
      (sent) => progress.push(sent),
    )
    expect(progress[0]).toBe(7 * transferPartBytes)
    expect(progress.at(-1)).toBe(size)
    expect(fixture.putParts).toEqual(Array.from({ length: 17 }, (_, index) => index + 1))
    await expect(completeTransferUpload(provider, upload, size)).resolves.toBe(size)
    await expect(completeTransferUpload(provider, upload, size)).resolves.toBe(size)
    expect(fixture.mediaWrites).toEqual([])
    expect(fixture.errors).toEqual([])
  } finally {
    await fixture.close()
    await rm(directory, { force: true, recursive: true })
  }
}, 30_000)
