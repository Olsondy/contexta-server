'use client'

import { useRouter } from 'next/navigation'
import { useActionState, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { ContentActionState } from '@/app/dashboard/actions/content'
import type { CrudSheetAction } from '@/components/crud-sheet'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { LoadingButton } from '@/components/ui/loading-button'

const initialState: ContentActionState = {}

/** Renames a learning purpose; its identity and code stay, so wordbooks and content keep it. */
export function PurposeRenameDialog({
  purpose,
  action,
}: {
  purpose: { id: string; name: string }
  action: CrudSheetAction
}) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(purpose.name)
  const router = useRouter()
  const [state, formAction, pending] = useActionState(action, initialState)
  const handled = useRef<ContentActionState | null>(null)

  useEffect(() => {
    if (state.success && handled.current !== state) {
      handled.current = state
      toast.success(state.success)
      setOpen(false)
      router.refresh()
    }
  }, [state, router])

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setName(purpose.name)
      }}
    >
      <DialogTrigger render={<Button variant="outline" size="sm" />}>改名</DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <form action={formAction} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>学习用途改名</DialogTitle>
            <DialogDescription className="sr-only">
              修改学习用途“{purpose.name}”的名称
            </DialogDescription>
          </DialogHeader>
          <input type="hidden" name="purposeId" value={purpose.id} />
          <Field data-invalid={state.fieldErrors?.name ? true : undefined}>
            <FieldLabel htmlFor={`purpose-name-${purpose.id}`}>用途名称</FieldLabel>
            <Input
              id={`purpose-name-${purpose.id}`}
              name="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={80}
              autoComplete="off"
              aria-invalid={state.fieldErrors?.name ? true : undefined}
            />
            <FieldError>
              {state.fieldErrors?.name?.[0] ??
                (state.error && !state.fieldErrors ? state.error : undefined)}
            </FieldError>
          </Field>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>取消</DialogClose>
            <LoadingButton
              type="submit"
              loading={pending}
              disabled={!name.trim() || name.trim() === purpose.name}
            >
              保存
            </LoadingButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
