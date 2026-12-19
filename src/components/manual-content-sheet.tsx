'use client'

import { useState } from 'react'
import { createManualWordRevisionAction } from '@/app/dashboard/actions/content'
import { CrudSheet } from '@/components/crud-sheet'
import { SheetForm } from '@/components/sheet-layout'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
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

type Option = { id: string; name: string }
type Theme = Option & { scenes: string[] }

export function ManualContentSheet({
  wordId,
  purposes,
  themes,
  trigger,
  open,
  onOpenChange,
  defaultPurposeId,
  defaultThemeId,
}: {
  wordId: string
  purposes: Option[]
  themes: Theme[]
  /** `null` renders no trigger, for sheets opened from a menu. */
  trigger?: React.ReactElement | null
  open?: boolean
  onOpenChange?: (open: boolean) => void
  defaultPurposeId?: string
  defaultThemeId?: string
}) {
  const [themeId, setThemeId] = useState<string | null>(defaultThemeId ?? null)
  const theme = themes.find((item) => item.id === themeId)
  function options(
    name: string,
    label: string,
    items: Option[],
    value?: string | null,
    onValueChange?: (value: string | null) => void,
  ) {
    return (
      <Field>
        <FieldLabel htmlFor={`manual-${name}`}>{label}</FieldLabel>
        <Select
          name={name}
          required
          items={items.map((item) => ({ value: item.id, label: item.name }))}
          {...(onValueChange ? { value, onValueChange } : { defaultValue: value ?? undefined })}
        >
          <SelectTrigger id={`manual-${name}`} className="w-full">
            <SelectValue placeholder={`请选择${label}`} />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {items.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.name}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
    )
  }
  return (
    <CrudSheet
      action={createManualWordRevisionAction.bind(null, wordId)}
      title="人工录入"
      description="粘贴完整的结构化内容（JSON），保存为新草稿。"
      open={open}
      onOpenChange={onOpenChange}
      trigger={
        trigger === null ? undefined : (trigger ?? <Button variant="outline">人工录入</Button>)
      }
    >
      {({ state, formAction, pending }) => (
        <SheetForm
          action={formAction}
          actions={
            <LoadingButton type="submit" loading={pending} disabled={!themeId}>
              校验并保存
            </LoadingButton>
          }
        >
          {state.error ? (
            <Alert variant="destructive">
              <AlertDescription>{state.error}</AlertDescription>
            </Alert>
          ) : null}
          {options('purposeId', '学习用途', purposes, defaultPurposeId)}
          {options('themeId', '内容主题', themes, themeId, setThemeId)}
          {theme ? (
            <p className="text-sm text-muted-foreground">场景范围：{theme.scenes.join('、')}</p>
          ) : null}
          <Field>
            <FieldLabel htmlFor="manual-content">结构化内容（JSON）</FieldLabel>
            <Textarea
              id="manual-content"
              name="content"
              className="min-h-96 font-mono text-sm"
              placeholder={'{ "modules": [] }'}
              required
            />
          </Field>
        </SheetForm>
      )}
    </CrudSheet>
  )
}
