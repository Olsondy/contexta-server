'use client'

import { CircleCheck, MoreHorizontal, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { useRouter } from 'next/navigation'
import type { ReactElement } from 'react'
import { useActionState, useEffect, useState } from 'react'
import { toast } from 'sonner'
import {
  archiveTtsProviderAction,
  checkTtsProviderAction,
  createTtsProviderAction,
  removeTtsVoiceAction,
  retrySpeechVoiceAction,
  saveSpeechServiceAction,
  saveSpeechVoiceAction,
  setTtsProviderAvailabilityAction,
} from '@/app/dashboard/(protected)/settings/generation/tts-actions'
import { AlertConfirmButton, ConfirmActionButton } from '@/components/action-buttons'
import { ActionGroup } from '@/components/action-group'
import { CrudSheet } from '@/components/crud-sheet'
import { SheetForm } from '@/components/sheet-layout'
import {
  SpeechConnectionForm,
  SpeechProviderIcon,
  SpeechVoiceForm,
} from '@/components/speech-service-forms'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { LoadingButton } from '@/components/ui/loading-button'
import { Table, TableBody, TableCell, TableRow } from '@/components/ui/table'
import { cn } from '@/lib/utils'
import type { getTtsGovernanceWorkbench } from '@/modules/content/tts/governance-service'
import { speechPresetForAdapter } from '@/modules/content/tts/speech-presets'

export type TtsGovernanceWorkbenchDto = Awaited<ReturnType<typeof getTtsGovernanceWorkbench>>
type Provider = TtsGovernanceWorkbenchDto['providers'][number]
type Voice = TtsGovernanceWorkbenchDto['voices'][number]

export function TtsProviderCreateSheet() {
  return (
    <CrudSheet
      action={createTtsProviderAction}
      trigger={
        <Button>
          <Plus aria-hidden="true" data-icon="inline-start" />
          接入语音服务
        </Button>
      }
      title="接入语音服务"
      description="选择供应商，填写连接与首个音色。"
      contentClassName="data-[side=right]:w-full sm:max-w-xl"
    >
      {(context) => <SpeechConnectionForm {...context} />}
    </CrudSheet>
  )
}

export function TtsProviderGovernancePanel({ data }: { data: TtsGovernanceWorkbenchDto }) {
  const router = useRouter()
  const preparing = data.voices.some((voice) =>
    ['pending', 'submitting', 'preparing'].includes(voice.preparationState),
  )
  useEffect(() => {
    if (!preparing) return
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') router.refresh()
    }, 5000)
    return () => clearInterval(timer)
  }, [preparing, router])
  const current = data.providers.find((provider) => provider.status === 'active')
  // The service in use leads; the rest keep their order.
  const providers = [...data.providers].sort(
    (a, b) => Number(b.status === 'active') - Number(a.status === 'active'),
  )
  if (providers.length === 0)
    return (
      <div className="grid min-h-44 content-center gap-2 text-center">
        <p className="font-medium">尚未接入语音服务</p>
        <p className="text-sm text-muted-foreground">接入后可查看供应商的连接状态与已登记音色。</p>
      </div>
    )
  return (
    // One card per service, as many per row as the width allows; only the service in use stands out.
    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,34rem),1fr))] items-start gap-4">
      {providers.map((provider) => {
        const voices = data.voices.filter((voice) => voice.providerVersionId === provider.id)
        const connection = provider.latestConnection
        const inUse = provider.status === 'active'
        const preset = speechPresetForAdapter(provider.adapterKey)
        return (
          <Card
            key={provider.id}
            aria-label={provider.displayName}
            className={cn('gap-0 pb-0', inUse && 'ring-2 ring-accent')}
          >
            <div className="grid gap-1.5 px-4 pb-3">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  {preset ? <SpeechProviderIcon preset={preset} /> : null}
                  <h3 className="font-semibold wrap-anywhere">
                    {preset?.name ?? provider.displayName}
                  </h3>
                  <Badge variant="status">
                    <BadgeDot
                      tone={
                        connection?.status === 'passed'
                          ? 'success'
                          : connection?.status === 'failed'
                            ? 'destructive'
                            : 'neutral'
                      }
                    />
                    <BadgeLabel>
                      {connection?.status === 'passed'
                        ? '连接正常'
                        : connection?.status === 'failed'
                          ? '连接失败'
                          : '尚未检查连接'}
                    </BadgeLabel>
                  </Badge>
                  {inUse ? (
                    <span className="inline-flex items-center gap-1 text-sm font-medium">
                      <CircleCheck aria-hidden="true" className="size-4 text-success" />
                      使用中
                    </span>
                  ) : null}
                </div>
                {data.canWrite ? (
                  <ActionGroup
                    secondary={
                      <ConfirmActionButton
                        action={checkTtsProviderAction.bind(null, provider.id, data.environment)}
                        label={connection ? '重新检查' : '检查连接'}
                        icon={<RefreshCw aria-hidden="true" data-icon="inline-start" />}
                      />
                    }
                    menu={<SpeechServiceMenu provider={provider} current={current} />}
                  />
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
                {provider.remark ? (
                  <>
                    <span className="wrap-anywhere">{provider.remark}</span>
                    <span aria-hidden="true">·</span>
                  </>
                ) : null}
                <span className="wrap-anywhere">凭证尾号 {provider.credentialsHint}</span>
              </div>
            </div>
            <VoiceTable provider={provider} voices={voices} canWrite={data.canWrite} />
          </Card>
        )
      })}
    </div>
  )
}

function VoiceTable({
  provider,
  voices,
  canWrite,
}: {
  provider: Provider
  voices: Voice[]
  canWrite: boolean
}) {
  return (
    <div className="border-t">
      <Table className="w-full min-w-0 table-fixed [&_td:first-child]:pl-4 [&_td:last-child]:pr-4">
        <TableBody>
          {voices.length ? (
            voices.map((voice) => {
              const preparationLabel =
                voice.preparationState === 'unknown'
                  ? '结果未确认'
                  : voice.preparationState === 'failed'
                    ? '准备失败'
                    : voice.preparationState === 'ready'
                      ? null
                      : '准备中'
              return (
                <TableRow key={voice.id} className="h-12">
                  <TableCell className="whitespace-normal wrap-anywhere">
                    <span className="flex flex-wrap items-center gap-2">
                      {voice.displayName}

                      {voice.mode === 'reference' && preparationLabel ? (
                        <Badge variant="status">
                          <BadgeDot
                            tone={
                              voice.preparationState === 'failed'
                                ? 'destructive'
                                : voice.preparationState === 'unknown'
                                  ? 'warning'
                                  : voice.preparationState === 'pending'
                                    ? 'neutral'
                                    : 'accent'
                            }
                            active={['pending', 'submitting', 'preparing'].includes(
                              voice.preparationState,
                            )}
                          />
                          <BadgeLabel>{preparationLabel}</BadgeLabel>
                        </Badge>
                      ) : null}
                      {voice.mode === 'reference' ? (
                        <span className="text-xs text-muted-foreground">克隆音色</span>
                      ) : null}
                    </span>
                  </TableCell>
                  {canWrite ? (
                    <TableCell className="text-right">
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <VoiceEditor provider={provider} voice={voice} />
                        {voice.preparationState === 'failed' ||
                        voice.preparationState === 'unknown' ? (
                          <VoiceRecovery voice={voice} />
                        ) : null}
                        <AlertConfirmButton
                          action={removeTtsVoiceAction.bind(null, provider.id, voice.id)}
                          triggerLabel="删除"
                          triggerVariant="destructive"
                          triggerSize="sm"
                          title={`删除音色 · ${voice.displayName}`}
                          description="删除后不再用于新任务，已有任务与历史音频保留。"
                          confirmLabel="删除音色"
                          confirmVariant="destructive"
                        />
                      </div>
                    </TableCell>
                  ) : null}
                </TableRow>
              )
            })
          ) : (
            <TableRow className="h-12">
              <TableCell colSpan={canWrite ? 2 : 1} className="text-center text-muted-foreground">
                <span className="inline-flex flex-wrap items-center justify-center gap-2">
                  尚未登记音色
                  {canWrite && speechPresetForAdapter(provider.adapterKey) ? (
                    <SpeechServiceEditSheet
                      provider={provider}
                      focusNewVoice
                      trigger={
                        <Button variant="outline" size="sm">
                          <Plus aria-hidden="true" data-icon="inline-start" />
                          新增音色
                        </Button>
                      }
                    />
                  ) : null}
                </span>
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  )
}

/** The drawer that edits a service: its connection, and optionally one more voice. */
function SpeechServiceEditSheet({
  provider,
  open,
  onOpenChange,
  trigger,
  focusNewVoice,
}: {
  provider: Provider
  open?: boolean
  onOpenChange?: (open: boolean) => void
  trigger?: ReactElement
  focusNewVoice?: boolean
}) {
  return (
    <CrudSheet
      open={open}
      onOpenChange={onOpenChange}
      trigger={trigger}
      action={saveSpeechServiceAction.bind(null, provider.id)}
      title="编辑语音服务"
      description={<span className="sr-only">修改连接或新增音色</span>}
      contentClassName="data-[side=right]:w-full sm:max-w-xl"
    >
      {(context) => (
        <SpeechConnectionForm provider={provider} focusNewVoice={focusNewVoice} {...context} />
      )}
    </CrudSheet>
  )
}

function EnableSpeechService({
  provider,
  current,
  open,
  setOpen,
}: {
  provider: Provider
  current: Provider | undefined
  open: boolean
  setOpen: (open: boolean) => void
}) {
  const router = useRouter()
  const [state, action, pending] = useActionState(
    setTtsProviderAvailabilityAction.bind(null, provider.id, true),
    {},
  )
  useEffect(() => {
    if (state.error) toast.error(state.error)
    if (state.success) {
      toast.success(state.success)
      setOpen(false)
      router.refresh()
    }
  }, [state, router, setOpen])
  const name = speechPresetForAdapter(provider.adapterKey)?.name ?? provider.displayName
  const currentName = current
    ? (speechPresetForAdapter(current.adapterKey)?.name ?? current.displayName)
    : null
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) setOpen(false)
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>启用{name}？</AlertDialogTitle>
          <AlertDialogDescription>
            {currentName
              ? `${currentName}将停用。启用后请在系统参数检查口音音色。`
              : `启用后请在系统参数设置口音音色。`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <p className="text-sm text-muted-foreground">已提交的音频任务仍用原来的服务完成。</p>
        <form action={action}>
          {pending ? (
            <p role="status" className="text-sm text-muted-foreground">
              正在检查连接并启用…
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel render={<Button variant="outline" disabled={pending} />}>
              取消
            </AlertDialogCancel>
            <LoadingButton type="submit" loading={pending} loadingLabel="正在检查连接并启用…">
              检查连接并启用
            </LoadingButton>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** 编辑、启用 and 删除 for one service; checking stays on the card. */
function SpeechServiceMenu({
  provider,
  current,
}: {
  provider: Provider
  current: Provider | undefined
}) {
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [enabling, setEnabling] = useState(false)
  const editable = Boolean(speechPresetForAdapter(provider.adapterKey))
  const router = useRouter()
  const [state, action, pending] = useActionState(
    archiveTtsProviderAction.bind(null, provider.id),
    {},
  )
  useEffect(() => {
    if (state.error) toast.error(state.error)
    if (state.success) {
      toast.success(state.success)
      setOpen(false)
      router.refresh()
    }
  }, [state, router])
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              disabled={pending}
              aria-label={`${provider.displayName}的更多操作`}
            />
          }
        >
          <MoreHorizontal aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem disabled={!editable} onClick={() => setEditing(true)}>
            <Pencil aria-hidden="true" />
            编辑
          </DropdownMenuItem>
          {provider.status === 'active' ? null : (
            <DropdownMenuItem onClick={() => setEnabling(true)}>
              <CircleCheck aria-hidden="true" />
              启用
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => setOpen(true)}>
            <Trash2 aria-hidden="true" />
            删除语音服务
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {editable ? (
        <SpeechServiceEditSheet provider={provider} open={editing} onOpenChange={setEditing} />
      ) : null}
      {provider.status === 'active' ? null : (
        <EnableSpeechService
          provider={provider}
          current={current}
          open={enabling}
          setOpen={setEnabling}
        />
      )}
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (!next && !pending) setOpen(false)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除语音服务 · {provider.displayName}</AlertDialogTitle>
            <AlertDialogDescription>
              {provider.status === 'active'
                ? '删除后没有可用的语音服务，新的音频任务无法创建；已有任务与历史音频保留。'
                : '删除该服务及其音色的新任务入口，已有任务与历史音频保留。'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <form action={action}>
            <AlertDialogFooter>
              <AlertDialogCancel render={<Button variant="outline" disabled={pending} />}>
                取消
              </AlertDialogCancel>
              <LoadingButton type="submit" loading={pending} variant="destructive">
                删除语音服务
              </LoadingButton>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function VoiceEditor({ provider, voice }: { provider: Provider; voice: Voice }) {
  const preset = speechPresetForAdapter(provider.adapterKey)
  if (!preset) return null
  return (
    <CrudSheet
      action={saveSpeechVoiceAction.bind(null, provider.id, voice.id)}
      trigger={
        <Button variant="outline" size="sm">
          编辑
        </Button>
      }
      title="编辑音色"
      description="保存后用于新任务，历史音频保留。"
      contentClassName="data-[side=right]:w-full sm:max-w-xl"
    >
      {(context) => (
        <SpeechVoiceForm
          preset={preset}
          voice={voice}
          providerVersionId={provider.id}
          {...context}
        />
      )}
    </CrudSheet>
  )
}

function VoiceRecovery({ voice }: { voice: Voice }) {
  return (
    <CrudSheet
      action={retrySpeechVoiceAction.bind(null, voice.id)}
      trigger={
        <Button variant="outline" size="sm">
          {voice.preparationState === 'unknown' ? '确认音色 ID' : '重试准备'}
        </Button>
      }
      title={voice.preparationState === 'unknown' ? '确认音色 ID' : '重试准备'}
      description={
        voice.preparationState === 'unknown'
          ? '提交结果未确认。请在供应商后台查找已创建的音色，填写 ID 后继续检查。'
          : '修正连接或文件问题后，重新检查或准备音色。'
      }
    >
      {({ state, formAction, pending }) => (
        <SheetForm
          action={formAction}
          disabled={pending}
          actions={
            <LoadingButton type="submit" loading={pending}>
              继续准备
            </LoadingButton>
          }
        >
          {voice.preparationState === 'unknown' ? (
            <label className="grid gap-1.5 text-sm" htmlFor={`recovery-${voice.id}`}>
              供应商音色 ID
              <Input id={`recovery-${voice.id}`} name="supplierVoiceId" maxLength={240} required />
            </label>
          ) : null}
          {voice.preparationError ? (
            <p className="text-sm text-muted-foreground">{voice.preparationError}</p>
          ) : null}
          {state.error ? (
            <p role="alert" className="text-sm text-destructive">
              {state.error}
            </p>
          ) : null}
        </SheetForm>
      )}
    </CrudSheet>
  )
}
