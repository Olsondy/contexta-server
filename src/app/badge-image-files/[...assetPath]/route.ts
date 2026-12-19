import { readPublishedBadgeImage } from '@/modules/badge-assets/http'

export const runtime = 'nodejs'
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ assetPath: string[] }> },
) {
  const { assetPath } = await params
  return readPublishedBadgeImage(assetPath)
}
