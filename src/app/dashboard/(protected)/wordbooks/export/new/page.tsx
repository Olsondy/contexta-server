import type { Metadata } from 'next'
import { ExportBackLink } from '@/components/content-transfer/export-display'
import { ContentExportForm } from '@/components/content-transfer/export-form'
import { Heading } from '@/components/ui/heading'
import { requireContentExportActor } from '@/modules/content-transfer/admin-entry'
import {
  exportDefaults,
  exportHistoryPath,
  exportNameLimit,
  exportSlots,
  exportStatuses,
} from '@/modules/content-transfer/contracts'
import { readPushSettings } from '@/modules/content-transfer/push-settings'
import { getExportBookOptions, getExportEstimate } from '@/modules/content-transfer/service'

export const metadata: Metadata = { title: '新建导出' }

export default async function NewContentExportPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const actor = await requireContentExportActor()
  const [params, books, settings] = await Promise.all([
    searchParams,
    getExportBookOptions(actor),
    readPushSettings(actor),
  ])
  const preselection = Array.isArray(params.wordbook) ? params.wordbook : [params.wordbook]
  const statuses =
    typeof params.status === 'string'
      ? exportStatuses.filter((status) => String(params.status).split(',').includes(status))
      : exportDefaults.statuses
  const audioSlots =
    typeof params.audio === 'string'
      ? exportSlots.filter((slot) => String(params.audio).split(',').includes(slot))
      : exportDefaults.audioSlots
  const initial = {
    name: typeof params.name === 'string' ? params.name.slice(0, exportNameLimit) : undefined,
    wordbookIds: books.filter((book) => preselection.includes(book.id)).map((book) => book.id),
    statuses: statuses.length ? statuses : exportDefaults.statuses,
    audioSlots,
  }
  const estimate = initial.wordbookIds.length
    ? await getExportEstimate({ ...initial, name: undefined }, actor)
    : null
  return (
    <div data-slot="admin-page" className="flex min-w-0 flex-col gap-4">
      <ExportBackLink href={exportHistoryPath}>返回内容导出</ExportBackLink>
      <Heading as="h1" title="新建导出" />
      <ContentExportForm
        books={books}
        initial={initial}
        initialEstimate={estimate}
        targets={settings.targets}
        pushReady={settings.configured && Boolean(settings.sender)}
      />
    </div>
  )
}
