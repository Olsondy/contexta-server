'use client'

import { useRouter } from 'next/navigation'
import { useActionState, useEffect, useId, useState } from 'react'
import { toast } from 'sonner'
import {
  activateWordbookReleaseAction,
  type ReleaseActionState,
  revokeActiveWordbookReleaseAction,
} from '@/app/dashboard/actions/release'
import {
  ReleaseCounts,
  ReleaseDiff,
  ReleaseResult,
  type ReleaseRow,
} from '@/components/release-presentation'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { LoadingButton } from '@/components/ui/loading-button'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { randomUuid } from '@/lib/client-uuid'
import type { ReleaseBaseline } from '@/modules/content/release/contracts'

export type ReleaseIntent = {
  release: ReleaseRow
  kind: 'activate' | 'revoke'
  baseline?: ReleaseBaseline
  trigger: HTMLElement | null
}
const categories = [
  { value: 'content_integrity', label: '内容完整性' },
  { value: 'copyright', label: '版权' },
  { value: 'safety', label: '安全' },
  { value: 'compliance', label: '合规' },
]

export function ReleaseConfirmation({
  intent,
  wordLabel,
  onClose,
  onSuccess,
}: {
  intent: ReleaseIntent
  wordLabel: (id: string) => string
  onClose: () => void
  onSuccess: () => void
}) {
  const router = useRouter()
  const prefix = useId()
  const [idempotencyKey] = useState(() => randomUuid())
  const { release, kind } = intent
  const rollback = release.status === 'inactive'
  const removed = release.readiness.diff.removed
  const [removalConfirmed, setRemovalConfirmed] = useState(false)
  const title = kind === 'revoke' ? '紧急吊销当前发布' : rollback ? '回滚到此版本' : '发布此版本'
  const [state, action, pending] = useActionState(
    async (_state: ReleaseActionState, data: FormData) => {
      try {
        const handler =
          kind === 'activate' ? activateWordbookReleaseAction : revokeActiveWordbookReleaseAction
        return await handler({}, data)
      } catch {
        return { error: '未能确认操作结果，请刷新检查后再试。' }
      }
    },
    {},
  )
  useEffect(() => {
    if (!state.success) return
    toast.success(state.success)
    onSuccess()
    router.refresh()
  }, [state, onSuccess, router])
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose()
      }}
    >
      <AlertDialogContent
        className="data-[size=default]:max-w-full data-[size=default]:sm:max-w-xl max-h-dvh overflow-y-auto"
        finalFocus={() => (intent.trigger?.isConnected ? intent.trigger : null)}
      >
        <form action={action} className="space-y-4">
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription>
              {release.wordbookName} · v{release.version}。
              {kind === 'activate'
                ? '学习端将改为提供此版本的全部词条，请核对变更。'
                : '吊销不可撤销，学习端将立即停止提供这本词本的内容，且不会自动恢复历史版本。'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <input type="hidden" name="releaseId" value={release.id} />
          {kind === 'activate' && (
            <>
              <input
                type="hidden"
                name="expectedActiveReleaseId"
                value={release.readiness.expectedActiveReleaseId ?? ''}
              />
              <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
              <ReleaseCounts
                baseline={intent.baseline}
                publicCount={release.readiness.publicCount}
                candidateCount={release.readiness.items.length}
              />
              <ReleaseDiff release={release} wordLabel={wordLabel} />
              {removed.length > 0 && (
                <Alert variant="destructive">
                  <AlertDescription className="space-y-3">
                    <p>
                      发布后，以下 {removed.length}{' '}
                      个词条将从当前公开词本中移除，学习者不再能从此词本学习它们。
                    </p>
                    <p lang="en" className="ctxa-type-word wrap-anywhere">
                      {removed.map(wordLabel).join('、')}
                    </p>
                    <Field orientation="horizontal">
                      <Checkbox
                        id={`${prefix}-confirm-removal`}
                        checked={removalConfirmed}
                        onCheckedChange={(checked) => setRemovalConfirmed(checked === true)}
                        disabled={pending}
                      />
                      <FieldLabel htmlFor={`${prefix}-confirm-removal`} className="font-normal">
                        确认从公开版移除这 {removed.length} 个词条
                      </FieldLabel>
                    </Field>
                  </AlertDescription>
                </Alert>
              )}
              {removalConfirmed &&
                removed.map((wordId) => (
                  <input key={wordId} type="hidden" name="confirmedRemovedWordIds" value={wordId} />
                ))}
              <Field>
                <FieldLabel htmlFor={`${prefix}-notes`}>发布说明</FieldLabel>
                <Textarea
                  id={`${prefix}-notes`}
                  name="releaseNotes"
                  required
                  maxLength={500}
                  disabled={pending}
                />
              </Field>
            </>
          )}
          {kind === 'revoke' && (
            <>
              <Field>
                <FieldLabel htmlFor={`${prefix}-category`}>吊销类别</FieldLabel>
                <Select
                  items={categories}
                  name="reasonCategory"
                  defaultValue="content_integrity"
                  disabled={pending}
                >
                  <SelectTrigger id={`${prefix}-category`} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {categories.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor={`${prefix}-explanation`}>具体原因（10–1000 字）</FieldLabel>
                <Textarea
                  id={`${prefix}-explanation`}
                  name="explanation"
                  required
                  minLength={10}
                  maxLength={1000}
                  disabled={pending}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${prefix}-name`}>输入“{release.wordbookName}”确认</FieldLabel>
                <Input
                  id={`${prefix}-name`}
                  name="confirmedWordbookName"
                  required
                  maxLength={120}
                  autoComplete="off"
                  disabled={pending}
                />
              </Field>
            </>
          )}
          <ReleaseResult state={state} />
          <AlertDialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              取消
            </Button>
            <LoadingButton
              type="submit"
              variant={kind !== 'activate' || rollback ? 'destructive' : 'default'}
              loading={pending}
              loadingLabel={`正在${title}…`}
              disabled={
                kind === 'activate' &&
                (!release.readiness.ready || (removed.length > 0 && !removalConfirmed))
              }
            >
              确认{title}
            </LoadingButton>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  )
}
