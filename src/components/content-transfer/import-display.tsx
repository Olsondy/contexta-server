import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { type UploadStatus, uploadStatusLabels } from '@/modules/content-transfer/import-contracts'

export function ImportStatus({ status }: { status: UploadStatus }) {
  const tone =
    status === 'ready'
      ? 'success'
      : status === 'checking'
        ? 'accent'
        : status === 'failed'
          ? 'destructive'
          : status === 'interrupted' || status === 'uploading'
            ? 'warning'
            : 'neutral'
  return (
    <Badge variant="status">
      <BadgeDot tone={tone} active={tone === 'accent'} />
      <BadgeLabel>{uploadStatusLabels[status]}</BadgeLabel>
    </Badge>
  )
}
