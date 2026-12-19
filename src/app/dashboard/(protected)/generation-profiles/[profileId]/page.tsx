import { redirect } from 'next/navigation'

export default function LegacyGenerationProfilePage() {
  redirect('/dashboard/settings/agent')
}
