import { redirect } from 'next/navigation'

export default function BuddySettingsPage() {
  redirect('/dashboard/settings/parameters?section=buddies')
}
