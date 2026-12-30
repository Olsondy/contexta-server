'use client'

import {
  retryContentPushAction,
  startContentPushAction,
} from '@/app/dashboard/actions/content-push'
import { ConfirmActionButton } from '@/components/action-buttons'
import { PushActionForm } from '@/components/content-transfer/push-action-form'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldLabel } from '@/components/ui/field'
import { Progress, ProgressLabel, ProgressValue } from '@/components/ui/progress'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { formatExactDateTime } from '@/lib/format'
import { pushStatusLabels } from '@/modules/content-transfer/push-contracts'
import type { readPushes } from '@/modules/content-transfer/push-runs'

type Push = Awaited<ReturnType<typeof readPushes>>[number]
type Target = { id: string; name: string }

export function ExportPushes({
  id,
  pushes,
  targets,
  enabled,
}: {
  id: string
  pushes: Push[]
  targets: Target[]
  enabled: boolean
}) {
  const active = pushes.some((push) => push.status === 'pending' || push.status === 'running')
  if (!pushes.length && (!enabled || !targets.length)) return null
  return (
    <Card size="sm">
      <CardHeader className="border-b">
        <CardTitle>服务器推送</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {pushes.length > 0 && (
          <ul className="divide-y">
            {pushes.map((push) => (
              <li key={push.id} className="space-y-2 py-3 text-sm">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-medium">
                    {push.name} · {pushStatusLabels[push.status]}
                  </span>
                  <span className="text-muted-foreground">
                    {formatExactDateTime(push.createdAt)}
                  </span>
                </div>
                {push.status === 'running' && (
                  <Progress value={push.progress} tone="accent">
                    <ProgressLabel>
                      {push.progress >= 90 ? '等待目标检查' : '传输内容包'}
                    </ProgressLabel>
                    <ProgressValue />
                  </Progress>
                )}
                {push.failureReason && <p className="text-destructive">{push.failureReason}</p>}
                {push.previewHref && (
                  <Button
                    size="sm"
                    variant="outline"
                    render={<a href={push.previewHref} target="_blank" rel="noreferrer" />}
                  >
                    在目标服务器预览
                  </Button>
                )}
                {enabled &&
                  !active &&
                  !push.targetRemovedAt &&
                  (push.status === 'failed' || push.status === 'interrupted') && (
                    <ConfirmActionButton
                      action={retryContentPushAction.bind(null, id, push.id)}
                      label="继续推送"
                    />
                  )}
              </li>
            ))}
          </ul>
        )}
        {enabled && !active && targets.length > 0 && (
          <PushActionForm
            action={startContentPushAction.bind(null, id)}
            label={pushes.length ? '再次推送' : '推送内容包'}
          >
            <Field>
              <FieldLabel htmlFor="repush-target">目标服务器</FieldLabel>
              <Select
                name="targetId"
                defaultValue={targets[0]?.id}
                items={targets.map(({ id, name }) => ({ value: id, label: name }))}
              >
                <SelectTrigger id="repush-target">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {targets.map(({ id, name }) => (
                    <SelectItem key={id} value={id}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </PushActionForm>
        )}
      </CardContent>
    </Card>
  )
}
