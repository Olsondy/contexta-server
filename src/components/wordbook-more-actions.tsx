'use client'

import {
  Archive,
  ArchiveRestore,
  AudioLines,
  Download,
  LockKeyhole,
  LockKeyholeOpen,
  MoreHorizontal,
  ScrollText,
} from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useActionState, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { setWordbookArchivedAction } from '@/app/dashboard/actions/content'
import { setWordbookAccessTierAction } from '@/app/dashboard/actions/entitlements'
import { replaceWordbookAudioAction } from '@/app/dashboard/actions/tts'
import { auditLogHref } from '@/components/audit-log-link'
import { replaceKindSelection, TtsReplaceKindFields } from '@/components/tts-replace-kind-fields'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { LoadingButton } from '@/components/ui/loading-button'
import { archiveBlockLabels } from '@/components/wordbook-list-selection'
import type {
  TtsAudioKindSummary,
  TtsContentSlotKey,
} from '@/modules/content/generation/tts-capabilities'
import type { WordbookArchiveBlock } from '@/modules/content/generation/wordbook-service'
import type { ActiveTtsExecutionPreview } from '@/modules/content/tts/contracts'
import { newExportHref } from '@/modules/content-transfer/contracts'

export function WordbookMoreActions({
  wordbookId,
  archived,
  archiveBlock = null,
  canArchive = true,
  canExport = false,
  canReadAudit,
  accessTier = 'free',
  canManageAccess = false,
  audioReplace = null,
  triggerLabel = '词本更多操作',
}: {
  wordbookId: string
  archived: boolean
  /** Archiving would be refused; the item stays visible, disabled, with the reason. */
  archiveBlock?: WordbookArchiveBlock | null
  canArchive?: boolean
  canExport?: boolean
  canReadAudit: boolean
  accessTier?: 'free' | 'paid'
  canManageAccess?: boolean
  /** Audio the whole wordbook can replace; absent without permission or audio. */
  audioReplace?: { summary: TtsAudioKindSummary; execution: ActiveTtsExecutionPreview } | null
  /** Names the wordbook where several menus share a page. */
  triggerLabel?: string
}) {
  const [open, setOpen] = useState(false)
  const [replaceOpen, setReplaceOpen] = useState(false)
  const [replaceKinds, setReplaceKinds] = useState<TtsContentSlotKey[]>([])
  const [replaceState, replaceAction, replacePending] = useActionState(
    replaceWordbookAudioAction.bind(null, wordbookId),
    {},
  )
  const replaceSelection = audioReplace
    ? replaceKindSelection(audioReplace.summary, replaceKinds, audioReplace.execution)
    : null
  const [tierOpen, setTierOpen] = useState(false)
  const nextTier = accessTier === 'paid' ? 'free' : 'paid'
  const [tierState, tierAction, tierPending] = useActionState(
    setWordbookAccessTierAction.bind(null, wordbookId, nextTier),
    {},
  )
  const triggerRef = useRef<HTMLButtonElement>(null)
  const router = useRouter()
  const [state, action, pending] = useActionState(
    setWordbookArchivedAction.bind(null, wordbookId, !archived),
    {},
  )
  const label = archived ? '恢复词本' : '归档词本'
  const Icon = archived ? ArchiveRestore : Archive
  const showExport = canExport && !archived

  useEffect(() => {
    if (state.error) toast.error(state.error)
    if (state.success) {
      toast.success(state.success)
      setOpen(false)
      router.refresh()
    }
  }, [state, router])

  useEffect(() => {
    if (replaceState.error) toast.error(replaceState.error)
    if (replaceState.success) {
      toast.success(replaceState.success)
      setReplaceOpen(false)
      router.refresh()
    }
  }, [replaceState, router])

  useEffect(() => {
    if (tierState.error) toast.error(tierState.error)
    if (tierState.success) {
      toast.success(tierState.success)
      setTierOpen(false)
      router.refresh()
    }
  }, [tierState, router])

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              ref={triggerRef}
              variant="outline"
              size="icon"
              aria-label={triggerLabel}
              disabled={pending}
            />
          }
        >
          <MoreHorizontal aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {canReadAudit ? (
            <>
              <DropdownMenuItem render={<Link href={auditLogHref(wordbookId)} />}>
                <ScrollText aria-hidden="true" />
                审计记录
              </DropdownMenuItem>
              {canManageAccess || (audioReplace && !archived) || showExport || canArchive ? (
                <DropdownMenuSeparator />
              ) : null}
            </>
          ) : null}
          {showExport && (
            <DropdownMenuItem render={<Link href={newExportHref([wordbookId])} />}>
              <Download aria-hidden="true" />
              导出此词本
            </DropdownMenuItem>
          )}
          {canManageAccess ? (
            <DropdownMenuItem onClick={() => setTierOpen(true)}>
              {nextTier === 'paid' ? (
                <LockKeyhole aria-hidden="true" />
              ) : (
                <LockKeyholeOpen aria-hidden="true" />
              )}
              {nextTier === 'paid' ? '设为付费词本' : '设为免费词本'}
            </DropdownMenuItem>
          ) : null}
          {audioReplace && !archived ? (
            <DropdownMenuItem
              onClick={() => {
                // Every replacement starts with no kind chosen; the operator picks each one.
                setReplaceKinds([])
                setReplaceOpen(true)
              }}
            >
              <AudioLines aria-hidden="true" />
              替换整本音频
            </DropdownMenuItem>
          ) : null}
          {canArchive ? (
            <DropdownMenuItem
              variant={archived ? 'default' : 'destructive'}
              disabled={!archived && archiveBlock !== null}
              onClick={() => setOpen(true)}
            >
              <Icon aria-hidden="true" />
              {!archived && archiveBlock ? (
                <span className="flex flex-col">
                  {label}
                  <span className="text-xs text-muted-foreground">
                    {archiveBlockLabels[archiveBlock]}
                  </span>
                </span>
              ) : (
                label
              )}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
        <AlertDialogContent finalFocus={triggerRef}>
          <AlertDialogHeader>
            <AlertDialogTitle>{label}？</AlertDialogTitle>
            <AlertDialogDescription>
              {archived
                ? '恢复后可以继续添加词条、提交审核和发布。'
                : '归档后不能添加词条、提交审核或发布，现有成员和历史记录仍会保留。'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <form action={action}>
            <AlertDialogFooter>
              <AlertDialogCancel render={<Button variant="outline" disabled={pending} />}>
                取消
              </AlertDialogCancel>
              <LoadingButton
                type="submit"
                variant={archived ? 'default' : 'destructive'}
                loading={pending}
                loadingLabel={archived ? '正在恢复…' : '正在归档…'}
              >
                {archived ? '确认恢复' : '确认归档'}
              </LoadingButton>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
      {audioReplace && replaceSelection ? (
        <AlertDialog
          open={replaceOpen}
          onOpenChange={(next) => !replacePending && setReplaceOpen(next)}
        >
          <AlertDialogContent finalFocus={triggerRef} className="sm:max-w-md">
            <AlertDialogHeader>
              <AlertDialogTitle>替换整本词本的音频？</AlertDialogTitle>
              <AlertDialogDescription>
                为本词本全部词条的当前内容版本重新生成所选音频。新音频生成成功后才替换，旧音频记录保留。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <form action={replaceAction} className="flex min-w-0 flex-col gap-4">
              <fieldset disabled={replacePending} className="flex min-w-0 flex-col gap-4">
                <TtsReplaceKindFields
                  summary={audioReplace.summary}
                  value={replaceKinds}
                  onValueChange={setReplaceKinds}
                  execution={audioReplace.execution}
                />
              </fieldset>
              <AlertDialogFooter>
                <AlertDialogCancel render={<Button variant="outline" disabled={replacePending} />}>
                  取消
                </AlertDialogCancel>
                <LoadingButton
                  type="submit"
                  variant="destructive"
                  loading={replacePending}
                  disabled={!replaceSelection.ready}
                  loadingLabel="正在创建替换任务…"
                >
                  确认替换
                </LoadingButton>
              </AlertDialogFooter>
            </form>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
      <AlertDialog open={tierOpen} onOpenChange={(next) => !tierPending && setTierOpen(next)}>
        <AlertDialogContent finalFocus={triggerRef}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {nextTier === 'paid' ? '设为付费词本？' : '设为免费词本？'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {nextTier === 'paid'
                ? '没有词本权益的学员只能学习前面的试学词，其余词需要权益才能练习。正在进行的练习可以完成。'
                : '所有学员都可以学习这本词本的全部词，已有权益记录保留。'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <form action={tierAction}>
            <AlertDialogFooter>
              <AlertDialogCancel render={<Button variant="outline" disabled={tierPending} />}>
                取消
              </AlertDialogCancel>
              <LoadingButton type="submit" loading={tierPending} loadingLabel="正在保存…">
                确认
              </LoadingButton>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
