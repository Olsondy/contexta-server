import type { Metadata } from 'next'
import { ExportBackLink } from '@/components/content-transfer/export-display'
import { ImportUpload } from '@/components/content-transfer/import-upload'
import { Heading } from '@/components/ui/heading'
import { requireContentImportActor } from '@/modules/content-transfer/admin-entry'
import { importHistoryPath } from '@/modules/content-transfer/import-contracts'

export const metadata: Metadata = { title: '导入内容包' }

export default async function NewContentImportPage() {
  await requireContentImportActor()
  return (
    <div data-slot="admin-page" className="flex min-w-0 flex-col gap-4">
      <ExportBackLink href={importHistoryPath}>返回内容导入</ExportBackLink>
      <Heading as="h1" title="导入内容包" />
      <ImportUpload />
    </div>
  )
}
