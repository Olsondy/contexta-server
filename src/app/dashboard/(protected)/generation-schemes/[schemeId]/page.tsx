import { redirect } from 'next/navigation'

export default async function LegacyGenerationSchemePage({
  params,
}: {
  params: Promise<{ schemeId: string }>
}) {
  const { schemeId } = await params
  redirect(`/dashboard/content-plans?schemeId=${encodeURIComponent(schemeId)}`)
}
