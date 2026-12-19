import { redirect } from 'next/navigation'

export default function RewardSettingsPage() {
  redirect('/dashboard/settings/parameters?section=rewards')
}
