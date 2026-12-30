import { requireContentImportActor } from '@/modules/content-transfer/admin-entry'
import { openImportPreviewAudio } from '@/modules/content-transfer/import-service'
import { ObjectStorageError } from '@/modules/object-storage'

export const runtime = 'nodejs'

export async function GET(
  request: Request,
  context: { params: Promise<{ packageId: string; clipId: string }> },
) {
  const actor = await requireContentImportActor()
  const { packageId, clipId } = await context.params
  const old = new URL(request.url).searchParams.get('version') === 'old'
  try {
    const audio = await openImportPreviewAudio(
      packageId,
      clipId,
      old,
      actor,
      request.headers.get('range') ?? undefined,
    )
    if (!audio) return new Response(null, { status: 404 })
    const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
    if ('unsatisfiable' in audio)
      return new Response(null, {
        status: 416,
        headers: { ...headers, 'Content-Range': `bytes */${audio.unsatisfiable}` },
      })
    if ('location' in audio && audio.location)
      return new Response(null, { status: 303, headers: { ...headers, Location: audio.location } })
    if (!('stream' in audio)) return new Response(null, { status: 404 })
    return new Response(audio.stream, {
      status: audio.contentRange ? 206 : 200,
      headers: {
        ...headers,
        'Content-Type': audio.mimeType,
        'Content-Length': String(audio.size),
        'Accept-Ranges': 'bytes',
        ...(audio.contentRange ? { 'Content-Range': audio.contentRange } : {}),
      },
    })
  } catch (error) {
    if (!(error instanceof ObjectStorageError)) throw error
    return new Response(null, { status: error.category === 'not_found' ? 404 : 503 })
  }
}
