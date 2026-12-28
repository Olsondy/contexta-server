'use client'

import {
  Activity,
  AudioLines,
  Boxes,
  ChartNoAxesCombined,
  ChevronDown,
  CircleAlert,
  FileClock,
  Link2,
  Loader2,
  type LucideIcon,
  Plus,
  ScrollText,
} from 'lucide-react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { type FormEvent, type ReactNode, useMemo, useRef, useState, useTransition } from 'react'
import { toast } from 'sonner'
import {
  activateGovernanceVersionAction,
  createPriceCatalogVersionAction,
  evaluateGovernanceVersionAction,
  type GovernanceActionState,
  validateGovernanceVersionAction,
} from '@/app/dashboard/(protected)/settings/generation/actions'
import { AlertConfirmButton } from '@/components/action-buttons'
import { ModelServiceSheet } from '@/components/agent/model-service-sheet'
import {
  defaultProviderAccessType,
  effectiveModelPrice,
  modelPricePerMillion,
  type ProviderAccessType,
  ProviderModelCatalog,
  providerAccessType,
} from '@/components/agent/provider-model-catalog'
import { FilterChips, FilterForm, useFilterNavigation } from '@/components/filter-form'
import { RefreshOverview } from '@/components/overview/controls'
import { PendingPanelSkeleton, usePendingTabs } from '@/components/pending-navigation'
import { SheetActions, SheetForm } from '@/components/sheet-layout'
import {
  type TtsGovernanceWorkbenchDto,
  TtsProviderCreateSheet,
  TtsProviderGovernancePanel,
} from '@/components/tts-provider-governance-panel'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { SlidingHighlight } from '@/components/ui/sliding-highlight'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { formatExactDateTime } from '@/lib/format'
import { cn } from '@/lib/utils'
import { auditActionLabel } from '@/modules/audit/labels'
import type {
  ProviderCallDiagnosticsDto,
  ProviderGovernanceWorkbenchDto,
} from '@/modules/content/generation/governance-service'
import { providerCallDateTimeInput } from '@/modules/content/generation/provider-call-filters'
import { thinkingModeLabels } from '@/modules/content/generation/thinking-modes'

type GovernanceKind = 'provider' | 'model' | 'prompt' | 'routing' | 'price'

const sections = [
  { id: 'overview', label: '概览', icon: ChartNoAxesCombined },
  { id: 'catalog', label: '文生模型', icon: Boxes },
  { id: 'tts', label: '语音模型', icon: AudioLines },
  { id: 'calls', label: '调用记录', icon: Activity },
  { id: 'changes', label: '配置记录', icon: FileClock },
] as const satisfies ReadonlyArray<{ id: string; label: string; icon: LucideIcon }>

type Section = (typeof sections)[number]['id']

const sectionIds = new Set<Section>(sections.map((section) => section.id))
const EMPTY_SELECT_VALUE = '__none__'
const _environmentOptions = [
  { value: 'local', label: '本地环境' },
  { value: 'test', label: '测试环境' },
  { value: 'staging', label: '预发布环境' },
  { value: 'production', label: '生产环境' },
] as const

function formatMicros(value: number | null, currency = 'CNY') {
  if (value === null) return '未知'
  return new Intl.NumberFormat('zh-CN', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(value / 1_000_000)
}

function totalTokens(
  call: ProviderGovernanceWorkbenchDto['calls']['items'][number],
): number | null {
  if (call.inputTokens === null || call.outputTokens === null) return null
  return call.inputTokens + call.outputTokens
}

function costSourceLabel(value: string) {
  if (value === 'estimated') return '按配置单价预估'
  if (value === 'provider_reported') return '供应商返回'
  return '未估算'
}

function statusLabel(status: string) {
  const labels: Record<string, string> = {
    draft: '待激活',
    active: '已激活',
    inactive: '已停用',
    pending: '待校验',
    passed: '通过',
    failed: '未通过',
    stale: '已过期',
    scheduled: '待生效',
    revoked: '已撤销',
    expired: '已到期',
    running: '进行中',
    succeeded: '成功',
    unknown: '结果未知',
    cancelled: '已取消',
    settled: '已结算',
    reserved: '已预留',
    recorded: '已记录',
    enabled: '已启用',
    disabled: '已停用',
  }
  return labels[status] ?? status
}

function auditVersion(
  metadata: Record<string, unknown>,
  targetId: string | null,
  data: ProviderGovernanceWorkbenchDto,
) {
  if (typeof metadata.version === 'number' || typeof metadata.version === 'string')
    return `v${metadata.version}`
  if (typeof metadata.suiteVersion === 'string') return metadata.suiteVersion
  const versioned = [...data.providers, ...data.models, ...data.routes, ...data.prices].find(
    (item) => item.id === targetId,
  )
  if (versioned && 'version' in versioned) return `v${versioned.version}`
  if (typeof metadata.previousStatus === 'string')
    return `原状态：${statusLabel(metadata.previousStatus)}`
  return '—'
}

function auditReason(metadata: Record<string, unknown>) {
  if (typeof metadata.reason === 'string') return metadata.reason
  const candidates = [metadata.issues, metadata.failures]
  for (const candidate of candidates) {
    if (!Array.isArray(candidate)) continue
    const messages = candidate
      .slice(0, 3)
      .map((item) =>
        item && typeof item === 'object' && 'message' in item
          ? String((item as { message?: unknown }).message ?? '')
          : '',
      )
      .filter(Boolean)
    if (messages.length) return messages.join('；')
  }
  return statusLabel(String(metadata.result ?? 'recorded'))
}

function auditTarget(
  change: ProviderGovernanceWorkbenchDto['changes'][number],
  data: ProviderGovernanceWorkbenchDto,
) {
  if (
    change.action === 'generation.model.removed' &&
    typeof change.metadata.supplierModelId === 'string'
  ) {
    return change.metadata.supplierModelId
  }
  return (
    data.providers.find((item) => item.id === change.targetId)?.displayName ??
    data.models.find((item) => item.id === change.targetId)?.displayName ??
    data.prices.find((item) => item.id === change.targetId)?.code ??
    (
      {
        generation_provider_version: '供应商版本',
        generation_model_version: '模型版本',
        generation_price_version: '预估单价',
        generation_price_catalog_version: '预估单价',
        generation_prompt_version: '提示词版本',
        generation_prompt_bundle_version: '提示词版本',
        generation_routing_version: '路由版本',
        generation_routing_policy_version: '路由版本',
      } as Record<string, string>
    )[change.targetType ?? ''] ??
    change.targetType ??
    '—'
  )
}

function StatusBadge({ status }: { status: string }) {
  const isSuccess = ['active', 'passed', 'succeeded'].includes(status)
  const isRunning = ['running', 'validating'].includes(status)
  const isPending = ['pending', 'scheduled'].includes(status)
  const isDanger = ['failed', 'revoked'].includes(status)

  const tone = isSuccess
    ? 'success'
    : isRunning
      ? 'accent'
      : isDanger
        ? 'destructive'
        : status === 'unknown'
          ? 'warning'
          : 'neutral'

  return (
    <Badge variant="status">
      <BadgeDot tone={tone} active={isRunning || isPending} />
      <BadgeLabel>{statusLabel(status)}</BadgeLabel>
    </Badge>
  )
}

function EmptyState({ title, description }: { title: string; description: string }) {
  return (
    <div className="flex min-h-44 flex-col items-center justify-center gap-2 border-y px-6 text-center">
      <CircleAlert className="size-6 text-muted-foreground" />
      <p className="font-semibold">{title}</p>
      <p className="max-w-lg text-sm leading-5 text-muted-foreground">{description}</p>
    </div>
  )
}

function VersionActions({
  kind,
  id,
  status,
  canWrite,
  canEvaluate = false,
  pending,
  run,
}: {
  kind: GovernanceKind
  id: string
  status: string
  canWrite: boolean
  canEvaluate?: boolean
  pending: boolean
  run: (action: () => Promise<GovernanceActionState>) => void
}) {
  if (!canWrite) return null
  const catalogVersion = kind === 'provider' || kind === 'model'
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <Button
        variant="outline"
        size="sm"
        disabled={pending}
        onClick={() => run(() => validateGovernanceVersionAction({ kind, id }))}
      >
        校验
      </Button>
      {canEvaluate ? (
        <Button
          variant="outline"
          size="sm"
          disabled={pending}
          onClick={() => run(() => evaluateGovernanceVersionAction({ kind, id }))}
        >
          固定评测
        </Button>
      ) : null}
      {status !== 'active' ? (
        <AlertConfirmButton
          action={async () => activateGovernanceVersionAction({ kind, id })}
          triggerLabel={status === 'inactive' ? '重新激活' : '激活'}
          title={status === 'inactive' ? '重新激活此版本' : '激活此版本'}
          description={
            status === 'inactive'
              ? catalogVersion
                ? '当前版本将停止用于新选择，已创建任务不受影响。'
                : '当前激活版本将变为历史版本。'
              : '激活前会重新检查配置。'
          }
          confirmLabel="激活"
          confirmVariant="default"
        />
      ) : null}
    </div>
  )
}

function ModelPriceSheet({
  modelId,
  data,
  pending,
  run,
  onClose,
}: {
  modelId?: string
  data: ProviderGovernanceWorkbenchDto
  pending: boolean
  run: (action: () => Promise<GovernanceActionState>, onSuccess?: () => void) => void
  onClose: () => void
}) {
  const [tab, setTab] = useState('edit')
  const model = data.models.find((item) => item.id === modelId)
  const provider = data.providers.find((item) => item.id === model?.providerVersionId)
  if (!model || !provider) return null
  const prices = data.prices
    .filter((item) => item.currentModelVersionId === model.id)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
  const currentPrice = effectiveModelPrice(data.prices, model.id)
  const latestPrice = prices.find((item) => item.modelVersionId === model.id)
  const defaults = currentPrice ?? latestPrice
  const priceDefault = (value: number | null | undefined) =>
    modelPricePerMillion(value ?? null, defaults?.unitTokens ?? 1_000_000)
  const now = new Date()
  const localTime = new Date(now.getTime() - now.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16)

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!data.canWrite || !model || !provider) return
    const form = new FormData(event.currentTarget)
    const micros = (name: string) => {
      const value = String(form.get(name) ?? '').trim()
      return value ? Math.round(Number(value) * 1_000_000) : null
    }
    run(
      async () => {
        const result = await createPriceCatalogVersionAction({
          code: latestPrice?.code ?? `model-price-${model.id}`,
          providerVersionId: provider.id,
          modelVersionId: model.id,
          currency: String(form.get('currency')),
          unitTokens: 1_000_000,
          inputCostMicros: micros('inputCost'),
          outputCostMicros: micros('outputCost'),
          cacheReadCostMicros: micros('cacheReadCost'),
          cacheWriteCostMicros: micros('cacheWriteCost'),
          effectiveAt: String(form.get('effectiveAt')),
          source: String(form.get('source')),
        })
        if (result.error || !result.id) return result
        const validation = await validateGovernanceVersionAction({ kind: 'price', id: result.id })
        return {
          ...validation,
          id: result.id,
          success: validation.error ? undefined : '单价草稿已保存',
        }
      },
      () => setTab('history'),
    )
  }

  return (
    <Sheet
      open={Boolean(modelId)}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <SheetContent className="min-h-0 overflow-hidden data-[side=right]:w-full sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>模型预估单价</SheetTitle>
          <SheetDescription>
            {provider.displayName} / {model.supplierModelId}
          </SheetDescription>
        </SheetHeader>
        <Tabs value={tab} onValueChange={setTab} className="min-h-0 flex-1 gap-4 overflow-hidden">
          <TabsList variant="line" motion="slide" className="mx-4 shrink-0 gap-4 px-0">
            <TabsTrigger value="edit">{data.canWrite ? '设置单价' : '当前单价'}</TabsTrigger>
            <TabsTrigger value="history">版本历史</TabsTrigger>
          </TabsList>
          <TabsContent
            value="edit"
            motion="slide"
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <SheetForm
              onSubmit={submit}
              actions={
                data.canWrite ? (
                  <Button type="submit" disabled={pending}>
                    {pending ? <Loader2 className="animate-spin" /> : null}保存为草稿
                  </Button>
                ) : null
              }
            >
              <fieldset disabled={pending || !data.canWrite} className="grid gap-4">
                <SelectField
                  name="currency"
                  label="币种"
                  options={[...new Set(['CNY', 'USD', defaults?.currency ?? 'CNY'])]}
                  defaultValue={defaults?.currency ?? 'CNY'}
                />
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field
                    name="inputCost"
                    label="输入 / 百万 Token"
                    type="number"
                    step="0.000001"
                    min={0}
                    required={false}
                    defaultValue={priceDefault(defaults?.inputCostMicros)}
                    placeholder="未设置"
                  />
                  <Field
                    name="outputCost"
                    label="输出 / 百万 Token"
                    type="number"
                    step="0.000001"
                    min={0}
                    required={false}
                    defaultValue={priceDefault(defaults?.outputCostMicros)}
                    placeholder="未设置"
                  />
                </div>
                <Field
                  name="effectiveAt"
                  label="生效时间"
                  type="text"
                  placeholder="YYYY-MM-DDTHH:mm，可附时区偏移"
                  defaultValue={localTime}
                />
                <TextAreaField
                  name="source"
                  label="价格来源"
                  defaultValue={defaults?.source ?? ''}
                  placeholder="填写价格来源或说明"
                />
                <Collapsible>
                  <CollapsibleTrigger render={<Button type="button" variant="outline" />}>
                    缓存单价
                  </CollapsibleTrigger>
                  <CollapsibleContent keepMounted>
                    <div className="mt-4 grid gap-4 sm:grid-cols-2">
                      <Field
                        name="cacheReadCost"
                        label="缓存读取 / 百万 Token"
                        type="number"
                        step="0.000001"
                        min={0}
                        required={false}
                        defaultValue={priceDefault(defaults?.cacheReadCostMicros)}
                        placeholder="未设置"
                      />
                      <Field
                        name="cacheWriteCost"
                        label="缓存写入 / 百万 Token"
                        type="number"
                        step="0.000001"
                        min={0}
                        required={false}
                        defaultValue={priceDefault(defaults?.cacheWriteCostMicros)}
                        placeholder="未设置"
                      />
                    </div>
                  </CollapsibleContent>
                </Collapsible>
              </fieldset>
              <p className="text-sm text-muted-foreground">仅用于预估费用，不代表供应商账单。</p>
            </SheetForm>
          </TabsContent>
          <TabsContent
            value="history"
            motion="slide"
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4"
          >
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>版本 / 单价</TableHead>
                    <TableHead>状态</TableHead>
                    {data.canWrite ? <TableHead className="text-right">操作</TableHead> : null}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {prices.length ? (
                    prices.map((price) => (
                      <TableRow key={price.id}>
                        <TableCell className="max-w-72 whitespace-normal wrap-anywhere tabular-nums">
                          <p>
                            v{price.version} · {formatMicros(price.inputCostMicros, price.currency)}{' '}
                            / {formatMicros(price.outputCostMicros, price.currency)}
                          </p>
                          <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                            每 {price.unitTokens.toLocaleString()} Token ·{' '}
                            {formatExactDateTime(price.effectiveAt)}
                          </p>
                          <p className="mt-1 text-sm text-muted-foreground">{price.source}</p>
                        </TableCell>
                        <TableCell>
                          <StatusBadge status={price.status} />
                        </TableCell>
                        {data.canWrite ? (
                          <TableCell className="text-right">
                            {price.modelVersionId === model.id && price.status !== 'active' ? (
                              <VersionActions
                                kind="price"
                                id={price.id}
                                status={price.status}
                                canWrite
                                pending={pending}
                                run={run}
                              />
                            ) : null}
                          </TableCell>
                        ) : null}
                      </TableRow>
                    ))
                  ) : (
                    <TableRow>
                      <TableCell colSpan={data.canWrite ? 3 : 2}>
                        <EmptyState
                          title="还没有单价版本"
                          description="保存单价后，可在这里查看并激活版本。"
                        />
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          </TabsContent>
        </Tabs>
      </SheetContent>
    </Sheet>
  )
}

function Field({
  name,
  label,
  defaultValue,
  type = 'text',
  description,
  placeholder,
  autoComplete,
  required = true,
  step,
  min,
}: {
  name: string
  label: string
  defaultValue?: string
  type?: string
  description?: string
  placeholder?: string
  autoComplete?: string
  required?: boolean
  step?: string
  min?: number
}) {
  const inputId = `governance-${name}`
  return (
    <label className="grid gap-1.5 text-sm font-medium" htmlFor={inputId}>
      {label}
      <Input
        id={inputId}
        name={name}
        defaultValue={defaultValue}
        type={type}
        placeholder={placeholder}
        autoComplete={autoComplete}
        required={required}
        step={step}
        min={min}
      />
      {description ? (
        <span className="font-normal text-muted-foreground">{description}</span>
      ) : null}
    </label>
  )
}

function TextAreaField({
  name,
  label,
  defaultValue,
  description,
  placeholder,
  required = true,
}: {
  name: string
  label: string
  defaultValue: string
  description?: string
  placeholder?: string
  required?: boolean
}) {
  const inputId = `governance-${name}`
  return (
    <label className="grid gap-1.5 text-sm font-medium" htmlFor={inputId}>
      {label}
      <Textarea
        id={inputId}
        name={name}
        defaultValue={defaultValue}
        placeholder={placeholder}
        required={required}
        className="min-h-28"
      />
      {description ? (
        <span className="font-normal text-muted-foreground">{description}</span>
      ) : null}
    </label>
  )
}

function SelectField({
  name,
  label,
  options,
  optionLabels,
  required = true,
  placeholder,
  defaultValue,
  error,
  filter = false,
  onChange,
}: {
  name: string
  label: string
  options: string[]
  optionLabels?: Record<string, string>
  required?: boolean
  placeholder?: string
  defaultValue?: string
  error?: string
  filter?: boolean
  onChange?: (value: string) => void
}) {
  const applyFilter = useFilterNavigation()
  const inputId = `governance-${name}`
  const items = [
    ...(!required ? [{ value: EMPTY_SELECT_VALUE, label: placeholder ?? '不选择' }] : []),
    ...options.map((option) => ({ value: option, label: optionLabels?.[option] ?? option })),
  ]
  if (error && defaultValue && !options.includes(defaultValue)) {
    items.push({ value: defaultValue, label: `未识别的${label}` })
  }
  const initialValue =
    defaultValue && (options.includes(defaultValue) || error)
      ? defaultValue
      : required
        ? options[0]
        : EMPTY_SELECT_VALUE

  return (
    <label className="grid gap-1.5 text-sm font-medium" htmlFor={inputId}>
      {label}
      <Select
        name={name}
        items={items}
        defaultValue={initialValue}
        required={required}
        disabled={items.length === 0}
        onValueChange={
          filter
            ? (value) => applyFilter?.({ [name]: value === EMPTY_SELECT_VALUE ? null : value })
            : (value) => {
                if (value !== null) onChange?.(value)
              }
        }
      >
        <SelectTrigger
          id={inputId}
          className="w-full"
          aria-invalid={Boolean(error) || undefined}
          aria-describedby={error ? `${inputId}-error` : undefined}
        >
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      {error ? (
        <span id={`${inputId}-error`} className="text-sm font-normal text-destructive">
          {error}
        </span>
      ) : null}
    </label>
  )
}

function formatMilliseconds(value: number | null) {
  return value === null ? '—' : `${value.toLocaleString()} ms`
}

/** The earliest response signal a call reached, so hung and slow calls read differently. */
function firstResponseLabel(call: {
  responseHeadersMs: number | null
  firstContentMs: number | null
}) {
  if (call.firstContentMs !== null) return `首个内容 ${call.firstContentMs.toLocaleString()} ms`
  if (call.responseHeadersMs !== null) return `响应头 ${call.responseHeadersMs.toLocaleString()} ms`
  // Calls recorded before timing existed are indistinguishable from unanswered ones.
  return '首个内容 —'
}

/** The version a call froze, and whether the catalog still shows that exact version. */
function FrozenVersion({
  label,
  current,
  href,
}: {
  label: string
  current: boolean
  href?: string
}) {
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {href ? (
        <Link className="text-accent-strong underline underline-offset-4" href={href}>
          {label}
        </Link>
      ) : (
        label
      )}
      <Badge variant="status">
        <BadgeDot tone={current ? 'success' : 'neutral'} />
        <BadgeLabel>{current ? '当前版本' : '历史版本'}</BadgeLabel>
      </Badge>
    </span>
  )
}

function CallDetails({
  call,
  diagnostics,
  currentProviderVersionIds,
  currentModelVersionIds,
}: {
  call: ProviderGovernanceWorkbenchDto['calls']['items'][number]
  diagnostics: ProviderCallDiagnosticsDto | null
  currentProviderVersionIds: ReadonlySet<string>
  currentModelVersionIds: ReadonlySet<string>
}) {
  const facts: Array<[string, ReactNode]> = [
    ['业务来源', call.sourceType === 'scheme_turn' ? '方案讨论' : '内容生成'],
    ['模型供应商', call.provider],
    ['模型 ID', call.model],
    ['总 Token', totalTokens(call)?.toLocaleString() ?? '未知'],
    ['输入 / 输出 Token', `${call.inputTokens ?? '未知'} / ${call.outputTokens ?? '未知'}`],
    ['思考 Token', call.reasoningTokens?.toLocaleString() ?? '未知'],
    ...(call.sourceType === 'scheme_turn'
      ? []
      : [
          ['思考等级', call.thinkingMode ? thinkingModeLabels[call.thinkingMode] : '未记录'] as [
            string,
            ReactNode,
          ],
        ]),
    [
      '缓存读取 / 写入 Token',
      `${call.cacheReadTokens ?? '未知'} / ${call.cacheWriteTokens ?? '未知'}`,
    ],
    [
      '预估费用',
      `${formatMicros(call.costMicros, call.costCurrency ?? 'CNY')} · ${costSourceLabel(call.costSource)}`,
    ],
    ['耗时', call.latencyMs === null ? '未知' : `${call.latencyMs} ms`],
    ['收到响应头', formatMilliseconds(call.responseHeadersMs)],
    ['收到首个内容', formatMilliseconds(call.firstContentMs)],
    [
      '供应商版本',
      call.frozenProvider ? (
        <FrozenVersion
          key="provider-version"
          label={`${call.frozenProvider.displayName} · v${call.frozenProvider.version}`}
          current={currentProviderVersionIds.has(call.frozenProvider.id)}
          href={`/dashboard/settings/generation?section=catalog&supplier=${encodeURIComponent(call.frozenProvider.code)}#provider-${call.frozenProvider.code}`}
        />
      ) : (
        '未记录'
      ),
    ],
    [
      '模型版本',
      call.frozenModel ? (
        <FrozenVersion
          key="model-version"
          label={`${call.frozenModel.supplierModelId} · v${call.frozenModel.version}`}
          current={currentModelVersionIds.has(call.frozenModel.id)}
        />
      ) : (
        '未记录'
      ),
    ],
  ]
  const technical = [
    ['Call ID', call.id],
    ...(call.conversationId ? [['Conversation ID', call.conversationId]] : []),
    ...(call.turnId ? [['Turn ID', call.turnId]] : []),
    ...(call.traceStepId ? [['Trace Step ID', call.traceStepId]] : []),
    ['业务来源 ID', call.sourceId],
    ['父调用', call.parentCallId ?? '无'],
    ['重试来源', call.retryOfCallId ?? '无'],
    ['回退来源', call.fallbackOfCallId ?? '无'],
    ['供应商请求 ID', call.supplierRequestId ?? '未知'],
    ['路由版本', call.routingPolicyVersionId ?? '未治理'],
    ['Prompt 版本', call.governedPromptBundleVersionId ?? call.promptBundleVersionId],
    ['预估单价版本', call.priceCatalogVersionId ?? '未配置'],
  ]
  return (
    <div className="space-y-6">
      {call.errorCode ? (
        <div className="rounded-lg border p-4 text-sm wrap-anywhere">
          <p className="font-medium text-destructive">{call.errorCode}</p>
          {call.errorMessage ? <p className="mt-2">{call.errorMessage}</p> : null}
        </div>
      ) : null}
      <dl className="grid gap-5 text-sm sm:grid-cols-2">
        {facts.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="mt-1 wrap-anywhere">{value}</dd>
          </div>
        ))}
      </dl>
      <Collapsible className="border-t pt-4">
        <CollapsibleTrigger render={<Button variant="outline" />}>
          <ChevronDown
            aria-hidden="true"
            className="transition-transform duration-(--duration-normal) ease-(--ease-out) in-aria-expanded:rotate-180 motion-reduce:transition-none"
          />
          调用标识与配置版本
        </CollapsibleTrigger>
        <CollapsibleContent>
          <dl className="mt-4 space-y-4 text-sm">
            {technical.map(([label, value]) => (
              <div key={label}>
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="mt-1 font-mono text-xs wrap-anywhere">{value}</dd>
              </div>
            ))}
          </dl>
        </CollapsibleContent>
      </Collapsible>
      {diagnostics ? (
        <Collapsible className="border-t pt-4">
          <CollapsibleTrigger render={<Button variant="outline" />}>
            <ChevronDown
              aria-hidden="true"
              className="transition-transform duration-(--duration-normal) ease-(--ease-out) in-aria-expanded:rotate-180 motion-reduce:transition-none"
            />
            模型响应与校验结果
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="mt-4 space-y-5 text-sm">
              {diagnostics.validationErrors.length > 0 ? (
                <section className="space-y-2">
                  <h3 className="text-muted-foreground">校验未通过</h3>
                  <ul className="space-y-3">
                    {diagnostics.validationErrors.map((error) => (
                      <li key={`${error.code}:${error.path}:${error.message}`}>
                        <p className="font-mono text-xs wrap-anywhere">
                          {error.code}
                          {error.path ? ` · ${error.path}` : ''}
                        </p>
                        <p className="mt-1 wrap-anywhere">{error.message}</p>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              {diagnostics.syntaxRepairs.length > 0 ? (
                <section className="space-y-2">
                  <h3 className="text-muted-foreground">已在本地修正的 JSON 语法</h3>
                  <ul className="space-y-1 font-mono text-xs">
                    {diagnostics.syntaxRepairs.map((repair) => (
                      <li key={`${repair.depth}:${repair.offset}:${repair.kind}`}>
                        位置 {repair.offset}：{repair.from} → {repair.to}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              {(
                [
                  ['模型响应', diagnostics.responseText],
                  ['通过校验的输出', diagnostics.acceptedOutput],
                ] as const
              ).map(([title, text]) =>
                text ? (
                  <section key={title} className="space-y-2">
                    <h3 className="text-muted-foreground">{title}</h3>
                    <pre className="max-h-96 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-lg border bg-muted/35 p-3 font-mono text-xs leading-5">
                      {text}
                    </pre>
                  </section>
                ) : null,
              )}
              {!diagnostics.responseText && !diagnostics.acceptedOutput ? (
                <p>未记录响应文本。</p>
              ) : null}
            </div>
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </div>
  )
}

export function ProviderGovernanceWorkbench({
  data,
  section,
  selectedCallId,
  ttsData,
  selectedCall,
  selectedCallDiagnostics = null,
  callFilterErrors = {},
  overview,
}: {
  data: ProviderGovernanceWorkbenchDto
  overview?: ReactNode
  section?: string
  selectedCallId?: string
  ttsData: TtsGovernanceWorkbenchDto
  selectedCall?: ProviderGovernanceWorkbenchDto['calls']['items'][number] | null
  selectedCallDiagnostics?: ProviderCallDiagnosticsDto | null
  callFilterErrors?: Record<string, string>
}) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const renderedSection: Section = sectionIds.has(section as Section)
    ? (section as Section)
    : 'overview'
  // The nav highlights the chosen section at once; the body keeps the rendered section's data
  // and gives way to a skeleton until the server has rendered the new one.
  const sectionTabs = usePendingTabs(renderedSection)
  const activeSection = sectionTabs.switching ? null : renderedSection
  const linkedSupplier = searchParams.get('supplier')
  const [selectedAccess, setSelectedAccess] = useState<{
    supplier: string | null
    type: ProviderAccessType
  }>()
  const linkedProvider = data.providers.find((provider) => provider.code === linkedSupplier)
  const catalogAccessType =
    selectedAccess && selectedAccess.supplier === linkedSupplier
      ? selectedAccess.type
      : linkedProvider
        ? providerAccessType(linkedProvider)
        : defaultProviderAccessType(data.providers)
  /** The model service drawer: connecting a new provider, or editing the one with this ID. */
  const [serviceSheet, setServiceSheet] = useState<{ providerId?: string } | null>(null)
  const [priceModelId, setPriceModelId] = useState<string>()
  const [pending, startTransition] = useTransition()
  const callTrigger = useRef<HTMLElement | null>(null)
  const workspaceRef = useRef<HTMLElement | null>(null)

  const callQuery = useMemo(() => {
    const query = new URLSearchParams(searchParams.toString())
    query.set('section', 'calls')
    query.set('environment', data.environment)
    query.delete('callId')
    return query
  }, [searchParams, data.environment])

  function closeCall() {
    router.replace(`/dashboard/settings/generation?${callQuery}`, { scroll: false })
  }

  function run(action: () => Promise<GovernanceActionState>, onSuccess?: () => void) {
    startTransition(async () => {
      const result = await action()
      if (result.error) {
        toast.error(result.error, {
          description:
            Object.values(result.fieldErrors ?? {})
              .flat()
              .join('；') || undefined,
        })
        if (result.id) router.refresh()
        return
      }
      toast.success(result.success ?? '操作已完成')
      onSuccess?.()
      router.refresh()
    })
  }

  const connectButton = data.canWrite ? (
    <Button variant="default" onClick={() => setServiceSheet({})} disabled={pending}>
      <Plus aria-hidden="true" data-icon="inline-start" />
      接入供应商
    </Button>
  ) : null
  const editedProvider = data.providers.find((item) => item.id === serviceSheet?.providerId)

  return (
    <div
      data-slot="admin-page"
      data-layout="workspace"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card"
    >
      <h1 className="sr-only">模型厂商</h1>
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <aside className="max-h-44 shrink-0 overflow-y-auto border-b bg-card p-3 lg:max-h-none lg:w-60 lg:border-r lg:border-b-0">
          <nav
            className="relative isolate grid grid-cols-2 gap-1 sm:grid-cols-3 lg:grid-cols-1"
            aria-label="模型厂商分区"
          >
            <SlidingHighlight className="rounded-lg" />
            {sections.map((item) => {
              const Icon = item.icon
              const href = `/dashboard/settings/generation?environment=${data.environment}&section=${item.id}`
              return (
                <Link
                  key={item.id}
                  data-highlight-item=""
                  href={href}
                  onClick={sectionTabs.linkClick(item.id, href)}
                  aria-current={sectionTabs.tab === item.id ? 'page' : undefined}
                  className={cn(
                    'flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm outline-none hover:text-accent-muted-foreground active:bg-accent-muted active:text-accent-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50',
                    sectionTabs.tab === item.id &&
                      'bg-accent-muted font-medium text-accent-muted-foreground',
                  )}
                >
                  <Icon className="size-4" />
                  {item.label}
                </Link>
              )
            })}
          </nav>
        </aside>
        <section
          ref={workspaceRef}
          aria-labelledby="model-service-section-title"
          tabIndex={-1}
          className="flex min-h-0 min-w-0 flex-1 flex-col outline-none"
        >
          <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b bg-card px-[16px] py-[12px]">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h2 id="model-service-section-title" className="sr-only">
                {sections.find((item) => item.id === sectionTabs.tab)?.label}
              </h2>
              <p className="text-sm text-muted-foreground wrap-anywhere">
                {
                  {
                    overview: '模型产出与服务用量',
                    catalog: `${data.providers.length} 个供应商 · ${data.models.length} 个模型 ID`,
                    tts: `${ttsData.providers.length} 个语音服务 · ${ttsData.voices.length} 个音色`,
                    calls: '模型调用与执行结果',
                    changes: '最近 100 条模型配置操作',
                  }[sectionTabs.tab]
                }
              </p>
              {!data.canWrite ? (
                <Badge variant="outline">
                  <BadgeLabel>只读</BadgeLabel>
                </Badge>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {activeSection === 'catalog' ? connectButton : null}
              {activeSection === 'tts' && ttsData.canWrite ? <TtsProviderCreateSheet /> : null}
              {activeSection === 'changes' && data.canReadAudit ? (
                <Button
                  variant="outline"
                  size="sm"
                  render={<Link href="/dashboard/settings/audit?domain=model_service" />}
                >
                  <ScrollText data-icon="inline-start" />
                  在审计日志中查看全部
                </Button>
              ) : null}
              {activeSection === 'overview' ? <RefreshOverview /> : null}
            </div>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto p-[16px]">
            {sectionTabs.switching ? <PendingPanelSkeleton /> : null}
            {activeSection === 'overview' ? overview : null}
            {activeSection === 'catalog' ? (
              <ProviderModelCatalog
                accessType={catalogAccessType}
                onAccessTypeChange={(type) => setSelectedAccess({ supplier: linkedSupplier, type })}
                data={data}
                pending={pending}
                run={run}
                onEdit={(id) => setServiceSheet({ providerId: id })}
                onPrice={setPriceModelId}
              />
            ) : null}

            {activeSection === 'tts' ? <TtsProviderGovernancePanel data={ttsData} /> : null}

            {activeSection === 'calls' ? (
              <>
                {searchParams.get('turnId') ? (
                  <div
                    id="provider-call-list"
                    className="mb-4 flex min-h-11 flex-wrap items-center justify-between gap-3 border-y bg-muted/30 px-3 py-2 text-sm"
                  >
                    <p>
                      当前只显示从轨迹中选择的对话轮次
                      <span className="ml-2 font-mono text-xs text-muted-foreground wrap-anywhere">
                        {searchParams.get('turnId')}
                      </span>
                    </p>
                    <Link
                      className={buttonVariants({ variant: 'ghost', size: 'sm' })}
                      href={`/dashboard/settings/generation?environment=${data.environment}&section=calls`}
                    >
                      查看全部调用
                    </Link>
                  </div>
                ) : (
                  <span id="provider-call-list" />
                )}
                {Object.keys(callFilterErrors).length ? (
                  <Alert variant="destructive" className="mb-4">
                    <AlertTitle>请修正筛选条件</AlertTitle>
                    <AlertDescription>
                      {callFilterErrors.turnId
                        ? `${callFilterErrors.turnId}，请点击“查看全部调用”后重试。`
                        : '请修正标出的条件；文本输入后按回车查找。'}
                    </AlertDescription>
                  </Alert>
                ) : null}
                <FilterForm
                  aria-label="筛选模型调用"
                  key={callQuery.toString()}
                  resetParams={['page', 'callId', 'returnTo']}
                  className="mb-4 rounded-lg border p-3 md:grid md:grid-cols-2 2xl:grid-cols-4"
                >
                  <input type="hidden" data-filter-scope name="section" value="calls" />
                  <input
                    type="hidden"
                    data-filter-scope
                    name="environment"
                    value={data.environment}
                  />
                  <label className="grid gap-1 text-sm" htmlFor="provider-call-from">
                    开始时间（系统时区）
                    <Input
                      id="provider-call-from"
                      aria-invalid={Boolean(callFilterErrors.from) || undefined}
                      aria-describedby={
                        callFilterErrors.from ? 'provider-call-from-error' : undefined
                      }
                      name="from"
                      type="text"
                      placeholder="YYYY-MM-DDTHH:mm，可附时区偏移"
                      defaultValue={providerCallDateTimeInput(searchParams.get('from'))}
                    />
                    {callFilterErrors.from ? (
                      <span id="provider-call-from-error" className="text-sm text-destructive">
                        {callFilterErrors.from}
                      </span>
                    ) : null}
                  </label>
                  <label className="grid gap-1 text-sm" htmlFor="provider-call-to">
                    结束时间（系统时区）
                    <Input
                      id="provider-call-to"
                      aria-invalid={Boolean(callFilterErrors.to) || undefined}
                      aria-describedby={callFilterErrors.to ? 'provider-call-to-error' : undefined}
                      name="to"
                      type="text"
                      placeholder="YYYY-MM-DDTHH:mm，可附时区偏移"
                      defaultValue={providerCallDateTimeInput(searchParams.get('to'))}
                    />
                    {callFilterErrors.to ? (
                      <span id="provider-call-to-error" className="text-sm text-destructive">
                        {callFilterErrors.to}
                      </span>
                    ) : null}
                  </label>
                  <label className="grid gap-1 text-sm" htmlFor="provider-call-provider">
                    供应商代码
                    <Input
                      id="provider-call-provider"
                      aria-invalid={Boolean(callFilterErrors.provider) || undefined}
                      aria-describedby={
                        callFilterErrors.provider ? 'provider-call-provider-error' : undefined
                      }
                      name="provider"
                      placeholder="输入供应商代码，按回车查找"
                      defaultValue={searchParams.get('provider') ?? undefined}
                    />
                    {callFilterErrors.provider ? (
                      <span id="provider-call-provider-error" className="text-sm text-destructive">
                        {callFilterErrors.provider}
                      </span>
                    ) : null}
                  </label>
                  <label className="grid gap-1 text-sm" htmlFor="provider-call-model">
                    模型 ID
                    <Input
                      id="provider-call-model"
                      aria-invalid={Boolean(callFilterErrors.model) || undefined}
                      aria-describedby={
                        callFilterErrors.model ? 'provider-call-model-error' : undefined
                      }
                      name="model"
                      placeholder="输入模型 ID，按回车查找"
                      defaultValue={searchParams.get('model') ?? undefined}
                    />
                    {callFilterErrors.model ? (
                      <span id="provider-call-model-error" className="text-sm text-destructive">
                        {callFilterErrors.model}
                      </span>
                    ) : null}
                  </label>
                  <SelectField
                    filter
                    name="sourceType"
                    label="业务来源"
                    options={['scheme_turn', 'generation_run']}
                    optionLabels={{ scheme_turn: '方案讨论', generation_run: '内容生成' }}
                    required={false}
                    placeholder="全部来源"
                    defaultValue={searchParams.get('sourceType') ?? undefined}
                    error={callFilterErrors.sourceType}
                  />
                  <SelectField
                    filter
                    name="status"
                    label="调用状态"
                    options={['succeeded', 'failed', 'unknown', 'running', 'cancelled']}
                    optionLabels={{
                      succeeded: '成功',
                      failed: '失败',
                      unknown: '结果未知',
                      running: '进行中',
                      cancelled: '已取消',
                    }}
                    required={false}
                    placeholder="全部状态"
                    defaultValue={searchParams.get('status') ?? undefined}
                    error={callFilterErrors.status}
                  />
                  <label className="grid gap-1 text-sm" htmlFor="provider-call-operation">
                    操作代码
                    <Input
                      id="provider-call-operation"
                      aria-invalid={Boolean(callFilterErrors.operation) || undefined}
                      aria-describedby={
                        callFilterErrors.operation ? 'provider-call-operation-error' : undefined
                      }
                      name="operation"
                      placeholder="例如 scheme_chat，按回车查找"
                      defaultValue={searchParams.get('operation') ?? undefined}
                    />
                    {callFilterErrors.operation ? (
                      <span id="provider-call-operation-error" className="text-sm text-destructive">
                        {callFilterErrors.operation}
                      </span>
                    ) : null}
                  </label>
                </FilterForm>
                <FilterChips
                  className="mb-4"
                  resetHref={`/dashboard/settings/generation?environment=${data.environment}&section=calls`}
                  searchParams={Object.fromEntries(callQuery)}
                  resetParams={['page', 'callId', 'returnTo']}
                  filters={[
                    {
                      name: ['from', 'to'],
                      value: searchParams.get('from') || searchParams.get('to') || '',
                      label: `日期：${providerCallDateTimeInput(searchParams.get('from'))?.replace('T', ' ') || searchParams.get('from') || '不限'} 至 ${providerCallDateTimeInput(searchParams.get('to'))?.replace('T', ' ') || searchParams.get('to') || '不限'}（系统时区）`,
                    },
                    {
                      name: 'provider',
                      value: searchParams.get('provider') ?? '',
                      label: `供应商：${searchParams.get('provider')}`,
                    },
                    {
                      name: 'model',
                      value: searchParams.get('model') ?? '',
                      label: `模型：${searchParams.get('model')}`,
                    },
                    {
                      name: 'sourceType',
                      value: searchParams.get('sourceType') ?? '',
                      label: `业务来源：${searchParams.get('sourceType') === 'scheme_turn' ? '方案讨论' : searchParams.get('sourceType') === 'generation_run' ? '内容生成' : '未识别的业务来源'}`,
                    },
                    {
                      name: 'status',
                      value: searchParams.get('status') ?? '',
                      label: `调用状态：${({ succeeded: '成功', failed: '失败', unknown: '结果未知', running: '进行中', cancelled: '已取消' } as Record<string, string>)[searchParams.get('status') ?? ''] ?? '未识别的调用状态'}`,
                    },
                    {
                      name: 'operation',
                      value: searchParams.get('operation') ?? '',
                      label: `操作代码：${searchParams.get('operation')}`,
                    },
                  ]}
                />
                <div className="overflow-hidden rounded-lg border">
                  <Table className="min-w-248">
                    <TableHeader>
                      <TableRow>
                        <TableHead>时间 / 状态</TableHead>
                        <TableHead>业务来源</TableHead>
                        <TableHead>模型供应商</TableHead>
                        <TableHead>Token / 预估费用</TableHead>
                        <TableHead>耗时 / 结果</TableHead>
                        <TableHead className="text-right">操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.calls.items.length ? (
                        data.calls.items.map((call) => {
                          const query = new URLSearchParams(callQuery)
                          query.set('callId', call.id)
                          return (
                            <TableRow key={call.id}>
                              <TableCell className="h-14 tabular-nums">
                                <div className="flex items-center gap-2">
                                  <StatusBadge status={call.status} />
                                  <span className="tabular-nums">
                                    {formatExactDateTime(call.startedAt)}
                                  </span>
                                </div>
                              </TableCell>
                              <TableCell>
                                {call.sourceType === 'scheme_turn' ? '方案讨论' : '内容生成'}
                                <br />
                                <span className="font-mono text-xs text-muted-foreground">
                                  {call.sourceId}
                                </span>
                              </TableCell>
                              <TableCell>
                                {call.provider} / {call.model}
                                <br />
                                <span className="text-xs text-muted-foreground">
                                  {call.callKind} · attempt {call.attempt}
                                </span>
                              </TableCell>
                              <TableCell>
                                总计 {totalTokens(call)?.toLocaleString() ?? '未知'} Token
                                <br />
                                <span className="text-muted-foreground">
                                  {formatMicros(call.costMicros, call.costCurrency ?? 'CNY')} ·{' '}
                                  {costSourceLabel(call.costSource)}
                                </span>
                              </TableCell>
                              <TableCell>
                                {call.latencyMs ?? '—'}ms
                                <br />
                                <span className="text-muted-foreground">
                                  {firstResponseLabel(call)} ·{' '}
                                  {call.finishReason ?? call.errorCode ?? '—'}
                                </span>
                              </TableCell>
                              <TableCell className="text-right">
                                <Link
                                  className={buttonVariants({ variant: 'outline', size: 'sm' })}
                                  href={`/dashboard/settings/generation?${query}`}
                                  scroll={false}
                                  onClick={(event) => {
                                    callTrigger.current = event.currentTarget
                                  }}
                                >
                                  查看
                                </Link>
                              </TableCell>
                            </TableRow>
                          )
                        })
                      ) : (
                        <TableRow>
                          <TableCell colSpan={6} className="py-12 text-center">
                            <p className="font-medium">
                              {Object.keys(callFilterErrors).length
                                ? '请先修正筛选条件'
                                : '没有符合条件的调用记录'}
                            </p>
                            <p className="mt-2 text-sm text-muted-foreground">
                              {Object.keys(callFilterErrors).length
                                ? '请修正标出的条件；文本输入后按回车查找。'
                                : '调整或清除筛选条件后重试。'}
                            </p>
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </div>
                <p className="mt-3 text-sm text-muted-foreground">
                  当前展示 {data.calls.items.length} 条 · 预估费用仅供参考
                </p>
                <Sheet
                  open={Boolean(selectedCallId)}
                  onOpenChange={(open) => {
                    if (!open) closeCall()
                  }}
                >
                  <SheetContent
                    className="min-h-0 overflow-hidden data-[side=right]:w-full sm:max-w-xl"
                    finalFocus={() =>
                      callTrigger.current?.isConnected ? callTrigger.current : workspaceRef.current
                    }
                  >
                    <SheetHeader>
                      <SheetTitle>调用详情</SheetTitle>
                      <SheetDescription className="tabular-nums">
                        {selectedCall
                          ? formatExactDateTime(selectedCall.startedAt)
                          : '未找到此调用记录'}
                      </SheetDescription>
                      {selectedCall ? (
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                          <StatusBadge status={selectedCall.status} />
                        </div>
                      ) : null}
                    </SheetHeader>
                    <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
                      {selectedCall ? (
                        <CallDetails
                          call={selectedCall}
                          diagnostics={selectedCallDiagnostics}
                          currentProviderVersionIds={
                            new Set(data.providers.map((provider) => provider.id))
                          }
                          currentModelVersionIds={new Set(data.models.map((model) => model.id))}
                        />
                      ) : (
                        <EmptyState
                          title="调用记录不存在"
                          description="请关闭抽屉，检查链接或重新选择一条记录。"
                        />
                      )}
                    </div>
                    {selectedCall?.returnHref ? (
                      <SheetActions>
                        <Link
                          className={buttonVariants({ variant: 'outline', size: 'default' })}
                          href={selectedCall.returnHref}
                        >
                          <Link2 aria-hidden="true" data-icon="inline-start" />
                          {selectedCall.sourceType === 'scheme_turn'
                            ? '查看对话轨迹'
                            : '返回任务中心'}
                        </Link>
                      </SheetActions>
                    ) : null}
                  </SheetContent>
                </Sheet>
              </>
            ) : null}

            {activeSection === 'changes' ? (
              <div className="overflow-hidden rounded-lg border">
                <Table className="min-w-200">
                  <TableHeader>
                    <TableRow>
                      <TableHead>时间</TableHead>
                      <TableHead>操作</TableHead>
                      <TableHead>对象</TableHead>
                      <TableHead>操作者 / 版本</TableHead>
                      <TableHead>结果 / 原因</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.changes.length ? (
                      data.changes.map((change) => (
                        <TableRow key={change.id}>
                          <TableCell className="tabular-nums">
                            {formatExactDateTime(change.createdAt)}
                          </TableCell>
                          <TableCell className="max-w-60 whitespace-normal wrap-anywhere">
                            {auditActionLabel(change.action)}
                          </TableCell>
                          <TableCell className="max-w-72 whitespace-normal wrap-anywhere">
                            {auditTarget(change, data)}
                            <p className="mt-1 font-mono text-xs text-muted-foreground">
                              {change.targetId ?? '—'}
                            </p>
                          </TableCell>
                          <TableCell className="max-w-60 whitespace-normal wrap-anywhere">
                            <p>{change.actor?.name ?? '系统'}</p>
                            <p className="mt-1 text-muted-foreground">
                              {auditVersion(change.metadata, change.targetId, data)}
                            </p>
                          </TableCell>
                          <TableCell className="max-w-80 whitespace-normal wrap-anywhere">
                            {auditReason(change.metadata)}
                          </TableCell>
                        </TableRow>
                      ))
                    ) : (
                      <TableRow>
                        <TableCell colSpan={5} className="py-12 text-center">
                          <p className="font-medium">暂无配置记录</p>
                          <p className="mt-2 text-sm text-muted-foreground">
                            配置操作后将在这里显示记录。
                          </p>
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            ) : null}
          </div>
        </section>
      </div>
      <ModelPriceSheet
        key={priceModelId}
        modelId={priceModelId}
        data={data}
        pending={pending}
        run={run}
        onClose={() => setPriceModelId(undefined)}
      />
      {serviceSheet ? (
        <ModelServiceSheet
          key={serviceSheet.providerId ?? 'new'}
          open
          onOpenChange={(value) => {
            if (!value) setServiceSheet(null)
          }}
          provider={editedProvider}
          registeredModels={data.models
            .filter((model) => model.providerVersionId === serviceSheet.providerId)
            .map((model) => ({ supplierModelId: model.supplierModelId, modelVersionId: model.id }))}
          environment={data.environment}
          initialChoice="openai-compatible"
          canWrite={data.canWrite}
          pending={pending}
          run={run}
        />
      ) : null}
    </div>
  )
}
