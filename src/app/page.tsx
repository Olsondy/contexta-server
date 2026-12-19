import { redirect } from 'next/navigation'

// The public website lives in contexta-site; this app's root only opens the dashboard.
export default function RootPage(): never {
  redirect('/dashboard')
}
