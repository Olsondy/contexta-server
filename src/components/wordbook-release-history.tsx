'use client'

import { useRouter } from 'next/navigation'
import { useCallback, useState } from 'react'
import { AuditLogLink } from '@/components/audit-log-link'
import { ReleaseConfirmation, type ReleaseIntent } from '@/components/release-confirmation'
import { type ReleaseRow, readinessLabel } from '@/components/release-presentation'
import { SheetBody } from '@/components/sheet-layout'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'

export type WordbookReleaseHistoryRow = ReleaseRow & {
  activatedAt: string | null
  releaseNotes: string | null
  revoked: boolean
}

/** Every published version of one wordbook, with rollback and emergency revocation. */
export function WordbookReleaseHistory({
  wordbookName,
  releases,
  closeHref,
  canPublish,
  canRevoke,
  canReadAudit,
}: {
  wordbookName: string
  releases: WordbookReleaseHistoryRow[]
  closeHref: string
  canPublish: boolean
  canRevoke: boolean
  canReadAudit: boolean
}) {
  const router = useRouter()
  const [intent, setIntent] = useState<ReleaseIntent | null>(null)
  const labels = new Map<string, string>()
  for (const release of releases) {
    for (const [wordId, lemma] of Object.entries(release.readiness.labels)) {
      labels.set(wordId, lemma)
    }
  }
  const wordLabel = (id: string) => labels.get(id) ?? id
  const closeIntent = useCallback(() => setIntent(null), [])
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !intent) router.push(closeHref, { scroll: false })
      }}
    >
      <SheetContent
        side="right"
        className="min-h-0 overflow-hidden data-[side=right]:w-full sm:max-w-xl"
      >
        <SheetHeader>
          <SheetTitle>版本记录</SheetTitle>
          <SheetDescription>{wordbookName}</SheetDescription>
        </SheetHeader>
        <SheetBody className="p-0">
          {releases.length === 0 ? (
            <p className="p-4 text-muted-foreground">这本词本还没有发布过。</p>
          ) : (
            <ul className="divide-y">
              {releases.map((release) => {
                const current = release.status === 'active'
                const reasons = [
                  ...new Set([
                    ...release.readiness.reasons,
                    ...release.readiness.items.flatMap((item) => item.reasons),
                  ]),
                ].filter((reason) => reason !== 'release_revoked')
                return (
                  <li key={release.id} className="flex flex-col gap-3 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <p className="flex flex-wrap items-center gap-2">
                          <strong className="text-base font-semibold tabular-nums">
                            v{release.version}
                          </strong>
                          {release.revoked ? (
                            <Badge variant="status">
                              <BadgeDot tone="destructive" />
                              <BadgeLabel>已吊销</BadgeLabel>
                            </Badge>
                          ) : current ? (
                            <Badge variant="status">
                              <BadgeDot tone="success" />
                              <BadgeLabel>当前发布</BadgeLabel>
                            </Badge>
                          ) : (
                            <Badge variant="status">
                              <BadgeDot />
                              <BadgeLabel>历史版本</BadgeLabel>
                            </Badge>
                          )}
                        </p>
                        <p className="text-sm text-muted-foreground tabular-nums">
                          {release.readiness.items.length} 个词条
                          {release.activatedAt ? ` · ${release.activatedAt}` : ''}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-4 md:gap-2 pointer-coarse:gap-4">
                        {canReadAudit ? <AuditLogLink id={release.id} /> : null}
                        {canPublish && !current && !release.revoked ? (
                          <Button
                            size="sm"
                            variant="destructive"
                            disabled={!release.readiness.ready}
                            onClick={(event) =>
                              setIntent({
                                release,
                                kind: 'activate',
                                trigger: event.currentTarget,
                              })
                            }
                          >
                            回滚到此版本
                          </Button>
                        ) : null}
                        {canRevoke && current ? (
                          <Button
                            size="sm"
                            variant="destructive"
                            onClick={(event) =>
                              setIntent({ release, kind: 'revoke', trigger: event.currentTarget })
                            }
                          >
                            紧急吊销
                          </Button>
                        ) : null}
                      </div>
                    </div>
                    {release.releaseNotes ? (
                      <p className="text-sm whitespace-pre-line wrap-anywhere">
                        {release.releaseNotes}
                      </p>
                    ) : null}
                    {!current && !release.revoked && reasons.length > 0 ? (
                      <p className="text-sm text-muted-foreground">
                        不能回滚：{reasons.map(readinessLabel).join('、')}
                      </p>
                    ) : null}
                    <details className="text-sm">
                      <summary className="cursor-pointer rounded-sm text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring">
                        查看词条
                      </summary>
                      <p lang="en" className="ctxa-type-word mt-2 wrap-anywhere">
                        {release.readiness.items.map((item) => wordLabel(item.wordId)).join('、')}
                      </p>
                    </details>
                  </li>
                )
              })}
            </ul>
          )}
        </SheetBody>
        {intent ? (
          <ReleaseConfirmation
            intent={intent}
            wordLabel={wordLabel}
            onClose={closeIntent}
            onSuccess={closeIntent}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
