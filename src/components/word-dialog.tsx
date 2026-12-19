'use client'

import { Plus } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { type ReactElement, useActionState, useEffect, useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  type ContentActionState,
  createWordAction,
  updateWordAction,
} from '@/app/dashboard/actions/content'
import { Alert, AlertDescription } from '@/components/ui/alert'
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
import { MAX_LEMMA_LENGTH, normalizeLemma } from '@/modules/content/word-rules'

/** Base Word maintenance is the accepted single-field Dialog exception (ADR 0095). */
export function WordDialog({
  word,
  trigger,
  query = '',
  archived = 'active',
  page = 1,
}: {
  word?: { id: string; lemma: string }
  trigger?: ReactElement
  query?: string
  archived?: 'active' | 'archived' | 'all'
  page?: number
}) {
  const [open, setOpen] = useState(false)
  const [lemma, setLemma] = useState(word?.lemma ?? '')
  const [openedState, setOpenedState] = useState<ContentActionState | null>(null)
  const router = useRouter()
  const action = word ? updateWordAction.bind(null, word.id) : createWordAction
  const [state, formAction, pending] = useActionState(
    async (previous: ContentActionState, formData: FormData): Promise<ContentActionState> => {
      try {
        return await action(previous, formData)
      } catch {
        return { error: '保存失败，请稍后重试。' }
      }
    },
    {},
  )
  const handledSuccess = useRef<ContentActionState | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const inputId = useId()
  const errorId = `${inputId}-error`
  const visibleState = state === openedState ? {} : state

  useEffect(() => {
    if (!state.success || handledSuccess.current === state) return
    handledSuccess.current = state
    const excluded =
      archived === 'archived' ||
      !normalizeLemma(lemma).includes(normalizeLemma(query)) ||
      (!word && page > 1)
    toast.success(state.success, {
      description: excluded ? '如未在当前页显示，请返回第一页或调整筛选条件查看。' : undefined,
    })
    setOpen(false)
    router.refresh()
  }, [state, router, lemma, query, archived, page, word])

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return
        if (next) {
          setLemma(word?.lemma ?? '')
          setOpenedState(state)
        }
        setOpen(next)
      }}
    >
      <DialogTrigger
        render={
          trigger ?? (
            <Button>
              <Plus aria-hidden="true" data-icon="inline-start" />
              新建词条
            </Button>
          )
        }
      />
      <DialogContent initialFocus={inputRef} showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{word ? '编辑词条' : '新建词条'}</DialogTitle>
          <DialogDescription>{word ? '修改单词拼写。' : '登记一个基础单词。'}</DialogDescription>
        </DialogHeader>
        <form action={formAction} className="flex flex-col gap-4" aria-busy={pending}>
          {visibleState.error ? (
            <Alert variant="destructive">
              <AlertDescription>{visibleState.error}</AlertDescription>
            </Alert>
          ) : null}
          <Field>
            <FieldLabel htmlFor={inputId}>单词</FieldLabel>
            <Input
              ref={inputRef}
              id={inputId}
              name="lemma"
              value={lemma}
              onChange={(event) => setLemma(event.target.value)}
              maxLength={MAX_LEMMA_LENGTH}
              placeholder="例如：ubiquitous"
              lang="en"
              className="ctxa-type-word"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              disabled={pending}
              aria-invalid={Boolean(visibleState.fieldErrors?.lemma)}
              aria-describedby={visibleState.fieldErrors?.lemma ? errorId : undefined}
              required
            />
            <FieldError id={errorId}>{visibleState.fieldErrors?.lemma?.[0]}</FieldError>
          </Field>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" disabled={pending} />}>
              取消
            </DialogClose>
            <LoadingButton type="submit" loading={pending} loadingLabel="正在保存词条…">
              {word ? '保存修改' : '创建词条'}
            </LoadingButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
