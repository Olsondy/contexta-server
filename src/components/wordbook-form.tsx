'use client'

import { type ReactNode, useState } from 'react'
import type { ContentActionState } from '@/app/dashboard/actions/content'
import { SheetForm } from '@/components/sheet-layout'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { LoadingButton } from '@/components/ui/loading-button'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { WordbookCoverPicker } from '@/components/wordbook-cover-picker'
import { WordbookDescriptionField } from '@/components/wordbook-description-field'
import { formatPriceYuan } from '@/lib/format'
import { NEW_PURPOSE_VALUE } from '@/modules/content/generation/wordbook-purpose-field'
import {
  WORDBOOK_NAME_MAX_LENGTH,
  WORDBOOK_TITLE_EN_MAX_LENGTH,
  type WordbookCoverPresetKey,
} from '@/modules/content/wordbook-cover-presets'

export type WordbookFormValues = {
  name: string
  titleEn: string
  coverPresetKey: WordbookCoverPresetKey
  purposeName: string
  themeName?: string
  description: string
  /** Present only for administrators who may change paid access (ADR 0104). */
  accessTier?: 'free' | 'paid'
}

export type WordbookPricingOptions = {
  tierId: string | null
  revision: number | null
  tiers: Array<{ id: string; name: string; priceFen: number }>
}

/** Store tiers for every card on a list; each card derives its own `WordbookPricingOptions`. */
export type WordbookPricingCatalog = {
  revision: number | null
  tiers: WordbookPricingOptions['tiers']
  wordbookTiers: Record<string, string>
}

export type WordbookPurposeOption = { id: string; name: string }

export function WordbookForm({
  mode,
  state,
  formAction,
  pending,
  defaultValues,
  purposeOptions = [],
  themeOptions = [],
  cancelAction,
  pricing,
}: {
  mode: 'create' | 'edit'
  state: ContentActionState
  formAction: (formData: FormData) => void
  pending: boolean
  defaultValues?: WordbookFormValues
  purposeOptions?: WordbookPurposeOption[]
  themeOptions?: Array<{ id: string; name: string; scenes: string[] }>
  pricing?: WordbookPricingOptions
  cancelAction?: ReactNode
}) {
  const [accessTier, setAccessTier] = useState(defaultValues?.accessTier)
  const tierItems = [
    { value: 'none', label: '不指定价位（停售）' },
    ...(pricing?.tiers ?? []).map((tier) => ({
      value: tier.id,
      label: `${tier.name} · ¥${formatPriceYuan(tier.priceFen)}`,
    })),
  ]
  const purposeItems = [
    ...purposeOptions.map((purpose) => ({ value: purpose.id, label: purpose.name })),
    { value: NEW_PURPOSE_VALUE, label: '新建用途' },
  ]
  const [purposeValue, setPurposeValue] = useState<string | null>(
    purposeOptions.length === 0 ? NEW_PURPOSE_VALUE : null,
  )
  const [themeId, setThemeId] = useState<string | null>(null)
  const themeItems = themeOptions.map((theme) => ({
    value: theme.id,
    label: theme.name,
  }))
  const [description, setDescription] = useState(defaultValues?.description ?? '')
  const nameFields = (
    <div className="flex min-w-0 flex-col gap-5">
      <Field>
        <FieldLabel htmlFor="wordbook-name">词本名称</FieldLabel>
        <Input
          id="wordbook-name"
          name="name"
          defaultValue={defaultValues?.name}
          maxLength={WORDBOOK_NAME_MAX_LENGTH}
          aria-invalid={state.fieldErrors?.name ? true : undefined}
          aria-describedby={state.fieldErrors?.name ? 'wordbook-name-error' : undefined}
          required
        />
        <FieldError id="wordbook-name-error">{state.fieldErrors?.name?.[0]}</FieldError>
      </Field>
      <Field>
        <FieldLabel htmlFor="wordbook-title-en">英文标题</FieldLabel>
        <Input
          id="wordbook-title-en"
          name="titleEn"
          lang="en"
          defaultValue={defaultValues?.titleEn}
          maxLength={WORDBOOK_TITLE_EN_MAX_LENGTH}
          aria-invalid={state.fieldErrors?.titleEn ? true : undefined}
          aria-describedby={state.fieldErrors?.titleEn ? 'wordbook-title-en-error' : undefined}
          required
        />
        <FieldError id="wordbook-title-en-error">{state.fieldErrors?.titleEn?.[0]}</FieldError>
      </Field>
    </div>
  )
  return (
    <SheetForm
      action={formAction}
      bodyClassName="space-y-6 px-5 pt-2 pb-6 sm:px-6"
      actions={
        <>
          {cancelAction}
          <LoadingButton
            type="submit"
            loading={pending}
            loadingLabel="正在保存词本…"
            disabled={mode === 'create' && !themeId}
          >
            {mode === 'create' ? '创建词本' : '保存修改'}
          </LoadingButton>
        </>
      }
    >
      {state.error ? (
        <Alert variant="destructive">
          <AlertDescription>{state.error}</AlertDescription>
        </Alert>
      ) : null}

      {mode === 'edit' && defaultValues ? (
        <>
          <WordbookCoverPicker
            defaultValue={defaultValues.coverPresetKey}
            pending={pending}
            error={state.fieldErrors?.coverPresetKey?.[0]}
          >
            {nameFields}
          </WordbookCoverPicker>
          <dl className="grid gap-2 border-b pb-5 text-sm">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <dt className="text-muted-foreground">学习用途</dt>
              <dd className="min-w-0 font-medium wrap-anywhere">{defaultValues.purposeName}</dd>
              <dd className="text-muted-foreground">创建后不可修改</dd>
            </div>
            {defaultValues.themeName ? (
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <dt className="text-muted-foreground">内容主题</dt>
                <dd className="min-w-0 font-medium wrap-anywhere">{defaultValues.themeName}</dd>
                <dd className="text-muted-foreground">创建后不可修改</dd>
              </div>
            ) : null}
          </dl>
          {defaultValues.accessTier ? (
            <fieldset className="grid gap-2" disabled={pending}>
              <legend className="mb-2 text-sm font-medium">访问</legend>
              <RadioGroup
                name="accessTier"
                value={accessTier}
                onValueChange={(value) => setAccessTier(value as 'free' | 'paid')}
                className="grid grid-cols-2 gap-2"
              >
                {(
                  [
                    ['free', '免费'],
                    ['paid', '付费'],
                  ] as const
                ).map(([value, label]) => (
                  <label
                    key={value}
                    htmlFor={`wordbook-access-${value}`}
                    className="flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-md border px-3 text-sm has-data-checked:border-accent has-data-checked:bg-accent-muted has-data-checked:text-accent-muted-foreground md:min-h-9"
                  >
                    <RadioGroupItem id={`wordbook-access-${value}`} value={value} />
                    {label}
                  </label>
                ))}
              </RadioGroup>
              <FieldDescription>付费词本只开放试学词，其余词需要词本权益。</FieldDescription>
            </fieldset>
          ) : null}
          {accessTier === 'paid' && pricing ? (
            <Field>
              <input type="hidden" name="storeRevision" value={pricing.revision ?? ''} />
              <FieldLabel htmlFor="wordbook-price-tier">价位</FieldLabel>
              <Select
                name="tierId"
                items={tierItems}
                defaultValue={pricing.tierId ?? 'none'}
                disabled={pending}
              >
                <SelectTrigger id="wordbook-price-tier" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {tierItems.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
          ) : null}
        </>
      ) : (
        <div className="space-y-5">
          {nameFields}
          <Field>
            <FieldLabel htmlFor="wordbook-purpose">学习用途</FieldLabel>
            <Select
              name="purposeId"
              items={purposeItems}
              value={purposeValue}
              onValueChange={(value) => setPurposeValue(value)}
              required
            >
              <SelectTrigger
                id="wordbook-purpose"
                className="w-full"
                aria-invalid={state.fieldErrors?.purposeId ? true : undefined}
              >
                <SelectValue placeholder="请选择学习用途" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {purposeItems.map((purpose) => (
                    <SelectItem key={purpose.value} value={purpose.value}>
                      {purpose.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <FieldDescription>学习用途创建后不可修改。</FieldDescription>
            <FieldError>{state.fieldErrors?.purposeId?.[0]}</FieldError>
          </Field>
          {purposeValue === NEW_PURPOSE_VALUE ? (
            <Field>
              <FieldLabel htmlFor="wordbook-new-purpose">新用途名称</FieldLabel>
              <Input
                id="wordbook-new-purpose"
                name="newPurposeName"
                required
                maxLength={80}
                aria-invalid={state.fieldErrors?.newPurposeName ? true : undefined}
              />
              <FieldError>{state.fieldErrors?.newPurposeName?.[0]}</FieldError>
            </Field>
          ) : null}
          <Field>
            <FieldLabel htmlFor="wordbook-theme">内容主题</FieldLabel>
            <Select
              name="themeId"
              items={themeItems}
              value={themeId}
              onValueChange={setThemeId}
              required
            >
              <SelectTrigger
                id="wordbook-theme"
                className="w-full"
                aria-invalid={state.fieldErrors?.themeId ? true : undefined}
              >
                <SelectValue placeholder="请选择内容主题" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {themeItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <FieldDescription>
              {themeOptions.length === 0
                ? '暂无可用主题，请先在用途主题中新建主题。'
                : themeOptions.find((theme) => theme.id === themeId)?.scenes.join('、')}
            </FieldDescription>
            <FieldError>{state.fieldErrors?.themeId?.[0]}</FieldError>
          </Field>
        </div>
      )}

      <WordbookDescriptionField
        id="wordbook-description"
        value={description}
        onValueChange={setDescription}
        error={state.fieldErrors?.description?.[0]}
      />
    </SheetForm>
  )
}
