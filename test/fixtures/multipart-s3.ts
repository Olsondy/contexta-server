import { createReadStream, createWriteStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

type Part = { file: string; size: number }
type Upload = { id: string; parts: Map<number, Part> }

/** Local S3 wire fixture. Bytes are streamed to the test directory so the fixture can serve large packages. */
export async function multipartS3Fixture(directory: string, options?: { writable?: boolean }) {
  const uploads = new Map<string, Upload>()
  const objects = new Map<string, Part[]>()
  const metadata = new Map<string, { mimeType: string; sha256: string }>()
  const putParts: number[] = []
  const partHeaders: IncomingMessage['headers'][] = []
  const mediaWrites: string[] = []
  const aborted: string[] = []
  const errors: unknown[] = []
  let sequence = 0
  let failPart: number | undefined
  let pauseMedia: (() => void) | undefined

  function xml(response: ServerResponse, value: string, status = 200) {
    response.writeHead(status, { 'Content-Type': 'application/xml' }).end(value)
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const key = url.pathname
    const upload = uploads.get(key)
    const uploadId = url.searchParams.get('uploadId')
    if (request.method === 'POST' && url.searchParams.has('uploads')) {
      const id = String(++sequence)
      uploads.set(key, { id, parts: new Map() })
      return xml(
        response,
        `<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`,
      )
    }
    if (uploadId) {
      if (!upload || upload.id !== uploadId)
        return xml(response, '<Error><Code>NoSuchUpload</Code></Error>', 404)
      if (request.method === 'PUT') {
        const part = Number(url.searchParams.get('partNumber'))
        if (part === failPart) {
          request.resume()
          return response.writeHead(503).end()
        }
        const file = join(directory, `object-${uploadId}-${part}`)
        await pipeline(request, createWriteStream(file))
        upload.parts.set(part, { file, size: (await stat(file)).size })
        putParts.push(part)
        partHeaders.push(request.headers)
        return response.writeHead(200, { ETag: `"${part}"` }).end()
      }
      if (request.method === 'GET') {
        // Deliberately exercise pagination and ListParts as the authority for uploaded chunks.
        const marker = Number(url.searchParams.get('part-number-marker') ?? 0)
        const parts = [...upload.parts]
          .sort(([a], [b]) => a - b)
          .filter(([number]) => number > marker)
        const body = parts
          .slice(0, 5)
          .map(
            ([number, { size }]) =>
              `<Part><PartNumber>${number}</PartNumber><ETag>"${number}"</ETag><Size>${size}</Size></Part>`,
          )
          .join('')
        const next = parts[4]?.[0]
        return xml(
          response,
          `<ListPartsResult><IsTruncated>${parts.length > 5}</IsTruncated><NextPartNumberMarker>${next ?? ''}</NextPartNumberMarker>${body}</ListPartsResult>`,
        )
      }
      if (request.method === 'POST') {
        const chunks = []
        for await (const chunk of request) chunks.push(chunk)
        const submitted = Buffer.concat(chunks).toString()
        const numbers = [...submitted.matchAll(/<PartNumber>(\d+)<\/PartNumber>/gu)].map((part) =>
          Number(part[1]),
        )
        const parts = numbers.map((number) => {
          const part = upload.parts.get(number)
          if (!part) throw new Error('Completion listed a missing part')
          return part
        })
        objects.set(key, parts)
        uploads.delete(key)
        return xml(
          response,
          '<CompleteMultipartUploadResult><ETag>"complete"</ETag></CompleteMultipartUploadResult>',
        )
      }
      if (request.method === 'DELETE') {
        aborted.push(key)
        uploads.delete(key)
        return response.writeHead(204).end()
      }
    }
    const parts = objects.get(key)
    if (request.method === 'DELETE') {
      objects.delete(key)
      if (key.startsWith('/media/')) mediaWrites.push(key)
      return response.writeHead(204).end()
    }
    if (request.method === 'PUT') {
      if (key.startsWith('/media/')) {
        mediaWrites.push(key)
        if (pauseMedia) {
          pauseMedia()
          request.resume()
          return
        }
      }
      if (!options?.writable) {
        request.resume()
        return response.writeHead(403).end()
      }
      const file = join(directory, `put-${++sequence}`)
      await pipeline(request, createWriteStream(file))
      objects.set(key, [{ file, size: (await stat(file)).size }])
      metadata.set(key, {
        mimeType: request.headers['content-type'] ?? 'application/octet-stream',
        sha256: String(request.headers['x-amz-meta-sha256'] ?? ''),
      })
      return response.writeHead(200, { ETag: '"immutable"' }).end()
    }
    if (!parts) return xml(response, '<Error><Code>NoSuchKey</Code></Error>', 404)
    const size = parts.reduce((sum, part) => sum + part.size, 0)
    const range = /^bytes=(\d+)-(\d+)$/u.exec(request.headers.range ?? '')
    const start = range ? Number(range[1]) : 0
    const end = range ? Number(range[2]) : size - 1
    response.writeHead(range ? 206 : 200, {
      'Content-Length': end - start + 1,
      'Content-Type': metadata.get(key)?.mimeType ?? 'application/octet-stream',
      ...(metadata.get(key) ? { 'x-amz-meta-sha256': metadata.get(key)?.sha256 } : {}),
      ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
    })
    if (request.method === 'GET') {
      async function* rangedParts(parts: Part[]) {
        let offset = 0
        for (const part of parts) {
          const from = Math.max(0, start - offset)
          const to = Math.min(part.size - 1, end - offset)
          offset += part.size
          if (from <= to) {
            for await (const chunk of createReadStream(part.file, { start: from, end: to }))
              yield chunk
          }
        }
      }
      await pipeline(Readable.from(rangedParts(parts)), response)
      return
    }
    response.end()
  }

  const server = createServer((request, response) => {
    void handle(request, response).catch((error) => {
      errors.push(error)
      response.destroy()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('S3 fixture failed to bind')
  return {
    endpoint: `http://127.0.0.1:${address.port}`,
    putParts,
    partHeaders,
    mediaWrites,
    aborted,
    errors,
    pauseMediaWrite() {
      return new Promise<void>((resolve) => {
        pauseMedia = resolve
      })
    },
    resumeMediaWrites() {
      pauseMedia = undefined
    },
    rejectPart(number?: number) {
      failPart = number
    },
    async provideObject(path: string, file: string, facts: { mimeType: string; sha256: string }) {
      objects.set(path, [{ file, size: (await stat(file)).size }])
      metadata.set(path, facts)
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections()
        server.close((error) => (error ? reject(error) : resolve()))
      }),
  }
}
