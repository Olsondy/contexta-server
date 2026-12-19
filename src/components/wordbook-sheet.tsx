'use client'

import { Plus } from 'lucide-react'
import { useState } from 'react'
import { createWordbookAction, updateWordbookAction } from '@/app/dashboard/actions/content'
import { CrudSheet } from '@/components/crud-sheet'
import { Button } from '@/components/ui/button'
import { SheetClose } from '@/components/ui/sheet'
import {
  WordbookForm,
  type WordbookFormValues,
  type WordbookPricingOptions,
  type WordbookPurposeOption,
} from '@/components/wordbook-form'

export function WordbookSheet({
  mode,
  wordbookId,
  defaultValues,
  purposeOptions,
  themeOptions,
  trigger,
  pricing,
}: {
  mode: 'create' | 'edit'
  wordbookId?: string
  defaultValues?: WordbookFormValues
  purposeOptions?: WordbookPurposeOption[]
  themeOptions?: Array<{ id: string; name: string; scenes: string[] }>
  pricing?: WordbookPricingOptions
  trigger?: React.ReactElement
}) {
  const [snapshot, setSnapshot] = useState({ defaultValues, pricing, session: 0 })
  const action =
    mode === 'create' ? createWordbookAction : updateWordbookAction.bind(null, wordbookId ?? '')
  return (
    <CrudSheet
      action={action}
      onOpenChange={(open) => {
        if (open)
          setSnapshot((previous) => ({ defaultValues, pricing, session: previous.session + 1 }))
      }}
      trigger={
        trigger ?? (
          <Button>
            <Plus aria-hidden="true" data-icon="inline-start" />
            新建词本
          </Button>
        )
      }
      title={mode === 'create' ? '新建词本' : '编辑词本'}
      contentClassName="w-full gap-2 sm:max-w-xl [&_[data-slot=sheet-header]]:px-5 [&_[data-slot=sheet-header]]:pt-5 [&_[data-slot=sheet-header]]:pr-12 [&_[data-slot=sheet-footer]]:px-5 sm:[&_[data-slot=sheet-header]]:px-6 sm:[&_[data-slot=sheet-header]]:pt-6 sm:[&_[data-slot=sheet-header]]:pr-12 sm:[&_[data-slot=sheet-footer]]:px-6"
      description={
        mode === 'create'
          ? '填写词本名称、学习用途、内容主题和可选说明。'
          : defaultValues?.accessTier
            ? '更新名称、英文标题、描述、封面和访问。'
            : '更新名称、英文标题、描述和封面。'
      }
    >
      {({ state, formAction, pending }) => (
        <WordbookForm
          key={snapshot.session}
          mode={mode}
          state={state}
          formAction={formAction}
          pending={pending}
          defaultValues={snapshot.defaultValues}
          pricing={snapshot.pricing}
          purposeOptions={purposeOptions}
          themeOptions={themeOptions}
          cancelAction={
            <SheetClose render={<Button type="button" variant="outline" disabled={pending} />}>
              取消
            </SheetClose>
          }
        />
      )}
    </CrudSheet>
  )
}
