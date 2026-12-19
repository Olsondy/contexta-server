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
import { cn } from '@/lib/utils'
import type { RevisionSectionForm } from '@/modules/content/revision-section-edit'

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
  const [values, setValues] = useState(() =>
    Object.fromEntries(editor.form.fields.map((field) => [field.name, field.value])),
  )
  const groups = [...new Set(editor.form.fields.map((field) => field.group))]
  useEffect(() => {
    title.current?.focus()
  }, [])
  useEffect(() => {
    if (!state.success) return
    toast.success(state.success)
    close()
    router.refresh()
  }, [state, close, router])
  return (
    <form
      action={action}
      className={cn('space-y-5', fieldLayout === 'row' && 'max-w-4xl')}
      aria-label={editor.form.title}
    >
      <h3 className="text-base font-semibold" tabIndex={-1} ref={title}>
        {editor.form.title}
      </h3>
      <input type="hidden" name="contentHash" value={editor.contentHash} />
      <fieldset disabled={pending} className="min-w-0 space-y-6">
        {state.error ? (
          <Alert variant="destructive">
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
              fieldLayout === 'row' ? 'grid gap-4 sm:grid-cols-3' : 'space-y-4',
            )}
          >
            {/* A lone group repeats the form title, so keep it for assistive tech only. */}
            <legend className={groups.length > 1 ? 'mb-3 text-sm font-medium' : 'sr-only'}>
              {group}
            </legend>
            {editor.form.fields
              .filter((field) => field.group === group)
              .map((field) => {
                const fieldId = `${id}-${field.name}`
                const error = state.fieldErrors?.[field.name]?.[0]
                const props = {
                  id: fieldId,
                  name: `field.${field.name}`,
                  value: values[field.name] ?? '',
                  onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
                    setValues((current) => ({ ...current, [field.name]: event.target.value })),
                  required: true,
                  'aria-invalid': error ? true : undefined,
                  'aria-describedby': error ? `${fieldId}-error` : undefined,
                }
                return (
                  <Field key={field.name}>
                    <FieldLabel htmlFor={fieldId}>{field.label}</FieldLabel>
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
                      <Textarea {...props} maxLength={20_000} className="min-h-24" />
                    ) : (
                      <Input {...props} maxLength={20_000} />
                    )}
                    {error ? <FieldError id={`${fieldId}-error`}>{error}</FieldError> : null}
                  </Field>
                )
              })}
          </fieldset>
        ))}
        {editor.form.note ? (
          <p className="text-sm leading-relaxed text-muted-foreground">{editor.form.note}</p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2 border-t pt-4">
          <Button type="button" variant="outline" onClick={close}>
            取消
          </Button>
          <LoadingButton type="submit" loading={pending} loadingLabel="保存中…">
            保存修改
          </LoadingButton>
        </div>
      </fieldset>
    </form>
  )
}
