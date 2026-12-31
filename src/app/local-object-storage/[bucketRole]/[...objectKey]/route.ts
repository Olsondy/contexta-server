import { getServerEnvironment } from '@/config/env'
import {
  getObjectStorageProvider,
  isLocalTransferPart,
  isObjectStorageMimeType,
  type LocalObjectStorageAccess,
  type ObjectStorageBucketRole,
  ObjectStorageError,
  type ObjectStorageMimeType,
  sha256Bytes,
  verifyLocalObjectStorageAccess,
} from '@/modules/object-storage'

export const runtime = 'nodejs'

const maxUploadBytes = 64 * 1_024 * 1_024

type RouteContext = {
  params: Promise<{ bucketRole: string; objectKey: string[] }>
}

function errorResponse(status: number, message: string): Response {
  return Response.json({ code: 'LOCAL_OBJECT_STORAGE_ERROR', message }, { status })
}

function bucketRole(value: string): ObjectStorageBucketRole | null {
  return value === 'media' || value === 'transfer' ? value : null
}

function mimeType(value: string | null): ObjectStorageMimeType | null {
  return isObjectStorageMimeType(value) ? value : null
}

async function accessFromRequest(
  request: Request,
  context: RouteContext,
  operation: 'GET' | 'PUT',
): Promise<LocalObjectStorageAccess | null> {
  const environment = getServerEnvironment()
  if (environment.APP_ENV !== 'local' && environment.APP_ENV !== 'test') return null
  const params = await context.params
  const role = bucketRole(params.bucketRole)
  const objectKey = params.objectKey.join('/')
  const url = new URL(request.url)
  const expiresAtSeconds = Number(url.searchParams.get('expires'))
  const signature = url.searchParams.get('signature') ?? ''
  const selectedMimeType = mimeType(url.searchParams.get('mimeType'))
  const sha256 = url.searchParams.get('sha256') ?? undefined
  const uploadId = url.searchParams.get('uploadId')
  const multipart =
    uploadId === null
      ? undefined
      : {
          uploadId,
          part: Number(url.searchParams.get('part')),
          size: Number(url.searchParams.get('size')),
        }
  if (
    !role ||
    objectKey.length === 0 ||
    !Number.isSafeInteger(expiresAtSeconds) ||
    (multipart
      ? operation !== 'PUT' || role !== 'transfer' || !isLocalTransferPart(multipart)
      : operation === 'PUT' && (!selectedMimeType || !sha256))
  ) {
    return null
  }
  const access: LocalObjectStorageAccess = {
    operation,
    bucketRole: role,
    objectKey,
    expiresAtSeconds,
    ...(selectedMimeType ? { mimeType: selectedMimeType } : {}),
    ...(sha256 ? { sha256 } : {}),
    ...(multipart ? { multipart } : {}),
  }
  return verifyLocalObjectStorageAccess({
    access,
    signature,
    signingSecret: environment.BETTER_AUTH_SECRET,
  })
    ? access
    : null
}

/**
 * iOS media playback probes with `Range: bytes=0-1` and gives up on a plain 200,
 * so a single byte range is honoured. Multiple ranges fall back to the whole object.
 */
function byteRange(
  header: string | null,
  size: number,
): { start: number; end: number } | 'invalid' | null {
  const match = header?.trim().match(/^bytes=(\d*)-(\d*)$/)
  if (!match) return null
  const [, first, last] = match
  if (!first && !last) return 'invalid'
  if (!first) {
    const suffix = Number(last)
    if (suffix === 0 || size === 0) return 'invalid'
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }
  const start = Number(first)
  const end = last ? Math.min(Number(last), size - 1) : size - 1
  return start < size && start <= end ? { start, end } : 'invalid'
}

export async function GET(request: Request, context: RouteContext): Promise<Response> {
  const access = await accessFromRequest(request, context, 'GET')
  if (!access) return errorResponse(403, '本地对象访问凭证无效或已过期。')
  try {
    const object = await getObjectStorageProvider('local').getObject({
      bucketRole: access.bucketRole,
      objectKey: access.objectKey,
    })
    const size = object.bytes.byteLength
    const headers = {
      'Content-Type': object.mimeType,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, no-store',
    }
    const range = byteRange(request.headers.get('range'), size)
    if (range === 'invalid') {
      return new Response(null, {
        status: 416,
        headers: { ...headers, 'Content-Range': `bytes */${size}` },
      })
    }
    if (range) {
      return new Response(Buffer.from(object.bytes.subarray(range.start, range.end + 1)), {
        status: 206,
        headers: {
          ...headers,
          'Content-Length': String(range.end - range.start + 1),
          'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
        },
      })
    }
    return new Response(Buffer.from(object.bytes), {
      headers: { ...headers, 'Content-Length': String(size) },
    })
  } catch (error) {
    const status = error instanceof ObjectStorageError && error.category === 'not_found' ? 404 : 503
    return errorResponse(status, status === 404 ? '本地对象不存在。' : '本地对象暂时不可用。')
  }
}

export async function PUT(request: Request, context: RouteContext): Promise<Response> {
  const access = await accessFromRequest(request, context, 'PUT')
  if (access?.multipart) {
    const { uploadId, part, size } = access.multipart
    if (!request.body) return errorResponse(400, '没有收到上传分块。')
    try {
      const storage = getObjectStorageProvider('local')
      const putPart = storage.multipartTransfer?.putPart
      if (!putPart) return errorResponse(503, '本地存储暂时无法接收分块。')
      await putPart({ objectKey: access.objectKey, uploadId }, part, size, request.body)
      return new Response(null, { status: 204 })
    } catch (error) {
      if (error instanceof ObjectStorageError) {
        if (error.category === 'invalid_request') return errorResponse(400, '上传分块大小不符。')
        if (error.category === 'not_found') return errorResponse(404, '上传已结束或过期。')
      }
      return errorResponse(503, '本地分块写入失败。')
    }
  }
  if (!access?.mimeType || !access.sha256) {
    return errorResponse(403, '本地对象上传凭证无效或已过期。')
  }
  const contentLengthHeader = request.headers.get('content-length')
  const contentLength = contentLengthHeader ? Number(contentLengthHeader) : null
  if (
    contentLength !== null &&
    (!Number.isSafeInteger(contentLength) || contentLength < 1 || contentLength > maxUploadBytes)
  ) {
    return errorResponse(413, '本地对象超过上传大小限制。')
  }
  if (
    request.headers.get('content-type') !== access.mimeType ||
    request.headers.get('if-none-match') !== '*' ||
    request.headers.get('x-amz-meta-sha256') !== access.sha256
  ) {
    return errorResponse(400, '本地对象上传请求与签名参数不一致。')
  }
  const bytes = new Uint8Array(await request.arrayBuffer())
  if (
    bytes.byteLength < 1 ||
    bytes.byteLength > maxUploadBytes ||
    (contentLength !== null && bytes.byteLength !== contentLength) ||
    sha256Bytes(bytes) !== access.sha256
  ) {
    return errorResponse(400, '本地对象上传内容校验失败。')
  }
  try {
    const stored = await getObjectStorageProvider('local').putImmutable({
      bucketRole: access.bucketRole,
      objectKey: access.objectKey,
      bytes,
      mimeType: access.mimeType,
    })
    return Response.json(stored, { status: 201 })
  } catch (error) {
    const status = error instanceof ObjectStorageError && error.category === 'conflict' ? 409 : 503
    return errorResponse(status, status === 409 ? '本地对象已经存在。' : '本地对象写入失败。')
  }
}
