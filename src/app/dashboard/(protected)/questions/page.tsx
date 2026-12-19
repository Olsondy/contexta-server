import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

export const metadata: Metadata = {
  title: '基础词条库',
}

export default function QuestionsPage() {
  redirect('/dashboard/words')
}
