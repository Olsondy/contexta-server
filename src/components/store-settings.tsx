'use client'

import { Pencil, Plus } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { type ReactNode, startTransition, useActionState, useEffect, useState } from 'react'
import { toast } from 'sonner'
import {
  deactivatePriceTierAction,
  saveMembershipSettingsAction,
  savePriceTierAction,
  setStoreOfferListedAction,
} from '@/app/dashboard/(protected)/settings/parameters/system-actions'
import { CopyableId } from '@/components/agent/copyable-id'
import { CrudSheet, type CrudSheetAction, type CrudSheetFormContext } from '@/components/crud-sheet'
import { SheetForm } from '@/components/sheet-layout'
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
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DateTimePicker } from '@/components/ui/date-time-picker'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { LoadingButton } from '@/components/ui/loading-button'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { businessDateTimeInput, getSystemTimeZone } from '@/lib/business-calendar'
import { formatDateTime, formatPriceYuan } from '@/lib/format'
import type { StoreItem, StoreOffer } from '@/modules/purchases/domain'
import type { StoreSettings } from '@/modules/purchases/store-settings'

type Tier = StoreSettings['tiers'][number]

function Status({ label, positive = false }: { label: string; positive?: boolean }) {
  return (
    <Badge variant="status">
      <BadgeDot tone={positive ? 'success' : 'neutral'} />
      <BadgeLabel>{label}</BadgeLabel>
    </Badge>
  )
}

function ItemSummary({ item }: { item: StoreItem }) {
  return (
    <div className="space-y-1">
      <p className="font-medium wrap-anywhere">{item.name}</p>
      <p className="tabular-nums">¥{formatPriceYuan(item.priceFen)}</p>
      <CopyableId label="道具 ID" labelHidden value={item.productId} />
    </div>
  )
}

function ScheduledSummary({ offer }: { offer: StoreOffer }) {
  return offer.scheduledSwitch ? (
    <div className="space-y-2">
      <ItemSummary item={offer.scheduledSwitch.item} />
      <time
        className="text-sm tabular-nums text-muted-foreground"
        dateTime={offer.scheduledSwitch.switchAt}
      >
        {formatDateTime(offer.scheduledSwitch.switchAt)} 起自动生效
      </time>
    </div>
  ) : (
    <span className="text-muted-foreground">未安排</span>
  )
}

function ProductIdField({
  id,
  name,
  defaultValue,
}: {
  id: string
  name: string
  defaultValue: string
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>道具 ID</FieldLabel>
      <Input
        id={id}
        name={name}
        defaultValue={defaultValue}
        required
        maxLength={20}
        pattern="[A-Za-z0-9_\-]{1,20}"
        autoComplete="off"
        spellCheck={false}
        className="font-mono"
      />
    </Field>
  )
}

function ItemFields({ prefix, item }: { prefix: string; item: StoreItem }) {
  return (
    <div className="space-y-4">
      <ProductIdField
        id={`${prefix}-id`}
        name={`${prefix}ProductId`}
        defaultValue={item.productId}
      />
      <Field>
        <FieldLabel htmlFor={`${prefix}-name`}>道具名称</FieldLabel>
        <Input
          id={`${prefix}-name`}
          name={`${prefix}Name`}
          defaultValue={item.name}
          required
          maxLength={20}
        />
      </Field>
      <PriceField name={`${prefix}Price`} defaultFen={item.priceFen} />
    </div>
  )
}

function PriceField({ name, defaultFen }: { name: string; defaultFen: number }) {
  return (
    <Field>
      <FieldLabel htmlFor={`store-${name}`}>价格（元）</FieldLabel>
      <Input
        id={`store-${name}`}
        name={name}
        type="number"
        min={0.01}
        max={10000}
        step={0.01}
        defaultValue={formatPriceYuan(defaultFen)}
        required
      />
    </Field>
  )
}

function SwitchTime({ label, value }: { label: string; value?: string }) {
  return (
    <Field>
      <FieldLabel htmlFor="store-switchAt">
        {label}（{getSystemTimeZone()}）
      </FieldLabel>
      <DateTimePicker
        id="store-switchAt"
        name="switchAt"
        label={label}
        defaultValue={value ? businessDateTimeInput(new Date(value)) : ''}
      />
    </Field>
  )
}

/** Capture the actual submitted values; confirmation never reads a refreshed server snapshot. */
function OfferForm({
  state,
  formAction,
  pending,
  revision,
  requiresConfirmation,
  children,
}: CrudSheetFormContext & {
  revision: number | null
  requiresConfirmation: boolean
  children: ReactNode
}) {
  const [confirmation, setConfirmation] = useState<FormData | null>(null)
  return (
    <>
      <SheetForm
        action={formAction}
        disabled={pending}
        onSubmit={(event) => {
          if (!requiresConfirmation) return
          event.preventDefault()
          setConfirmation(new FormData(event.currentTarget))
        }}
        actions={
          <LoadingButton type="submit" loading={pending} loadingLabel="正在保存…">
            保存
          </LoadingButton>
        }
      >
        <input type="hidden" name="revision" value={revision ?? ''} />
        <input type="hidden" name="confirmed" value="false" />
        {children}
        {state.error ? (
          <p role="alert" className="text-sm text-destructive">
            {state.error}
          </p>
        ) : null}
      </SheetForm>
      <AlertDialog
        open={confirmation !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmation(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>保存已上架商品的修改？</AlertDialogTitle>
            <AlertDialogDescription>
              请先在微信后台登记或修改对应道具，核对 ID、名称和价格一致后再保存。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel render={<Button variant="outline" />}>返回核对</AlertDialogCancel>
            <Button
              onClick={() => {
                if (!confirmation) return
                confirmation.set('confirmed', 'true')
                startTransition(() => formAction(confirmation))
                setConfirmation(null)
              }}
            >
              已核对，保存
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function MembershipForm({
  snapshot,
  ...context
}: CrudSheetFormContext & { snapshot: StoreSettings }) {
  const { memberships } = snapshot
  const [scheduled, setScheduled] = useState(Boolean(memberships.quarterly.scheduledSwitch))
  return (
    <OfferForm
      {...context}
      revision={snapshot.revision}
      requiresConfirmation={memberships.quarterly.listed || memberships.yearly.listed}
    >
      {(['quarterly', 'yearly'] as const).map((kind) => (
        <fieldset className="space-y-4" key={kind}>
          <legend className="mb-3 font-medium">
            {kind === 'quarterly' ? '季度会员 · 当前道具' : '年度会员 · 当前道具'}
          </legend>
          <input type="hidden" name={`${kind}Listed`} value={String(memberships[kind].listed)} />
          <input
            type="hidden"
            name={`${kind}OpenedProductId`}
            value={memberships[kind].currentItem.productId}
          />
          <ItemFields prefix={kind} item={memberships[kind].currentItem} />
        </fieldset>
      ))}
      <Field orientation="horizontal">
        <FieldLabel htmlFor="membership-schedule">设置首发价</FieldLabel>
        <Switch id="membership-schedule" checked={scheduled} onCheckedChange={setScheduled} />
      </Field>
      <input type="hidden" name="scheduleEnabled" value={String(scheduled)} />
      {scheduled ? (
        <div className="space-y-5 border-t pt-5">
          <SwitchTime label="首发价截止" value={memberships.quarterly.scheduledSwitch?.switchAt} />
          {(['quarterly', 'yearly'] as const).map((kind) => (
            <fieldset className="space-y-4" key={kind}>
              <legend className="mb-3 font-medium">
                {kind === 'quarterly'
                  ? '季度会员 · 截止后自动切换为'
                  : '年度会员 · 截止后自动切换为'}
              </legend>
              <ItemFields
                prefix={`${kind}Next`}
                item={
                  memberships[kind].scheduledSwitch?.item ?? {
                    productId: memberships[kind].suggestedNextProductId,
                    name: memberships[kind].currentItem.name,
                    priceFen: kind === 'quarterly' ? 9900 : 29900,
                  }
                }
              />
            </fieldset>
          ))}
        </div>
      ) : null}
    </OfferForm>
  )
}

type StoreOperation = {
  label: string
  title: string
  description: string
  action: CrudSheetAction
  destructive?: boolean
  details?: ReactNode
}

/** Capture the entire operation on open, including presentation and its bound action. */
function StoreConfirmation({
  store,
  operation,
  disabled = false,
}: {
  store: StoreSettings
  operation: (snapshot: StoreSettings) => StoreOperation
  disabled?: boolean
}) {
  const [snapshot, setSnapshot] = useState<StoreOperation | null>(null)
  const [open, setOpen] = useState(false)
  const current = open && snapshot ? snapshot : operation(store)
  const [state, formAction, pending] = useActionState(current.action, {})
  const router = useRouter()
  useEffect(() => {
    if (state.success) {
      toast.success(state.success)
      setOpen(false)
      router.refresh()
    }
  }, [state, router])
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return
        if (next) setSnapshot(operation(store))
        setOpen(next)
      }}
    >
      <AlertDialogTrigger
        render={
          <Button variant="outline" size="sm" disabled={disabled}>
            {current.label}
          </Button>
        }
      />
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{current.title}</AlertDialogTitle>
          <AlertDialogDescription>{current.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <form action={formAction} className="space-y-4">
          {current.details}
          {state.error ? (
            <p role="alert" className="text-sm text-destructive">
              {state.error}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel render={<Button variant="outline" disabled={pending} />}>
              取消
            </AlertDialogCancel>
            <LoadingButton
              type="submit"
              variant={current.destructive ? 'destructive' : 'default'}
              loading={pending}
              loadingLabel="正在保存…"
            >
              {current.label}
            </LoadingButton>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function ListingAction({ store, target }: { store: StoreSettings; target: string }) {
  return (
    <StoreConfirmation
      store={store}
      operation={(snapshot) => {
        const frozen =
          target === 'quarterly' || target === 'yearly'
            ? snapshot.memberships[target]
            : snapshot.tiers.find((tier) => tier.id === target)
        const listed = frozen?.listed ?? false
        const label = listed ? '下架' : '上架'
        return {
          label,
          title: `${label}${frozen?.currentItem.name ?? '商品'}？`,
          description: listed
            ? '下架后停止接受新购买，已购权益不受影响。'
            : '请先在微信后台登记当前及到点自动切换的道具，确认 ID、名称和价格一致。',
          destructive: listed,
          action: setStoreOfferListedAction.bind(null, target, !listed, snapshot.revision),
          details: frozen ? (
            <div className="space-y-4">
              <ItemSummary item={frozen.currentItem} />
              {frozen.scheduledSwitch ? <ScheduledSummary offer={frozen} /> : null}
            </div>
          ) : null,
        }
      }}
    />
  )
}

export function StoreMembershipSettings({ store }: { store: StoreSettings }) {
  const [snapshot, setSnapshot] = useState({ store, session: 0 })
  return (
    <section aria-labelledby="store-membership-heading" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 id="store-membership-heading" className="font-medium">
          会员
        </h3>
        <CrudSheet
          action={saveMembershipSettingsAction}
          title="编辑会员商品"
          description="道具名称与价格须与微信后台一致。"
          trigger={
            <Button variant="outline">
              <Pencil aria-hidden="true" data-icon="inline-start" />
              编辑会员
            </Button>
          }
          onOpenChange={(open) => {
            if (open) setSnapshot((previous) => ({ store, session: previous.session + 1 }))
          }}
        >
          {(context) => (
            <MembershipForm key={snapshot.session} {...context} snapshot={snapshot.store} />
          )}
        </CrudSheet>
      </div>
      <div className="overflow-hidden rounded-lg border">
        <Table aria-labelledby="store-membership-heading">
          <TableHeader>
            <TableRow>
              <TableHead>会员</TableHead>
              <TableHead>当前道具</TableHead>
              <TableHead>首发价截止后</TableHead>
              <TableHead>状态</TableHead>
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(['quarterly', 'yearly'] as const).map((kind) => (
              <TableRow key={kind}>
                <TableCell>{kind === 'quarterly' ? '季度会员' : '年度会员'}</TableCell>
                <TableCell>
                  <ItemSummary item={store.memberships[kind].currentItem} />
                </TableCell>
                <TableCell>
                  <ScheduledSummary offer={store.memberships[kind]} />
                </TableCell>
                <TableCell>
                  <Status
                    label={store.memberships[kind].listed ? '已上架' : '未上架'}
                    positive={store.memberships[kind].listed}
                  />
                </TableCell>
                <TableCell className="text-right">
                  <ListingAction store={store} target={kind} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}

function TierForm({
  tier,
  revision,
  suggestedProductId,
  ...context
}: CrudSheetFormContext & { tier?: Tier; revision: number | null; suggestedProductId: string }) {
  const [scheduled, setScheduled] = useState(Boolean(tier?.scheduledSwitch))
  return (
    <OfferForm {...context} revision={revision} requiresConfirmation={Boolean(tier?.listed)}>
      <input type="hidden" name="id" value={tier?.id ?? ''} />
      <input type="hidden" name="currentProductId" value={tier?.currentItem.productId ?? ''} />
      <ProductIdField
        id="store-tier-id"
        name="productId"
        defaultValue={tier?.currentItem.productId ?? suggestedProductId}
      />
      <Field>
        <FieldLabel htmlFor="store-tier-name">道具名称</FieldLabel>
        <Input
          id="store-tier-name"
          name="name"
          defaultValue={tier?.currentItem.name ?? '单本词本永久解锁'}
          maxLength={20}
          required
        />
      </Field>
      <PriceField name="price" defaultFen={tier?.currentItem.priceFen ?? 2990} />
      {tier ? (
        <>
          <Field orientation="horizontal">
            <FieldLabel htmlFor="tier-schedule">定时调价</FieldLabel>
            <Switch id="tier-schedule" checked={scheduled} onCheckedChange={setScheduled} />
          </Field>
          <input type="hidden" name="scheduleEnabled" value={String(scheduled)} />
          {scheduled ? (
            <fieldset className="space-y-4 border-t pt-5">
              <legend className="font-medium">到点自动切换为</legend>
              <ItemFields
                prefix="next"
                item={
                  tier.scheduledSwitch?.item ?? {
                    productId: tier.suggestedNextProductId,
                    name: tier.currentItem.name,
                    priceFen: tier.currentItem.priceFen,
                  }
                }
              />
              <SwitchTime label="调价时间" value={tier.scheduledSwitch?.switchAt} />
            </fieldset>
          ) : null}
        </>
      ) : (
        <input type="hidden" name="scheduleEnabled" value="false" />
      )}
    </OfferForm>
  )
}

function TierEditor({ store, tier }: { store: StoreSettings; tier?: Tier }) {
  const [snapshot, setSnapshot] = useState({
    revision: store.revision,
    tier,
    suggestedProductId: store.suggestedNewTierProductId,
    session: 0,
  })
  return (
    <CrudSheet
      action={savePriceTierAction}
      title={tier ? '编辑价位' : '新增价位'}
      description={
        tier ? '道具 ID、名称与价格须与微信后台一致。' : '道具 ID 须与微信后台登记的道具一致。'
      }
      trigger={
        tier ? (
          <Button variant="outline" size="sm">
            编辑
          </Button>
        ) : (
          <Button>
            <Plus aria-hidden="true" data-icon="inline-start" />
            新增价位
          </Button>
        )
      }
      onOpenChange={(open) => {
        if (open)
          setSnapshot((previous) => ({
            revision: store.revision,
            tier,
            suggestedProductId: store.suggestedNewTierProductId,
            session: previous.session + 1,
          }))
      }}
    >
      {(context) => (
        <TierForm
          key={snapshot.session}
          {...context}
          tier={snapshot.tier}
          revision={snapshot.revision}
          suggestedProductId={snapshot.suggestedProductId}
        />
      )}
    </CrudSheet>
  )
}

export function StoreTierSettings({ store }: { store: StoreSettings }) {
  return (
    <section aria-labelledby="store-tiers-heading" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 id="store-tiers-heading" className="font-medium">
          价位
        </h3>
        <TierEditor store={store} />
      </div>
      <div className="overflow-hidden rounded-lg border">
        <Table aria-labelledby="store-tiers-heading">
          <TableHeader>
            <TableRow>
              <TableHead>当前道具</TableHead>
              <TableHead>定时调价</TableHead>
              <TableHead>使用词本</TableHead>
              <TableHead>状态</TableHead>
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {store.tiers.length ? (
              store.tiers.map((tier) => {
                const books = store.wordbooks.filter(
                  (book) => book.tierId === tier.id && book.availability === 'paid',
                )
                const assigned = books.length
                return (
                  <TableRow key={tier.id}>
                    <TableCell>
                      <ItemSummary item={tier.currentItem} />
                    </TableCell>
                    <TableCell>
                      <ScheduledSummary offer={tier} />
                    </TableCell>
                    <TableCell>
                      <div className="grid gap-1">
                        <span className="tabular-nums">{assigned} 本</span>
                        {books.map((book) => (
                          <Link
                            key={book.wordbookId}
                            className="text-accent underline-offset-4 hover:underline"
                            href={`/dashboard/wordbooks/${book.wordbookId}`}
                          >
                            {book.name}
                          </Link>
                        ))}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Status
                        label={!tier.active ? '已停用' : tier.listed ? '已上架' : '未上架'}
                        positive={tier.active && tier.listed}
                      />
                    </TableCell>
                    <TableCell className="text-right">
                      {tier.active ? (
                        <div className="flex flex-wrap items-center justify-end gap-6 md:gap-2 pointer-coarse:gap-6">
                          <TierEditor store={store} tier={tier} />
                          <ListingAction store={store} target={tier.id} />
                          <StoreConfirmation
                            store={store}
                            disabled={assigned > 0}
                            operation={(snapshot) => ({
                              label: '停用',
                              title: `停用${snapshot.tiers.find((entry) => entry.id === tier.id)?.currentItem.name ?? '价位'}？`,
                              description:
                                '停用后该价位不可再上架或分配给词本，已归档和免费词本的遗留指定会一并清除。',
                              destructive: true,
                              action: deactivatePriceTierAction.bind(
                                null,
                                tier.id,
                                snapshot.revision,
                              ),
                            })}
                          />
                        </div>
                      ) : null}
                    </TableCell>
                  </TableRow>
                )
              })
            ) : (
              <TableRow>
                <TableCell colSpan={5}>
                  <Empty>
                    <EmptyHeader>
                      <EmptyTitle>尚未设置价位</EmptyTitle>
                      <EmptyDescription>
                        新增价位并在微信后台登记道具后，即可为付费词本选择价位。
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}
