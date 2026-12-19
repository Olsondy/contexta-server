'use client'

import { saveBuddyCatalogAction } from '@/app/dashboard/(protected)/settings/buddies/actions'
import { CrudSheet } from '@/components/crud-sheet'
import { SheetForm } from '@/components/sheet-layout'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldError, FieldLabel, FieldSet } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { LoadingButton } from '@/components/ui/loading-button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import type { listBuddyCatalog } from '@/modules/learning-rewards/admin-buddy-service'
import { basicBuddyFormId } from '@/modules/learning-rewards/buddy-registry'

type Item = Awaited<ReturnType<typeof listBuddyCatalog>>[number]

function BuddyEditor({ item }: { item: Item }) {
  const paid = item.acquisition === 'redeem'
  return (
    <CrudSheet
      action={saveBuddyCatalogAction}
      trigger={
        <Button variant="outline" size="sm">
          编辑
        </Button>
      }
      title={item.name}
      description={
        item.forms.length > 1
          ? paid
            ? '修改名称、进阶形态所需等级、兑换价格与上架状态'
            : '修改名称与进阶形态所需等级'
          : paid
            ? '修改名称、兑换价格与上架状态'
            : '修改名称'
      }
      contentClassName="data-[side=right]:w-full sm:max-w-md"
    >
      {({ state, formAction, pending }) => (
        <SheetForm
          action={formAction}
          actions={
            <LoadingButton type="submit" loading={pending} loadingLabel="正在保存伙伴定义…">
              保存伙伴定义
            </LoadingButton>
          }
        >
          <input type="hidden" name="buddyId" value={item.id} />
          <p className="text-sm text-muted-foreground">{item.id}</p>
          <FieldSet disabled={pending}>
            <Field data-invalid={Boolean(state.fieldErrors?.name)}>
              <FieldLabel htmlFor={`${item.id}-name`}>伙伴名称</FieldLabel>
              <Input
                id={`${item.id}-name`}
                name="name"
                maxLength={20}
                required
                defaultValue={item.name}
                aria-invalid={Boolean(state.fieldErrors?.name)}
                aria-describedby={state.fieldErrors?.name ? `${item.id}-name-error` : undefined}
              />
              <FieldError id={`${item.id}-name-error`}>
                {state.fieldErrors?.name?.join('；')}
              </FieldError>
            </Field>
            {item.forms.map((form, index) => {
              const errors = state.fieldErrors?.[`forms.${index}.name`]
              const levelErrors = state.fieldErrors?.[`forms.${index}.requiredLevel`]
              const id = `${item.id}-form-${form.formId}`
              return (
                <div
                  key={form.formId}
                  className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem] sm:items-start"
                >
                  <input type="hidden" name="formId" value={form.formId} />
                  <Field data-invalid={Boolean(errors)}>
                    <FieldLabel htmlFor={id}>{`形态名称 · ${form.defaultName}`}</FieldLabel>
                    <Input
                      id={id}
                      name={`formName:${form.formId}`}
                      maxLength={20}
                      required
                      defaultValue={form.name}
                      aria-invalid={Boolean(errors)}
                      aria-describedby={errors ? `${id}-error` : undefined}
                    />
                    <FieldError id={`${id}-error`}>{errors?.join('；')}</FieldError>
                  </Field>
                  {form.formId === basicBuddyFormId ? null : (
                    <Field data-invalid={Boolean(levelErrors)}>
                      <FieldLabel htmlFor={`${id}-level`}>所需等级</FieldLabel>
                      <Input
                        id={`${id}-level`}
                        name={`formLevel:${form.formId}`}
                        type="number"
                        min={1}
                        max={item.maximumLevel}
                        step={1}
                        required
                        defaultValue={form.requiredLevel ?? ''}
                        aria-invalid={Boolean(levelErrors)}
                        aria-describedby={levelErrors ? `${id}-level-error` : undefined}
                      />
                      <FieldError id={`${id}-level-error`}>{levelErrors?.join('；')}</FieldError>
                    </Field>
                  )}
                </div>
              )
            })}
            {paid ? (
              <>
                <Field data-invalid={Boolean(state.fieldErrors?.pricePoints)}>
                  <FieldLabel htmlFor={`${item.id}-price`}>兑换价格（积分）</FieldLabel>
                  <Input
                    id={`${item.id}-price`}
                    name="pricePoints"
                    type="number"
                    min={1}
                    max={1_000_000}
                    step={1}
                    required
                    defaultValue={item.pricePoints}
                    aria-invalid={Boolean(state.fieldErrors?.pricePoints)}
                    aria-describedby={
                      state.fieldErrors?.pricePoints ? `${item.id}-price-error` : undefined
                    }
                  />
                  <FieldError id={`${item.id}-price-error`}>
                    {state.fieldErrors?.pricePoints?.join('；')}
                  </FieldError>
                </Field>
                <Field orientation="horizontal">
                  <Checkbox
                    id={`${item.id}-enabled`}
                    name="enabled"
                    defaultChecked={item.enabled}
                  />
                  <FieldLabel htmlFor={`${item.id}-enabled`}>上架</FieldLabel>
                </Field>
              </>
            ) : null}
          </FieldSet>
          {state.error ? <FieldError>{state.error}</FieldError> : null}
        </SheetForm>
      )}
    </CrudSheet>
  )
}

export function BuddySettings({ items }: { items: Awaited<ReturnType<typeof listBuddyCatalog>> }) {
  return (
    <div className="space-y-4">
      <div className="overflow-hidden rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>伙伴</TableHead>
              <TableHead>形态</TableHead>
              <TableHead>获取方式</TableHead>
              <TableHead>兑换价格</TableHead>
              <TableHead>状态</TableHead>
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((item) => (
              // Saved values remount the row so the editor reopens with server defaults.
              <TableRow
                key={[
                  item.id,
                  item.name,
                  ...item.forms.map((form) => `${form.name}@${form.requiredLevel ?? ''}`),
                  item.pricePoints,
                  item.enabled,
                ].join(':')}
              >
                <TableCell>
                  <p className="font-medium">{item.name}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{item.id}</p>
                </TableCell>
                <TableCell>
                  <ul className="grid gap-0.5">
                    {item.forms.map((form) => (
                      <li key={form.formId}>
                        {form.name}
                        {form.formId === basicBuddyFormId ? null : (
                          <span className="text-muted-foreground tabular-nums">
                            {' · '}
                            {form.requiredLevel === null
                              ? '未设置等级'
                              : `Lv ${form.requiredLevel}`}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </TableCell>
                <TableCell>{item.acquisition === 'free' ? '免费领取' : '积分兑换'}</TableCell>
                <TableCell className="tabular-nums">
                  {item.acquisition === 'free' ? '—' : `${item.pricePoints} 积分`}
                </TableCell>
                <TableCell>
                  <Badge variant="status">
                    <BadgeDot
                      tone={item.acquisition === 'free' || item.enabled ? 'success' : 'neutral'}
                    />
                    <BadgeLabel>
                      {item.acquisition === 'free' ? '可领取' : item.enabled ? '已上架' : '已下架'}
                    </BadgeLabel>
                  </Badge>
                </TableCell>
                <TableCell className="text-right">
                  <BuddyEditor item={item} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <p className="text-sm text-muted-foreground">
        改名立即对学习者生效；进阶形态在账户达到所需等级后自动解锁。改价只影响后续兑换，下架不影响已拥有的伙伴。
      </p>
    </div>
  )
}
