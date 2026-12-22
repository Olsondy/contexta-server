'use client'

import { useRouter } from 'next/navigation'
import {
  type ReactNode,
  useActionState,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'
import { toast } from 'sonner'
import type { ContentActionState } from '@/app/dashboard/actions/content'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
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
import { textChange } from '@/lib/text-change'
import { cn } from '@/lib/utils'
import type {
  RevisionSectionField,
  RevisionSectionForm,
} from '@/modules/content/revision-section-edit'

export type RevisionSectionEditorConfig = {
  form: RevisionSectionForm
  contentHash: string
  action: (state: ContentActionState, data: FormData) => Promise<ContentActionState>
}

/** The reading stays server-rendered; only an explicitly opened section becomes a form. */
export function RevisionSectionEditor({
  editor,
  heading,
  children,
  label = '编辑',
  fieldLayout = 'stack',
}: {
  editor?: RevisionSectionEditorConfig
  heading: ReactNode
  children?: ReactNode
  label?: string
  /** `row` places short single-line fields side by side, e.g. pronunciation text. */
  fieldLayout?: 'stack' | 'row'
}) {
  const [editing, setEditing] = useState<RevisionSectionEditorConfig | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const close = useCallback(() => {
    setEditing(null)
    requestAnimationFrame(() => trigger.current?.focus())
  }, [])
  if (editing) {
    return <RevisionSectionFormView editor={editing} close={close} fieldLayout={fieldLayout} />
  }
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">{heading}</div>
        {editor ? (
          <Button
            variant="ghost"
            size="sm"
            ref={trigger}
            onClick={() => setEditing(editor)}
            aria-label={editor.form.title}
          >
            {label}
          </Button>
        ) : null}
      </div>
      {children}
    </>
  )
}

/** What an edited field changes against the saved draft, with a way back. */
function FieldChange({
  field,
  value,
  restore,
}: {
  field: RevisionSectionField
  value: string
  restore: () => void
}) {
  const text = (raw: string) => field.options?.find((option) => option.value === raw)?.label ?? raw
  const change = textChange(text(field.value), text(value))
  return (
    <div className="flex items-start justify-between gap-3 px-2">
      <p className="min-w-0 text-sm leading-6 whitespace-pre-wrap wrap-anywhere">
        {change.before}
        {change.removed ? <del className="text-destructive">{change.removed}</del> : null}
        {change.added ? (
          <ins className="font-semibold underline underline-offset-4">{change.added}</ins>
        ) : null}
        {change.after}
      </p>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={restore}
        aria-label={`还原${field.group} ${field.label}`}
      >
        还原
      </Button>
    </div>
  )
}

function RevisionSectionFormView({
  editor,
  close,
  fieldLayout,
}: {
  editor: RevisionSectionEditorConfig
  close: () => void
  fieldLayout: 'stack' | 'row'
}) {
  const [state, action, pending] = useActionState(editor.action, {})
  const router = useRouter()
  const id = useId()
  const title = useRef<HTMLHeadingElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const [values, setValues] = useState(() =>
    Object.fromEntries(editor.form.fields.map((field) => [field.name, field.value])),
  )
  const inline = fieldLayout === 'stack'
  const changedCount = editor.form.fields.filter(
    (field) => values[field.name] !== field.value,
  ).length
  const groups = [...new Set(editor.form.fields.map((field) => field.group))]
  useEffect(() => {
    title.current?.focus()
  }, [])
  // The save bar stays in view, so bring the problem to the operator instead of failing off-screen.
  useEffect(() => {
    if (!state.error) return
    const target =
      form.current?.querySelector<HTMLElement>('[aria-invalid="true"]') ??
      form.current?.querySelector<HTMLElement>('[data-form-error]')
    target?.focus()
  }, [state])
  useEffect(() => {
    if (!state.success) return
    toast.success(state.success)
    close()
    router.refresh()
  }, [state, close, router])
  return (
    <form
      ref={form}
      action={action}
      className={cn('@container space-y-5', !inline && 'max-w-4xl')}
      aria-label={editor.form.title}
    >
      <h3 className="text-base font-semibold" tabIndex={-1} ref={title}>
        {editor.form.title}
      </h3>
      <input type="hidden" name="contentHash" value={editor.contentHash} />
      <fieldset disabled={pending} className="min-w-0 space-y-6">
        {state.error ? (
          <Alert variant="destructive" data-form-error tabIndex={-1}>
            <AlertDescription>
              <p>{state.error}</p>
              {state.fieldErrors?.content ? (
                <ul className="mt-2 list-disc space-y-1 pl-4">
                  {[
                    ...new Set(
                      state.fieldErrors.content.map((message) =>
                        message.replace(/^[A-Z_]+ [^:]+: /u, ''),
                      ),
                    ),
                  ].map((message) => (
                    <li key={message}>{message}</li>
                  ))}
                </ul>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}
        {groups.map((group) => (
          <fieldset
            key={group}
            className={cn(
              'min-w-0',
              inline ? 'space-y-1 border-t pt-4' : 'grid gap-4 sm:grid-cols-3',
            )}
          >
            {/* A lone group repeats the form title, so keep it for assistive tech only. */}
            <legend
              className={
                groups.length > 1 ? 'float-left mb-2 w-full text-sm font-medium' : 'sr-only'
              }
            >
              {group}
            </legend>
            {editor.form.fields
              .filter((field) => field.group === group)
              .map((field) => {
                const fieldId = `${id}-${field.name}`
                const error = state.fieldErrors?.[field.name]?.[0]
                const changed = values[field.name] !== field.value
                const english = !/\p{Script=Han}/u.test(field.value)
                const variant: 'plain' | 'default' = inline ? 'plain' : 'default'
                const props = {
                  id: fieldId,
                  name: `field.${field.name}`,
                  value: values[field.name] ?? '',
                  onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
                    setValues((current) => ({ ...current, [field.name]: event.target.value })),
                  required: true,
                  variant,
                  lang: english ? 'en' : undefined,
                  'aria-invalid': error ? true : undefined,
                  'aria-describedby': error ? `${fieldId}-error` : undefined,
                }
                return (
                  <Field
                    key={field.name}
                    className={cn(
                      inline &&
                        'clear-both grid gap-x-3 gap-y-0 rounded-md p-1 @md:grid-cols-[6rem_minmax(0,1fr)]',
                      inline && changed && 'bg-accent-muted text-accent-muted-foreground',
                    )}
                  >
                    <FieldLabel
                      htmlFor={fieldId}
                      className={cn(
                        inline && 'self-start px-2 pt-2 text-xs @md:px-1',
                        inline && !changed && 'text-muted-foreground',
                      )}
                    >
                      {field.label}
                    </FieldLabel>
                    <div className="min-w-0 space-y-1">
                      {field.options ? (
                        <Select
                          name={props.name}
                          value={values[field.name] ?? ''}
                          onValueChange={(value) => {
                            if (typeof value === 'string')
                              setValues((current) => ({ ...current, [field.name]: value }))
                          }}
                          items={field.options}
                          required
                        >
                          <SelectTrigger
                            id={fieldId}
                            className="w-full"
                            aria-invalid={props['aria-invalid']}
                            aria-describedby={props['aria-describedby']}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectGroup>
                              {field.options.map((option) => (
                                <SelectItem key={option.value} value={option.value}>
                                  {option.label}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      ) : field.multiline ? (
                        <Textarea
                          {...props}
                          maxLength={20_000}
                          className={cn('scroll-mb-28', english && 'ctxa-type-word')}
                        />
                      ) : (
                        <Input
                          {...props}
                          maxLength={20_000}
                          className={cn('scroll-mb-28', inline && english && 'ctxa-type-word')}
                        />
                      )}
                      {error ? <FieldError id={`${fieldId}-error`}>{error}</FieldError> : null}
                      {inline && changed ? (
                        <FieldChange
                          field={field}
                          value={values[field.name] ?? ''}
                          restore={() =>
                            setValues((current) => ({ ...current, [field.name]: field.value }))
                          }
                        />
                      ) : null}
                    </div>
                  </Field>
                )
              })}
          </fieldset>
        ))}
        {editor.form.note ? (
          <p className="text-sm leading-relaxed text-muted-foreground">{editor.form.note}</p>
        ) : null}
        <div className="ctxa-sticky-actions sticky bottom-0 z-10 mt-10 flex flex-wrap items-center justify-end gap-2 py-3">
          <span className="mr-auto text-sm text-muted-foreground tabular-nums" aria-live="polite">
            {changedCount ? `已改 ${changedCount} 处` : '未修改'}
          </span>
          <Button type="button" variant="outline" onClick={close}>
            取消
          </Button>
          <LoadingButton
            type="submit"
            loading={pending}
            loadingLabel="保存中…"
            disabled={changedCount === 0}
          >
            保存修改
          </LoadingButton>
        </div>
      </fieldset>
    </form>
  )
}
