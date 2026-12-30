import { ArrowLeft, Download } from 'lucide-react'
import Link from 'next/link'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  type ExportRunStatus,
  exportDownloadPath,
  formatExportSize,
} from '@/modules/content-transfer/contracts'

export const exportStatusLabels = {
  pending: '等待打包',
  running: '打包中',
  succeeded: '打包完成',
  failed: '打包失败',
  interrupted: '已中断',
  cancelled: '已取消',
} satisfies Record<ExportRunStatus, string>

export function ExportStatus({
  status,
  download,
  delivery,
}: {
  status: ExportRunStatus
  download?: 'running' | 'succeeded' | 'failed'
  delivery?: { method: string; status: 'running' | 'succeeded' | 'failed' }
}) {
  const result = delivery?.status ?? download
  const verb = delivery?.method === 'push' ? '推送' : '下载'
  const presentation =
    status === 'succeeded' && result
      ? result === 'succeeded'
        ? `${verb}完成`
        : result === 'running'
          ? `${verb}中`
          : `${verb}失败`
      : exportStatusLabels[status]
  const tone =
    status === 'failed' || result === 'failed'
      ? 'destructive'
      : status === 'interrupted'
        ? 'warning'
        : status === 'running' || result === 'running'
          ? 'accent'
          : status === 'succeeded'
            ? 'success'
            : 'neutral'
  return (
    <Badge variant="status">
      <BadgeDot tone={tone} active={tone === 'accent'} />
      <BadgeLabel>{presentation}</BadgeLabel>
    </Badge>
  )
}

export function ExportBackLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Button className="self-start" variant="ghost" render={<Link href={href} />}>
      <ArrowLeft aria-hidden="true" data-icon="inline-start" />
      {children}
    </Button>
  )
}

export function ExportDownloadButton({
  id,
  label = '重新下载',
  variant = 'default',
}: {
  id: string
  label?: string
  variant?: 'default' | 'outline'
}) {
  return (
    <Button variant={variant} render={<a href={exportDownloadPath(id)} download />}>
      <Download aria-hidden="true" data-icon="inline-start" />
      {label}
    </Button>
  )
}

export function ExportScale({
  wordCount,
  audioCount,
  byteSize,
}: {
  wordCount: number
  audioCount: number
  byteSize: number
}) {
  return (
    <span className="tabular-nums">
      {wordCount} 词 · {audioCount} 条音频 · {formatExportSize(byteSize)}
    </span>
  )
}
