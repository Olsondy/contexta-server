'use client'

import { useRouter } from 'next/navigation'
import { type ReactNode, useActionState, useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { ContentActionState } from '@/app/dashboard/actions/content'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { LoadingButton } from '@/components/ui/loading-button'

const initialState: ContentActionState = {}

type BoundAction = (state: ContentActionState, formData: FormData) => Promise<ContentActionState>

function getLoadingLabel(label: string): string {
  const action = label.replace(/^确认/u, '')
  return `正在${action}…`
}

/**
 * 需要显式确认的操作（归档/恢复、退回、发布）：AlertDialog 二次确认，
 * 确认后提交 Server Action，成功关闭弹窗并刷新服务端数据。
 */
export function AlertConfirmButton({
  action,
  triggerLabel,
  title,
  description,
  confirmLabel,
  notePlaceholder,
  noteRequired = false,
  triggerVariant = 'outline',
  triggerSize = 'sm',
  triggerIcon,
  triggerDisabled = false,
  confirmVariant,
  children,
  confirmDisabled = false,
}: {
  action: BoundAction
  triggerLabel: string
  title: string
  description: string
  confirmLabel: string
  notePlaceholder?: string
  noteRequired?: boolean
  triggerVariant?: 'default' | 'outline' | 'secondary' | 'destructive'
  triggerSize?: 'default' | 'sm'
  triggerIcon?: ReactNode
  triggerDisabled?: boolean
  /** Required so each caller decides: `destructive` for consequential actions, otherwise `default`. */
  confirmVariant: 'default' | 'destructive'
  children?: ReactNode
  confirmDisabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const router = useRouter()
  const [state, formAction, pending] = useActionState(action, initialState)

  useEffect(() => {
    if (state.success) {
      toast.success(state.success)
      setOpen(false)
      router.refresh()
    }
  }, [state, router])

  useEffect(() => {
    if (state.error) toast.error(state.error)
  }, [state])

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger
        render={
          <Button variant={triggerVariant} size={triggerSize} disabled={triggerDisabled}>
            {triggerIcon}
            {triggerLabel}
          </Button>
        }
      />
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <form action={formAction} className="flex flex-col gap-4">
          {children ? <fieldset disabled={pending}>{children}</fieldset> : null}
          {notePlaceholder ? (
            <Input
              name="note"
              placeholder={notePlaceholder}
              maxLength={200}
              required={noteRequired}
            />
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel render={<Button type="button" variant="outline" />}>
              取消
            </AlertDialogCancel>
            <LoadingButton
              type="submit"
              variant={confirmVariant}
              loading={pending}
              disabled={confirmDisabled}
              loadingLabel={getLoadingLabel(confirmLabel)}
            >
              {confirmLabel}
            </LoadingButton>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/**
 * 非破坏性确认按钮（新建 Revision 等）：直接提交，成功后 toast + 刷新。
 */
export function ConfirmActionButton({
  action,
  label,
  variant = 'outline',
  size = 'sm',
  icon,
}: {
  action: BoundAction
  label: string
  variant?: 'default' | 'outline' | 'secondary' | 'destructive' | 'ghost'
  size?: 'default' | 'sm' | 'xs'
  icon?: ReactNode
}) {
  const [state, formAction, pending] = useActionState(action, initialState)
  const router = useRouter()

  useEffect(() => {
    if (state.error) toast.error(state.error)
    if (state.success) {
      toast.success(state.success)
      router.refresh()
    }
  }, [state, router])

  return (
    <form action={formAction}>
      <LoadingButton
        type="submit"
        variant={variant}
        size={size}
        loading={pending}
        loadingLabel={getLoadingLabel(label)}
      >
        {icon}
        {label}
      </LoadingButton>
    </form>
  )
}

/**
 * Revision 流转按钮（提交审核 / 批准）：非破坏性直接提交。
 */
export function RevisionTransitionButton({
  action,
  label,
  variant = 'outline',
  size = 'sm',
  icon,
}: {
  action: BoundAction
  label: string
  variant?: 'default' | 'outline' | 'destructive'
  size?: 'default' | 'sm'
  icon?: ReactNode
}) {
  const [state, formAction, pending] = useActionState(action, initialState)
  const router = useRouter()

  useEffect(() => {
    if (state.error) toast.error(state.error)
    if (state.success) {
      toast.success(state.success)
      router.refresh()
    }
  }, [state, router])

  return (
    <form action={formAction}>
      <LoadingButton
        type="submit"
        variant={variant}
        size={size}
        loading={pending}
        loadingLabel={getLoadingLabel(label)}
      >
        {icon}
        {label}
      </LoadingButton>
    </form>
  )
}
