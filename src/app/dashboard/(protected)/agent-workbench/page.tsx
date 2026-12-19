import { redirect } from 'next/navigation'

const destinations: Record<string, string> = {
  'scheme-design': '/dashboard/content-plans',
  'word-production': '/dashboard/tasks',
  'agent-configuration': '/dashboard/settings/agent',
  'generation-governance': '/dashboard/settings/generation',
}

export default async function LegacyAgentWorkbenchPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const query = await searchParams
  const mode = typeof query.mode === 'string' ? query.mode : 'scheme-design'
  const destination = destinations[mode] ?? '/dashboard/content-plans'
  const next = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (key !== 'mode' && typeof value === 'string') next.set(key, value)
  }
  const serialized = next.toString()
  redirect(serialized ? `${destination}?${serialized}` : destination)
}
