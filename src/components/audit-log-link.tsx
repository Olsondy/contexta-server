import { ScrollText } from 'lucide-react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'

export function auditLogHref(id: string) {
  return `/dashboard/settings/audit?id=${encodeURIComponent(id)}`
}

/** Opens the audit log filtered to one object; render only for roles with audit.read. */
export function AuditLogLink({ id, size = 'sm' }: { id: string; size?: 'sm' | 'default' }) {
  return (
    <Button variant="outline" size={size} render={<Link href={auditLogHref(id)} />}>
      <ScrollText data-icon="inline-start" />
      审计记录
    </Button>
  )
}
