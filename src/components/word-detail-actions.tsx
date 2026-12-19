'use client'

import type { ComponentProps } from 'react'
import { AuditLogLink } from '@/components/audit-log-link'
import { ManualContentSheet } from '@/components/manual-content-sheet'
import { Button } from '@/components/ui/button'

type ImportOptions = Pick<ComponentProps<typeof ManualContentSheet>, 'purposes' | 'themes'>

/** Base spelling and archival are maintained in Word Management (ADR 0095). */
export function WordDetailActions({
  wordId,
  canReadAudit,
  importOptions,
}: {
  wordId: string
  canReadAudit: boolean
  importOptions?: ImportOptions
}) {
  return (
    <>
      {importOptions ? (
        <ManualContentSheet
          wordId={wordId}
          purposes={importOptions.purposes}
          themes={importOptions.themes}
          trigger={<Button variant="outline">人工录入</Button>}
        />
      ) : null}
      {canReadAudit ? <AuditLogLink id={wordId} size="default" /> : null}
    </>
  )
}
