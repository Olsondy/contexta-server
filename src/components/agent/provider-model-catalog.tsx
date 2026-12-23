'use client'

import { MoreHorizontal, Pencil, RefreshCw, Settings2 } from 'lucide-react'
import { type ComponentProps, useEffect, useState } from 'react'
import {
  archiveProviderAction,
  checkProviderConnectionAction,
  type GovernanceActionState,
  removeProviderModelAction,
  updateProviderAvailabilityAction,
  updateProviderModelThinkingAction,
} from '@/app/dashboard/(protected)/settings/generation/actions'
import { ActionGroup } from '@/components/action-group'
import { protocolLabels } from '@/components/agent/model-service-sheet'
import { SubscriptionVendorLogo } from '@/components/agent/subscription-vendor-logo'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { LoadingButton } from '@/components/ui/loading-button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatExactDateTime } from '@/lib/format'
import type { ProviderGovernanceWorkbenchDto } from '@/modules/content/generation/governance-service'

import { subscriptionVendors } from '@/modules/content/generation/subscription-vendors'
import {
  selectableThinkingModes,
  thinkingModeLabels,
} from '@/modules/content/generation/thinking-modes'

type Provider = ProviderGovernanceWorkbenchDto['providers'][number]
type Model = ProviderGovernanceWorkbenchDto['models'][number]
type Price = ProviderGovernanceWorkbenchDto['prices'][number]
type RunAction = (action: () => Promise<GovernanceActionState>, onSuccess?: () => void) => void

export function effectiveModelPrice(prices: Price[], modelId: string, now = Date.now()) {
  return prices
    .filter(
      (price) =>
        price.modelVersionId === modelId &&
        price.status === 'active' &&
        new Date(price.effectiveAt).getTime() <= now,
    )
    .sort((a, b) => new Date(b.effectiveAt).getTime() - new Date(a.effectiveAt).getTime())[0]
}

export function modelPricePerMillion(value: number | null, unitTokens: number) {
  return value === null ? '' : String(value / unitTokens)
}

function PriceValue({ price, value }: { price: Price; value: number | null }) {
  if (value === null) return <>未知</>
  return (
    <>
      {new Intl.NumberFormat('zh-CN', {
        style: 'currency',
        currency: price.currency,
        maximumFractionDigits: 4,
      }).format(value / price.unitTokens)}
    </>
  )
}

function ConnectionBadge({
  label,
  tone = 'neutral',
  details = [],
}: {
  label: string
  tone?: ComponentProps<typeof BadgeDot>['tone']
  details?: string[]
}) {
  const [open, setOpen] = useState(false)
  const content = (
    <>
      <BadgeDot tone={tone} />
      <BadgeLabel>{label}</BadgeLabel>
    </>
  )
  if (!details.length) return <Badge variant="status">{content}</Badge>
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger
        render={<Badge variant="status" render={<button type="button" />} />}
        closeOnClick={false}
        onClick={() => setOpen(true)}
      >
        {content}
      </TooltipTrigger>
      <TooltipContent>
        <div className="grid gap-1">
          {details.map((detail) => (
            <span key={detail}>{detail}</span>
          ))}
        </div>
      </TooltipContent>
    </Tooltip>
  )
}

function ModelConnection({ model }: { model: Model }) {
  const availability = model.availability
  if (!availability) {
    return (
      <>
        <span aria-hidden="true" className="text-muted-foreground">
          —
        </span>
        <span className="sr-only">尚未检查</span>
      </>
    )
  }
  if (availability.status === 'unavailable') {
    return <ConnectionBadge label="不可用" tone="destructive" details={[availability.reason]} />
  }
  return availability.status === 'available' ? (
    <ConnectionBadge label="可用" tone="success" />
  ) : (
    <ConnectionBadge label="供应商未提供" tone="warning" />
  )
}

function ProviderConnection({ provider }: { provider: Provider }) {
  const connection = provider.latestConnection
  const details = [
    ...(connection ? [`检查于 ${formatExactDateTime(connection.checkedAt)}`] : []),
    ...(connection?.errorMessage ? [connection.errorMessage] : []),
    ...(provider.bridgeMetadata?.cliVersion ? [provider.bridgeMetadata.cliVersion] : []),
    ...(provider.bridgeMetadata?.upstreamIdentity
      ? [provider.bridgeMetadata.upstreamIdentity]
      : []),
  ]
  if (!connection) return <ConnectionBadge label="尚未检查连接" details={details} />
  if (connection.status === 'failed') {
    return <ConnectionBadge label="连接失败" tone="destructive" details={details} />
  }
  return connection.errorCode === 'KEY_UNVERIFIED' ? (
    <ConnectionBadge label="密钥未验证" tone="warning" details={details} />
  ) : (
    <ConnectionBadge label="连接正常" tone="success" details={details} />
  )
}

function ProviderActions({
  provider,
  pending,
  run,
}: {
  provider: Provider
  pending: boolean
  run: RunAction
}) {
  const [operation, setOperation] = useState<'availability' | 'archive' | null>(null)
  const enabled = provider.status === 'active'
  const archive = operation === 'archive'
  const label = archive ? '删除供应商' : enabled ? '停用供应商' : '启用供应商'
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              disabled={pending}
              aria-label={`${provider.displayName}的更多操作`}
            />
          }
        >
          <MoreHorizontal aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => setOperation('availability')}>
            {enabled ? '停用供应商' : '启用供应商'}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => setOperation('archive')}>
            删除供应商
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog
        open={operation !== null}
        onOpenChange={(open) => {
          if (!open && !pending) setOperation(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {label} · {provider.displayName}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {archive
                ? '将从管理列表和新任务选择中移除该供应商及其全部模型；已创建任务与历史调用保留。'
                : enabled
                  ? '停用后不再用于新对话和新任务；已创建任务不受影响。'
                  : '启用后，现有模型可在开放环境中选择；已删除模型不会恢复。'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel render={<Button variant="outline" disabled={pending} />}>
              取消
            </AlertDialogCancel>
            <LoadingButton
              variant={archive ? 'destructive' : 'default'}
              loading={pending}
              loadingLabel="正在提交…"
              onClick={() =>
                run(
                  () =>
                    archive
                      ? archiveProviderAction({ providerVersionId: provider.id })
                      : updateProviderAvailabilityAction({
                          providerVersionId: provider.id,
                          enabled: !enabled,
                        }),
                  () => setOperation(null),
                )
              }
            >
              {label}
            </LoadingButton>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

/** Changing the level affects batches created afterwards, never runs already frozen. */
function ModelThinking({
  provider,
  model,
  canWrite,
  pending,
  run,
}: {
  provider: Provider
  model: Model
  canWrite: boolean
  pending: boolean
  run: RunAction
}) {
  const label = thinkingModeLabels[model.thinkingMode]
  if (!canWrite) return <span>{label}</span>
  const modes = selectableThinkingModes(provider.protocol, provider.subscriptionVendor)
  return (
    <Select
      value={model.thinkingMode}
      disabled={pending}
      items={modes.map((mode) => ({ value: mode, label: thinkingModeLabels[mode] }))}
      onValueChange={(thinkingMode) => {
        if (!thinkingMode || thinkingMode === model.thinkingMode) return
        run(() =>
          updateProviderModelThinkingAction({
            providerVersionId: provider.id,
            modelVersionId: model.id,
            thinkingMode,
          }),
        )
      }}
    >
      <SelectTrigger size="sm" aria-label={`${model.supplierModelId} 思考等级`}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {modes.map((mode) => (
          <SelectItem key={mode} value={mode}>
            {thinkingModeLabels[mode]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function RemoveModelButton({
  provider,
  model,
  pending,
  run,
}: {
  provider: Provider
  model: Model
  pending: boolean
  run: RunAction
}) {
  const [open, setOpen] = useState(false)
  const label = `删除模型 ${model.supplierModelId}`
  return (
    <>
      <Button
        variant="destructive"
        size="sm"
        disabled={pending}
        aria-label={label}
        onClick={() => setOpen(true)}
      >
        删除
      </Button>
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (!next && !pending) setOpen(false)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{label}</AlertDialogTitle>
            <AlertDialogDescription>
              删除后不再供新对话和新任务选择；已创建任务和历史调用保留。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel render={<Button variant="outline" disabled={pending} />}>
              取消
            </AlertDialogCancel>
            <LoadingButton
              variant="destructive"
              loading={pending}
              loadingLabel="正在删除…"
              onClick={() =>
                run(
                  () =>
                    removeProviderModelAction({
                      providerVersionId: provider.id,
                      modelVersionId: model.id,
                    }),
                  () => setOpen(false),
                )
              }
            >
              删除模型
            </LoadingButton>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

const providerAccessTabs = [
  { value: 'api', label: 'API' },
  { value: 'subscription', label: '订阅' },
] as const
export type ProviderAccessType = (typeof providerAccessTabs)[number]['value']

export function providerAccessType(provider: Provider): ProviderAccessType {
  return provider.protocol === 'cli-bridge' ? 'subscription' : 'api'
}

export function defaultProviderAccessType(providers: readonly Provider[]): ProviderAccessType {
  return providers.some((provider) => providerAccessType(provider) === 'api')
    ? 'api'
    : 'subscription'
}

function compareProviderChecks(a: Provider, b: Provider): number {
  if (a.latestConnection && b.latestConnection) {
    const byCheck =
      Date.parse(b.latestConnection.checkedAt) - Date.parse(a.latestConnection.checkedAt)
    if (byCheck) return byCheck
  } else if (a.latestConnection || b.latestConnection) {
    return a.latestConnection ? -1 : 1
  }
  return Date.parse(b.createdAt) - Date.parse(a.createdAt)
}

type ProviderCatalogProps = {
  data: ProviderGovernanceWorkbenchDto
  pending: boolean
  run: RunAction
  onEdit: (providerId: string) => void
  onPrice: (modelId: string) => void
}

export function ProviderModelCatalog({
  accessType,
  onAccessTypeChange,
  ...props
}: ProviderCatalogProps & {
  accessType: ProviderAccessType
  onAccessTypeChange: (value: ProviderAccessType) => void
}) {
  return (
    <Tabs
      value={accessType}
      onValueChange={(value) => {
        if (value === 'subscription' || value === 'api') onAccessTypeChange(value)
      }}
    >
      <TabsList variant="line" motion="slide" aria-label="模型供应商接入方式">
        {providerAccessTabs.map(({ value, label }) => (
          <TabsTrigger key={value} value={value}>
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
      {providerAccessTabs.map(({ value }) => (
        <TabsContent key={value} value={value} motion="slide">
          <ProviderList
            {...props}
            providers={props.data.providers
              .filter((provider) => providerAccessType(provider) === value)
              .sort(compareProviderChecks)}
          />
        </TabsContent>
      ))}
    </Tabs>
  )
}

function ProviderList({
  data,
  providers,
  pending,
  run,
  onEdit,
  onPrice,
}: ProviderCatalogProps & { providers: Provider[] }) {
  const [checkingId, setCheckingId] = useState<string | null>(null)
  useEffect(() => {
    if (!pending) setCheckingId(null)
  }, [pending])
  if (!providers.length) {
    return (
      <div className="grid min-h-44 content-center gap-2 text-center">
        <p className="font-medium">还没有模型供应商</p>
        <p className="text-sm text-muted-foreground">接入供应商后，选择需要使用的模型。</p>
      </div>
    )
  }
  return (
    // One card per provider; the grid fits as many cards per row as the width allows.
    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,38rem),1fr))] items-start gap-4">
      {providers.map((provider) => {
        const models = data.models.filter((model) => model.providerVersionId === provider.id)
        const allowedHere = provider.allowedEnvironments.includes(data.environment)
        const thinkingColumn =
          selectableThinkingModes(provider.protocol, provider.subscriptionVendor).length > 0
        return (
          <Card
            key={provider.id}
            id={`provider-${provider.code}`}
            className="scroll-mt-4 gap-0 pb-0"
          >
            <div className="grid gap-1.5 px-4 pb-3">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  {provider.subscriptionVendor ? (
                    <SubscriptionVendorLogo vendor={provider.subscriptionVendor} />
                  ) : null}
                  <h3 className="font-semibold wrap-anywhere">{provider.displayName}</h3>
                  <ProviderConnection provider={provider} />
                  <span className="text-xs text-muted-foreground">{models.length} 个模型</span>
                  {provider.status !== 'active' ? (
                    <Badge variant="status">
                      <BadgeDot />
                      <BadgeLabel>已停用</BadgeLabel>
                    </Badge>
                  ) : null}
                </div>
                <ActionGroup
                  secondary={
                    data.canWrite ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={pending || !allowedHere}
                        title={!allowedHere ? '供应商未开放当前环境，请在编辑中调整。' : undefined}
                        onClick={() => {
                          setCheckingId(provider.id)
                          run(() =>
                            checkProviderConnectionAction({
                              providerVersionId: provider.id,
                              environment: data.environment,
                            }),
                          )
                        }}
                      >
                        <RefreshCw
                          aria-hidden="true"
                          data-icon="inline-start"
                          className={
                            checkingId === provider.id
                              ? 'animate-spin motion-reduce:animate-none'
                              : undefined
                          }
                        />
                        {checkingId === provider.id
                          ? '检查中…'
                          : provider.latestConnection
                            ? '重新检查'
                            : '检查连接'}
                      </Button>
                    ) : (
                      <Button
                        variant="outline"
                        disabled={pending}
                        onClick={() => onEdit(provider.id)}
                      >
                        <Settings2 aria-hidden="true" data-icon="inline-start" />
                        查看
                      </Button>
                    )
                  }
                  primary={
                    data.canWrite ? (
                      <Button
                        variant="outline"
                        disabled={pending}
                        onClick={() => onEdit(provider.id)}
                      >
                        <Pencil aria-hidden="true" data-icon="inline-start" />
                        编辑
                      </Button>
                    ) : null
                  }
                  menu={
                    data.canWrite ? (
                      <ProviderActions provider={provider} pending={pending} run={run} />
                    ) : null
                  }
                />
              </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
                {/* Name the protocol as a protocol, so "Anthropic" is not read as the supplier. */}
                <span>
                  {provider.protocol === 'cli-bridge'
                    ? provider.subscriptionVendor
                      ? `${subscriptionVendors[provider.subscriptionVendor].name} 订阅`
                      : '订阅'
                    : provider.protocol === 'mock'
                      ? 'Mock'
                      : `${protocolLabels[provider.protocol]}${/[a-z]$/iu.test(protocolLabels[provider.protocol]) ? ' ' : ''}协议`}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {provider.allowedEnvironments
                    .map(
                      (environment) =>
                        ({ local: '本地', test: '测试', staging: '预发布', production: '生产' })[
                          environment
                        ] ?? environment,
                    )
                    .join('、')}
                </span>
                <span aria-hidden="true">·</span>
                <span className="max-w-80 truncate" title={provider.baseUrl}>
                  {provider.baseUrl}
                </span>
              </div>
            </div>
            {/* Part of the card, not a card of its own; fixed widths align every card's columns. */}
            <div className="border-t">
              <Table className="min-w-120 table-fixed [&_td:first-child]:pl-4 [&_td:last-child]:pr-4 [&_th:first-child]:pl-4 [&_th:last-child]:pr-4">
                <TableHeader>
                  <TableRow>
                    <TableHead>模型 ID</TableHead>
                    <TableHead className="w-24">状态</TableHead>
                    {thinkingColumn ? <TableHead className="w-24">思考等级</TableHead> : null}
                    <TableHead className="w-44">预估输入 / 输出单价</TableHead>
                    {data.canWrite ? <TableHead className="w-20 text-right">操作</TableHead> : null}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {models.length ? (
                    models.map((model) => {
                      const price = effectiveModelPrice(data.prices, model.id)
                      return (
                        <TableRow key={model.id} className="group/model-row">
                          <TableCell className="whitespace-normal">
                            <span className="font-mono wrap-anywhere">{model.supplierModelId}</span>
                            {provider.status !== 'active' ? (
                              <p className="mt-1 text-xs text-muted-foreground">供应商已停用</p>
                            ) : null}
                          </TableCell>
                          <TableCell>
                            <ModelConnection model={model} />
                          </TableCell>
                          {thinkingColumn ? (
                            <TableCell>
                              <ModelThinking
                                provider={provider}
                                model={model}
                                canWrite={data.canWrite}
                                pending={pending}
                                run={run}
                              />
                            </TableCell>
                          ) : null}
                          <TableCell className="tabular-nums">
                            <button
                              type="button"
                              disabled={pending}
                              aria-label={`${data.canWrite ? '设置' : '查看'} ${model.supplierModelId} 的单价`}
                              className="-mx-2 inline-flex min-h-8 items-center gap-2 rounded-md px-2 py-1 text-left outline-none transition-colors hover:bg-accent-muted-foreground/10 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
                              onClick={() => onPrice(model.id)}
                            >
                              <span>
                                {price ? (
                                  <>
                                    <span className="whitespace-nowrap">
                                      <PriceValue price={price} value={price.inputCostMicros} /> /{' '}
                                      <PriceValue price={price} value={price.outputCostMicros} />
                                    </span>
                                    <span className="mt-1 block text-xs text-muted-foreground">
                                      每百万 Token · v{price.version}
                                    </span>
                                  </>
                                ) : (
                                  <span className="text-muted-foreground">未设置</span>
                                )}
                              </span>
                              {data.canWrite ? (
                                <Pencil
                                  aria-hidden="true"
                                  className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover/model-row:opacity-100 group-focus-within/model-row:opacity-100 motion-reduce:transition-none"
                                />
                              ) : null}
                            </button>
                          </TableCell>
                          {data.canWrite ? (
                            <TableCell className="text-right">
                              <RemoveModelButton
                                provider={provider}
                                model={model}
                                pending={pending}
                                run={run}
                              />
                            </TableCell>
                          ) : null}
                        </TableRow>
                      )
                    })
                  ) : (
                    <TableRow>
                      <TableCell colSpan={3 + (thinkingColumn ? 1 : 0) + (data.canWrite ? 1 : 0)}>
                        <div className="grid min-h-36 content-center gap-2 text-center">
                          <p className="font-medium">还没有模型</p>
                          <p className="text-sm text-muted-foreground">
                            供应商连接已保留，可选择需要使用的模型。
                          </p>
                        </div>
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          </Card>
        )
      })}
    </div>
  )
}
