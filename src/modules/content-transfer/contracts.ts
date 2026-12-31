import { z } from 'zod'

export const exportStatuses = ['approved', 'in_review', 'draft'] as const
export const exportSlots = [
  'word.pronunciation.us',
  'word.pronunciation.uk',
  'card.reading',
  'question.context',
] as const
export const exportDefaults = {
  statuses: ['draft'],
  audioSlots: ['word.pronunciation.us', 'word.pronunciation.uk', 'card.reading'],
} satisfies Pick<ExportSelection, 'statuses' | 'audioSlots'>

export const exportNameLimit = 60
/** The name becomes a file name, so it excludes what Windows, macOS or Linux reject there. */
const exportNameSchema = z
  .string()
  .trim()
  .max(exportNameLimit)
  .regex(/^[^\\/:*?"<>|\p{Cc}]*$/u)
  .transform((name) => name || undefined)

export const exportSelectionSchema = z.object({
  name: exportNameSchema.optional(),
  wordbookIds: z.array(z.uuid()).min(1),
  statuses: z.array(z.enum(exportStatuses)).min(1),
  audioSlots: z.array(z.enum(exportSlots)),
})
export type ExportSelection = z.infer<typeof exportSelectionSchema>

export const exportRunStatuses = [
  'pending',
  'running',
  'succeeded',
  'failed',
  'interrupted',
  'cancelled',
] as const
export type ExportRunStatus = (typeof exportRunStatuses)[number]

export type ExportBookSnapshot = {
  id: string
  code: string
  name: string
  wordCount: number
}

export type ExportBookOption = Omit<ExportBookSnapshot, 'code' | 'wordCount'> & {
  purpose: string
  theme: string
  wordCountByStatusMask: Array<{ mask: number; count: number }>
}

/** The index holds all text of a package and is parsed in memory, so it has its own limit. */
export const exportIndexLimitBytes = 128 * 1024 * 1024
export const exportTooLargeReason = '内容超过单个内容包的上限，请减少词本，分几次导出。'

export function exportLimitIssue(indexBytes: number) {
  if (indexBytes <= exportIndexLimitBytes) return null
  const percent = Math.ceil((indexBytes / exportIndexLimitBytes - 1) * 100)
  return `所选内容超出单个内容包的上限约 ${percent}%，请减少词本，分几次导出。`
}

export type ExportEstimate = {
  books: ExportBookSnapshot[]
  wordCount: number
  estimatedBytes: number
  indexBytes: number
  audioCount: number
  missingAudio: Array<{ key: string; word: string; slot: (typeof exportSlots)[number] }>
}

export type ExportSummary = {
  wordCount: number
  audioCount: number
  missingAudioCount: number
}

export function exportStatusMask(statuses: readonly (typeof exportStatuses)[number][]) {
  return statuses.reduce((mask, status) => mask | (1 << exportStatuses.indexOf(status)), 0)
}

export function exportBookWordCount(
  book: ExportBookOption,
  selection: ExportSelection['statuses'],
) {
  const mask = exportStatusMask(selection)
  return book.wordCountByStatusMask.reduce(
    (count, row) => count + (row.mask & mask ? row.count : 0),
    0,
  )
}

export const exportHistoryPath = '/dashboard/wordbooks/export'
export function exportPackageFilename(id: string, name?: string) {
  return `${name ?? `contexta-${id}`}.ctxa`
}
/** The name an operator gave the package, or null when the file name only carries its id. */
export function packageNameFromFilename(filename: string) {
  const name = filename.replace(/\.ctxa$/iu, '')
  return /^contexta-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(name) ? null : name
}
export function exportBooksLabel(names: readonly string[]) {
  return `${names[0] ?? ''}${names.length > 1 ? ` 等 ${names.length} 本` : ''}`
}

export function newExportHref(wordbookIds: readonly string[] = [], selection?: ExportSelection) {
  const params = new URLSearchParams()
  for (const id of wordbookIds) params.append('wordbook', id)
  if (selection?.name) params.set('name', selection.name)
  if (selection) {
    params.set('status', selection.statuses.join(','))
    params.set('audio', selection.audioSlots.join(','))
  }
  return `${exportHistoryPath}/new${params.size ? `?${params}` : ''}`
}
export function exportDownloadPath(id: string) {
  return `${exportHistoryPath}/${id}/download`
}

export function formatExportSize(bytes: number) {
  const megabytes = bytes >= 1_000_000
  const size = bytes / (megabytes ? 1_000_000 : 1_000)
  return `${size.toLocaleString('zh-CN', { maximumFractionDigits: 1 })} ${megabytes ? 'MB' : 'KB'}`
}
