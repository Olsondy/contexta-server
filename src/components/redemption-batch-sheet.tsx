'use client'

import { Plus } from 'lucide-react'
import { useState } from 'react'
import { createRedemptionBatchAction } from '@/app/dashboard/actions/entitlements'
import { CrudSheet } from '@/components/crud-sheet'
import { entitlementTermsItems } from '@/components/entitlement-terms'
import { SheetForm } from '@/components/sheet-layout'
import { Button } from '@/components/ui/button'
import { DatePicker } from '@/components/ui/date-picker'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { LoadingButton } from '@/components/ui/loading-button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

const purposeItems = [
  { value: 'gift', label: '赠送' },
  { value: 'partner', label: '合作' },
  { value: 'campaign', label: '活动' },
]

export function RedemptionBatchSheet({
  wordbooks,
  defaultExpiresOn,
}: {
  wordbooks: Array<{ id: string; name: string; accessTier: 'free' | 'paid' }>
  defaultExpiresOn: string
}) {
  const termsItems = entitlementTermsItems(wordbooks)
  return (
    <CrudSheet
      action={createRedemptionBatchAction}
      title="生成兑换码"
      description="同一批次的码开通相同的权益，每个码只能使用一次。"
      trigger={
        <Button>
          <Plus aria-hidden="true" data-icon="inline-start" />
          生成兑换码
        </Button>
      }
    >
      {({ state, formAction, pending }) => (
        <SheetForm
          action={formAction}
          disabled={pending}
          actions={
            <LoadingButton type="submit" loading={pending} loadingLabel="正在生成…">
              生成
            </LoadingButton>
          }
        >
          <Field>
            <FieldLabel htmlFor="batch-name">批次名称</FieldLabel>
            <Input id="batch-name" name="name" maxLength={80} required />
          </Field>
          <Field>
            <FieldLabel htmlFor="batch-purpose">发放用途</FieldLabel>
            <Select name="purpose" defaultValue="gift" items={purposeItems}>
              <SelectTrigger id="batch-purpose">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {purposeItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel htmlFor="batch-terms">权益</FieldLabel>
            <Select name="terms" defaultValue="quarterly" items={termsItems}>
              <SelectTrigger id="batch-terms">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {termsItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel htmlFor="batch-count">数量</FieldLabel>
            <Input
              id="batch-count"
              name="codeCount"
              type="number"
              min={1}
              max={1000}
              step={1}
              defaultValue={10}
              required
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="batch-expires">兑换截止日期</FieldLabel>
            <ExpiresOnPicker defaultValue={defaultExpiresOn} />
            <FieldDescription>这一天结束后未使用的码失效，已兑换的权益不受影响。</FieldDescription>
          </Field>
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

function ExpiresOnPicker({ defaultValue }: { defaultValue: string }) {
  const [value, setValue] = useState(defaultValue)
  return (
    <DatePicker
      id="batch-expires"
      name="codesExpireOn"
      label="兑换截止日期"
      value={value}
      onChange={setValue}
      clearable={false}
    />
  )
}
