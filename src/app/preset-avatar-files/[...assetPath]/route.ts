import { readLearnerPresetAvatar } from '@/modules/learner-identity/preset-avatar-service'
import { ObjectStorageError } from '@/modules/object-storage/provider'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type RouteParameters = { params: Promise<{ assetPath: string[] }> }

export async function GET(_request: Request, context: RouteParameters) {
  try {
    const { assetPath } = await context.params
    if (assetPath.length !== 2 || assetPath[0] !== 'v1' || !assetPath[1]?.endsWith('.webp')) {
      throw new ObjectStorageError({
        message: 'Preset avatar does not exist',
        category: 'not_found',
      })
    }
    const image = await readLearnerPresetAvatar(assetPath[1].slice(0, -5))
    return new Response(Buffer.from(image.bytes), {
      status: 200,
      headers: {
        'Content-Type': image.mimeType,
        'Content-Length': String(image.bytes.byteLength),
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Access-Control-Allow-Origin': '*',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (error) {
    const status = error instanceof ObjectStorageError && error.category === 'not_found' ? 404 : 503
    return new Response(null, {
      status,
      headers: {
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  }
}

export function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Max-Age': '600',
    },
  })
}
