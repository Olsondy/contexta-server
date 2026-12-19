import { readTitledWordbookCover } from '@/modules/content/wordbook-cover-http'

export const runtime = 'nodejs'
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ wordbookId: string; file: string }> },
) {
  const { wordbookId, file } = await params
  return readTitledWordbookCover(wordbookId, file)
}
