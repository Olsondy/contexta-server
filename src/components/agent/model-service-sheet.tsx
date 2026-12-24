'use client'

import { Check, FlaskConical, Loader2, RefreshCw } from 'lucide-react'
import { type FormEvent, type ReactNode, useState, useTransition } from 'react'
import {
  checkDraftProviderConnectionAction,
  checkProviderProtocolsAction,
  createModelServiceAction,
  type DraftConnectionActionState,
  discoverProviderModelsAction,
  type GovernanceActionState,
  testProviderModelsAction,
  updateModelServiceAction,
} from '@/app/dashboard/(protected)/settings/generation/actions'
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
import { BadgeDot } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { LoadingButton } from '@/components/ui/loading-button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'
import {
  type ApiProviderProtocol,
  DEFAULT_PROVIDER_CONCURRENT_CALLS,
  DEFAULT_SUBSCRIPTION_CONCURRENT_CALLS,
  MAX_PROVIDER_CONCURRENT_CALLS,
  type ProviderModelTestResult,
  type ProviderProtocolCheckResult,
} from '@/modules/content/generation/governance-contracts'
import type { ProviderGovernanceWorkbenchDto } from '@/modules/content/generation/governance-service'
import {
  type SubscriptionVendor,
  subscriptionVendors,
} from '@/modules/content/generation/subscription-vendors'

type Provider = ProviderGovernanceWorkbenchDto['providers'][number]
type RunAction = (action: () => Promise<GovernanceActionState>, onSuccess?: () => void) => void

/** One segment per API protocol and per subscription vendor; a subscription runs on its Bridge. */
export type ConnectionChoice = ApiProviderProtocol | SubscriptionVendor

const apiChoices: Array<{ value: ApiProviderProtocol; label: string }> = [
  { value: 'openai-compatible', label: 'OpenAI 兼容' },
  { value: 'openai-responses', label: 'OpenAI Responses' },
  { value: 'anthropic', label: 'Anthropic 兼容' },
]
const subscriptionChoices: SubscriptionVendor[] = ['codex', 'agy']
export const protocolLabels: Record<ApiProviderProtocol, string> = {
  'openai-compatible': 'OpenAI 兼容',
  'openai-responses': 'OpenAI Responses',
  anthropic: 'Anthropic 兼容',
}

const environmentOptions = [
  { value: 'local', label: '本地' },
  { value: 'test', label: '测试' },
  { value: 'staging', label: '预发布' },
  { value: 'production', label: '生产' },
] as const

const MODEL_TEST_LIMIT = 10
const NO_MODEL_HINT = '请先选择模型，或填写一个模型后点「检测协议」'

function isSubscription(choice: ConnectionChoice): choice is SubscriptionVendor {
  return (subscriptionChoices as string[]).includes(choice)
}

function defaultConcurrentCalls(choice: ConnectionChoice): number {
  return isSubscription(choice)
    ? DEFAULT_SUBSCRIPTION_CONCURRENT_CALLS
    : DEFAULT_PROVIDER_CONCURRENT_CALLS
}

export function providerChoice(provider: Provider): ConnectionChoice {
  if (provider.protocol === 'cli-bridge') return provider.subscriptionVendor ?? 'codex'
  return provider.protocol === 'openai-responses' || provider.protocol === 'anthropic'
    ? provider.protocol
    : 'openai-compatible'
}

function splitModelIds(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[,，\s]+/u)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ]
}

type ChipModel = { id: string; registered: boolean; modelVersionId?: string; unlisted?: boolean }

function Row({
  label,
  htmlFor,
  tall = false,
  children,
}: {
  label: string
  htmlFor?: string
  /** The row starts with a choice bar, which is taller than an input. */
  tall?: boolean
  children: ReactNode
}) {
  const labelClass = cn(
    'text-sm font-medium sm:flex sm:items-center sm:justify-end',
    tall ? 'sm:min-h-10' : 'sm:min-h-8',
  )
  return (
    <div className="grid items-start gap-1.5 sm:grid-cols-[5.5rem_minmax(0,1fr)] sm:gap-4">
      {htmlFor ? (
        <label htmlFor={htmlFor} className={labelClass}>
          {label}
        </label>
      ) : (
        <span className={labelClass}>{label}</span>
      )}
      <div className="grid min-w-0 gap-2">{children}</div>
    </div>
  )
}

/**
 * A sliding choice bar that wraps onto more lines when it runs out of room. It reuses the tabs
 * indicator, recoloured to the white-on-grey segmented look.
 */
function ChoiceBar({
  label,
  value,
  items,
  onChange,
}: {
  label: string
  value: string
  items: Array<{
    value: string
    label: string
    icon?: ReactNode
    dot?: ReactNode
    disabled?: boolean
  }>
  onChange: (value: string) => void
}) {
  return (
    <Tabs value={value} onValueChange={(next) => onChange(String(next))} className="min-w-0">
      <TabsList
        motion="slide"
        aria-label={label}
        className="w-fit max-w-full flex-wrap justify-start gap-1 p-1 group-data-horizontal/tabs:h-auto [&>[data-slot=tabs-indicator]]:bg-background"
      >
        {items.map((item) => (
          <TabsTrigger
            key={item.value}
            value={item.value}
            disabled={item.disabled}
            className="h-8 flex-none px-3 font-normal text-muted-foreground group-data-[appearance=filled]/tabs-list:hover:bg-transparent group-data-[appearance=filled]/tabs-list:hover:text-foreground group-data-[appearance=filled]/tabs-list:active:bg-transparent group-data-[appearance=filled]/tabs-list:active:text-foreground group-data-[appearance=filled]/tabs-list:data-active:font-medium group-data-[appearance=filled]/tabs-list:data-active:text-foreground dark:group-data-[appearance=filled]/tabs-list:data-active:text-foreground dark:group-data-[appearance=filled]/tabs-list:active:text-foreground"
          >
            {item.icon}
            {item.label}
            {item.dot}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  )
}

function ModelChip({
  model,
  selected,
  test,
  onToggle,
}: {
  model: ChipModel
  selected: boolean
  test?: ProviderModelTestResult
  onToggle: () => void
}) {
  const note = test
    ? test.status === 'passed'
      ? `可用 · ${test.latencyMs} ms`
      : (test.message ?? '调用失败')
    : model.unlisted
      ? '供应商未提供'
      : undefined
  return (
    <button
      type="button"
      aria-pressed={selected}
      title={note}
      onClick={onToggle}
      className={cn(
        'inline-flex h-7 max-w-full items-center gap-1.5 rounded-full border px-3 font-mono text-xs outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none',
        selected
          ? 'border-primary bg-primary/10 text-foreground'
          : 'border-dashed text-muted-foreground hover:border-foreground/40 hover:text-foreground',
      )}
    >
      {selected ? <Check aria-hidden="true" className="size-3 shrink-0" /> : null}
      <span className="truncate">{model.id}</span>
      {test || model.unlisted ? (
        <BadgeDot
          tone={test ? (test.status === 'passed' ? 'success' : 'destructive') : 'warning'}
        />
      ) : null}
      {note ? <span className="sr-only">{note}</span> : null}
    </button>
  )
}

function ProtocolResults({ results }: { results: ProviderProtocolCheckResult[] }) {
  const models = [...new Set(results.map((item) => item.supplierModelId))]
  return (
    <ul className="grid gap-1 text-sm" aria-live="polite">
      {models.map((modelId) => (
        <li key={modelId} className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {models.length > 1 ? <span className="font-mono text-xs">{modelId}</span> : null}
          {results
            .filter((item) => item.supplierModelId === modelId)
            .map((item) => (
              <span
                key={item.protocol}
                className="inline-flex items-center gap-1.5"
                title={item.message ?? undefined}
              >
                <BadgeDot tone={item.status === 'passed' ? 'success' : 'destructive'} />
                {protocolLabels[item.protocol]}
                <span className="text-muted-foreground">
                  {item.status === 'passed' ? `${item.latencyMs} ms` : item.message}
                </span>
              </span>
            ))}
        </li>
      ))}
    </ul>
  )
}

export function ModelServiceCheckResult({ result }: { result: DraftConnectionActionState }) {
  const passed = result.status === 'passed'
  return (
    <p className="flex items-center gap-1.5 text-sm" role="status">
      <BadgeDot tone={passed ? 'success' : 'destructive'} />
      {passed ? `连接正常 · ${result.latencyMs} ms` : (result.errorMessage ?? '连接检查未通过')}
    </p>
  )
}

/**
 * The model service drawer: one form to connect a provider and later edit it. The protocol and
 * subscription vendors share one segmented choice; editing cannot switch between API and
 * subscription, which needs a new provider.
 */
export function ModelServiceSheet({
  open,
  onOpenChange,
  provider,
  registeredModels = [],
  environment,
  initialChoice,
  canWrite,
  pending,
  run,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The provider being edited; absent when connecting a new one. */
  provider?: Provider
  registeredModels?: Array<{ supplierModelId: string; modelVersionId: string }>
  environment: string
  initialChoice: ConnectionChoice
  canWrite: boolean
  pending: boolean
  run: RunAction
}) {
  const editing = Boolean(provider)
  const [choice, setChoice] = useState<ConnectionChoice>(
    provider ? providerChoice(provider) : initialChoice,
  )
  const subscription = isSubscription(choice)
  const [apiDraft, setApiDraft] = useState<{
    name: string
    baseUrl: string
    apiKey: string
    models: ChipModel[]
    selected: string[]
  }>({ name: '', baseUrl: '', apiKey: '', models: [], selected: [] })
  const [lastApiChoice, setLastApiChoice] = useState<ApiProviderProtocol>(
    isSubscription(choice) ? 'openai-compatible' : choice,
  )
  const [name, setName] = useState(
    provider?.displayName ??
      (isSubscription(initialChoice) ? subscriptionVendors[initialChoice].name : ''),
  )
  const [baseUrl, setBaseUrl] = useState(
    provider?.baseUrl ??
      (isSubscription(initialChoice) ? subscriptionVendors[initialChoice].baseUrl : ''),
  )
  const [apiKey, setApiKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [environments, setEnvironments] = useState<string[]>(
    provider?.allowedEnvironments ?? [environment],
  )
  const [maxConcurrentCalls, setMaxConcurrentCalls] = useState(
    String(provider?.maxConcurrentCalls ?? defaultConcurrentCalls(initialChoice)),
  )
  const [trialModel, setTrialModel] = useState('')
  const [modelDraft, setModelDraft] = useState('')
  const [models, setModels] = useState<ChipModel[]>(() =>
    registeredModels.map((model) => ({
      id: model.supplierModelId,
      registered: true,
      modelVersionId: model.modelVersionId,
    })),
  )
  const [selected, setSelected] = useState<string[]>(() =>
    registeredModels.map((model) => model.supplierModelId),
  )
  const [discovered, setDiscovered] = useState(false)
  const [protocolResults, setProtocolResults] = useState<ProviderProtocolCheckResult[]>([])
  const [bridgeCheck, setBridgeCheck] = useState<DraftConnectionActionState>()
  const [tests, setTests] = useState<Map<string, ProviderModelTestResult>>(() => new Map())
  const [connectionMessage, setConnectionMessage] = useState<string>()
  const [modelMessage, setModelMessage] = useState<{ error: boolean; text: string }>()
  const [confirming, setConfirming] = useState(false)
  const [checking, startChecking] = useTransition()
  const [checkingEach, startCheckingEach] = useTransition()
  const [discovering, startDiscovery] = useTransition()
  const [testing, startTesting] = useTransition()

  const protocol = subscription ? 'cli-bridge' : choice
  const keyLabel = subscription ? '访问令牌' : 'API 密钥'
  const registeredIds = new Set(registeredModels.map((model) => model.supplierModelId))
  const additions = selected.filter((id) => !registeredIds.has(id))
  const removals = registeredModels.filter((model) => !selected.includes(model.supplierModelId))
  const connectionChanged =
    !provider ||
    Boolean(apiKey) ||
    baseUrl.trim() !== provider.baseUrl ||
    protocol !== provider.protocol
  const verified = subscription
    ? bridgeCheck?.status === 'passed'
    : protocolResults.some((item) => item.protocol === choice && item.status === 'passed')

  function connection() {
    const key = apiKey.trim()
    return {
      protocol,
      baseUrl: baseUrl.trim(),
      ...(key ? { apiKey: key } : {}),
      ...(provider ? { providerVersionId: provider.id } : {}),
      ...(subscription ? { subscriptionVendor: choice } : {}),
    }
  }

  /** Any check result belongs to the connection it ran against. */
  function connectionEdited() {
    setProtocolResults([])
    setBridgeCheck(undefined)
    setTests(new Map())
    setConnectionMessage(undefined)
  }

  function choose(next: ConnectionChoice) {
    if (next === choice) return
    if (!isSubscription(next)) setLastApiChoice(next)
    const fromSubscription = isSubscription(choice)
    if (isSubscription(next)) {
      // A subscription starts from its vendor's local Bridge; the operator can change it.
      const previous = fromSubscription ? subscriptionVendors[choice] : null
      if (!previous) setApiDraft({ name, baseUrl, apiKey, models, selected })
      if (!previous || baseUrl === previous.baseUrl) setBaseUrl(subscriptionVendors[next].baseUrl)
      if (!previous || name === previous.name) setName(subscriptionVendors[next].name)
      if (!previous) setApiKey('')
      if (!editing) {
        setModels([])
        setSelected([])
        setDiscovered(false)
      }
    } else if (fromSubscription) {
      // Back to API: what was typed there comes back, nothing of the subscription is carried over.
      setName(apiDraft.name)
      setBaseUrl(apiDraft.baseUrl)
      setApiKey(apiDraft.apiKey)
      setModels(apiDraft.models)
      setSelected(apiDraft.selected)
      setDiscovered(false)
    }
    // An untouched limit follows the access type.
    if (!editing && maxConcurrentCalls === String(defaultConcurrentCalls(choice)))
      setMaxConcurrentCalls(String(defaultConcurrentCalls(next)))
    setChoice(next)
    connectionEdited()
  }

  function mergeModels(ids: string[], options: { select?: boolean; listed?: boolean } = {}) {
    setModels((current) => {
      const known = new Set(current.map((model) => model.id))
      const listed = new Set(ids)
      return [
        ...current.map((model) =>
          options.listed && model.registered
            ? { ...model, unlisted: !listed.has(model.id) }
            : model,
        ),
        ...ids
          .filter((id) => !known.has(id))
          .map((id) => ({ id, registered: registeredIds.has(id) })),
      ]
    })
    if (options.select) setSelected((current) => [...new Set([...current, ...ids])])
  }

  function addTypedModels() {
    const ids = splitModelIds(modelDraft)
    if (!ids.length) return
    setModelDraft('')
    mergeModels(ids, { select: true })
  }

  function checkConnection() {
    setConnectionMessage(undefined)
    if (subscription) {
      startChecking(async () => {
        const result = await checkDraftProviderConnectionAction({
          ...connection(),
          supplierModelIds: [],
        })
        setBridgeCheck(result)
        if (result.status === 'passed') {
          mergeModels(result.modelIds, { listed: true })
          setDiscovered(true)
        }
      })
      return
    }
    const trial = splitModelIds(trialModel).slice(0, 1)
    startChecking(async () => {
      const result = await checkProviderProtocolsAction({
        baseUrl: baseUrl.trim(),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        ...(provider ? { providerVersionId: provider.id } : {}),
        supplierModelIds: trial,
      })
      if (result.error || !result.results) {
        setProtocolResults([])
        setConnectionMessage(result.error ?? '检测暂时不可用，请重试。')
        return
      }
      setProtocolResults(result.results)
    })
  }

  function checkEachSelected() {
    setConnectionMessage(undefined)
    if (!selected.length) {
      setConnectionMessage(NO_MODEL_HINT)
      return
    }
    const ids = selected.slice(0, MODEL_TEST_LIMIT)
    startCheckingEach(async () => {
      const result = await checkProviderProtocolsAction({
        baseUrl: baseUrl.trim(),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        ...(provider ? { providerVersionId: provider.id } : {}),
        supplierModelIds: ids,
      })
      if (result.error || !result.results) {
        setConnectionMessage(result.error ?? '检测暂时不可用，请重试。')
        return
      }
      setProtocolResults(result.results)
      if (selected.length > ids.length) setConnectionMessage(`仅检测了前 ${ids.length} 个模型`)
    })
  }

  function discover() {
    setModelMessage(undefined)
    startDiscovery(async () => {
      const result = await discoverProviderModelsAction({ source: 'connection', ...connection() })
      if (result.error) {
        setModelMessage({
          error: true,
          text: [result.error, ...Object.values(result.fieldErrors ?? {}).flat()]
            .filter((item, index, values) => values.indexOf(item) === index)
            .join('：'),
        })
        return
      }
      mergeModels(
        (result.models ?? []).map((model) => model.id),
        { listed: true },
      )
      setTests(new Map())
      setDiscovered(true)
    })
  }

  function testSelected() {
    const ids = selected.slice(0, MODEL_TEST_LIMIT)
    setModelMessage(undefined)
    startTesting(async () => {
      const result = await testProviderModelsAction({
        connection: { source: 'connection', ...connection() },
        supplierModelIds: ids,
      })
      if (result.error || !result.results) {
        setModelMessage({ error: true, text: result.error ?? '模型测试暂时不可用，请重试。' })
        return
      }
      const results = result.results
      setTests((current) => {
        const next = new Map(current)
        for (const item of results) next.set(item.supplierModelId, item)
        return next
      })
      const failed = results.filter((item) => item.status === 'failed').length
      setModelMessage({
        error: false,
        text: [
          `${results.length - failed} 个可用`,
          failed ? `${failed} 个失败` : null,
          selected.length > ids.length ? `仅测试了前 ${ids.length} 个` : null,
        ]
          .filter(Boolean)
          .join('，'),
      })
    })
  }

  function select(ids: string[], on: boolean) {
    setSelected((current) =>
      on ? [...new Set([...current, ...ids])] : current.filter((id) => !ids.includes(id)),
    )
  }

  function save() {
    setConfirming(false)
    const key = apiKey.trim()
    const common = {
      displayName: name.trim(),
      protocol,
      baseUrl: baseUrl.trim(),
      allowedEnvironments: environments,
      maxConcurrentCalls: Number(maxConcurrentCalls),
    }
    run(
      () =>
        provider
          ? updateModelServiceAction({
              ...common,
              providerVersionId: provider.id,
              ...(key ? { apiKey: key } : {}),
              addSupplierModelIds: additions,
              removeModelVersionIds: removals.map((model) => model.modelVersionId),
            })
          : createModelServiceAction({
              ...common,
              ...(subscription ? { subscriptionVendor: choice } : {}),
              apiKey: key,
              supplierModelIds: selected,
            }),
      () => onOpenChange(false),
    )
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canWrite || pending) return
    if ((connectionChanged && !verified) || removals.length) setConfirming(true)
    else save()
  }

  const unverified = connectionChanged && !verified
  const checkFailed = subscription
    ? bridgeCheck?.status === 'failed'
    : protocolResults.length > 0 && !verified
  const busy = checking || checkingEach || discovering || testing

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="min-h-0 overflow-hidden data-[side=right]:w-full sm:max-w-3xl">
        <form className="flex min-h-0 flex-1 flex-col" onSubmit={submit}>
          <SheetHeader>
            <SheetTitle>
              {provider ? (canWrite ? '编辑模型供应商' : '查看模型供应商') : '接入模型供应商'}
            </SheetTitle>
            <SheetDescription className="sr-only">接入或编辑模型供应商</SheetDescription>
          </SheetHeader>
          <fieldset
            disabled={pending || !canWrite}
            className="grid min-h-0 min-w-0 flex-1 content-start gap-5 overflow-y-auto p-4"
          >
            <Row label="接入方式">
              <Tabs
                value={subscription ? 'subscription' : 'api'}
                onValueChange={(value) => {
                  if (value === 'subscription' && !subscription) choose('codex')
                  if (value === 'api' && subscription) choose(lastApiChoice)
                }}
              >
                <TabsList
                  variant="line"
                  motion="slide"
                  aria-label="接入方式"
                  className="gap-4 px-0"
                >
                  <TabsTrigger value="api" disabled={editing && subscription}>
                    API
                  </TabsTrigger>
                  <TabsTrigger value="subscription" disabled={editing && !subscription}>
                    订阅
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            </Row>

            <Row label="名称" htmlFor="model-service-name">
              <Input
                id="model-service-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="例如 My Relay"
                required
              />
            </Row>

            {subscription ? (
              <Row label="厂商" tall>
                <ChoiceBar
                  label="厂商"
                  value={choice}
                  onChange={(value) => choose(value as ConnectionChoice)}
                  items={subscriptionChoices.map((vendor) => ({
                    value: vendor,
                    label: subscriptionVendors[vendor].name,
                    icon: <SubscriptionVendorLogo vendor={vendor} size={16} />,
                    disabled: editing && vendor !== choice,
                  }))}
                />
              </Row>
            ) : null}

            <Row label="服务地址" htmlFor="model-service-base-url" tall={!subscription}>
              {subscription ? null : (
                <ChoiceBar
                  label="协议"
                  value={choice}
                  onChange={(value) => choose(value as ConnectionChoice)}
                  items={apiChoices.map((item) => {
                    const result = protocolResults.filter((entry) => entry.protocol === item.value)
                    return {
                      ...item,
                      dot: result.length ? (
                        <BadgeDot
                          tone={
                            result.some((entry) => entry.status === 'passed')
                              ? 'success'
                              : 'destructive'
                          }
                        />
                      ) : undefined,
                    }
                  })}
                />
              )}
              <Input
                id="model-service-base-url"
                type="url"
                value={baseUrl}
                onChange={(event) => {
                  setBaseUrl(event.target.value)
                  connectionEdited()
                }}
                placeholder="https://…/v1"
                required
              />
              {subscription ? (
                <div>
                  <LoadingButton
                    type="button"
                    variant="outline"
                    loading={checking}
                    loadingLabel="检测中…"
                    disabled={busy && !checking}
                    onClick={checkConnection}
                  >
                    检测连接
                  </LoadingButton>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <LoadingButton
                    type="button"
                    variant="outline"
                    loading={checking}
                    loadingLabel="检测中…"
                    disabled={busy && !checking}
                    onClick={checkConnection}
                  >
                    检测协议
                  </LoadingButton>
                  <Input
                    value={trialModel}
                    onChange={(event) => setTrialModel(event.target.value)}
                    placeholder="试用的模型 · 留空则从供应商的模型列表中挑选"
                    aria-label="试用的模型"
                    autoComplete="off"
                    className="min-w-48 flex-1 font-mono"
                  />
                  <LoadingButton
                    type="button"
                    variant="outline"
                    loading={checkingEach}
                    loadingLabel="检测中…"
                    disabled={busy && !checkingEach}
                    title="用下方已选的每个模型检测每种协议，查看各模型支持的协议（最多 10 个模型，分批并发）"
                    onClick={checkEachSelected}
                  >
                    逐个检测已选模型
                  </LoadingButton>
                </div>
              )}
              {connectionMessage ? (
                <p className="text-sm text-warning" aria-live="polite">
                  {connectionMessage}
                </p>
              ) : null}
              {subscription && bridgeCheck ? (
                <ModelServiceCheckResult result={bridgeCheck} />
              ) : null}
              {!subscription && protocolResults.length ? (
                <ProtocolResults results={protocolResults} />
              ) : null}
            </Row>

            <Row label={keyLabel} htmlFor="model-service-key">
              <div className="flex gap-2">
                <Input
                  id="model-service-key"
                  type={showKey ? 'text' : 'password'}
                  value={apiKey}
                  onChange={(event) => {
                    setApiKey(event.target.value)
                    connectionEdited()
                  }}
                  placeholder={
                    provider
                      ? `留空保留现有${keyLabel} ····${provider.apiKeyHint}`
                      : `粘贴${keyLabel}`
                  }
                  autoComplete="new-password"
                  required={!provider}
                  className="min-w-0 flex-1"
                />
                <Button
                  type="button"
                  variant="ghost"
                  aria-pressed={showKey}
                  onClick={() => setShowKey((value) => !value)}
                >
                  {showKey ? '隐藏' : '显示'}
                </Button>
              </div>
            </Row>

            <Row label="模型" htmlFor={subscription ? undefined : 'model-service-models'}>
              {models.length ? (
                <div className="grid gap-2">
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() =>
                        select(
                          models.map((model) => model.id),
                          true,
                        )
                      }
                    >
                      全选
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() =>
                        select(
                          models.map((model) => model.id),
                          false,
                        )
                      }
                    >
                      全不选
                    </Button>
                    <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                      已选 {selected.length} / {models.length}
                    </span>
                  </div>
                  <fieldset className="flex max-h-56 min-w-0 flex-wrap gap-1.5 overflow-y-auto">
                    <legend className="sr-only">可选模型</legend>
                    {models.map((model) => (
                      <ModelChip
                        key={model.id}
                        model={model}
                        selected={selected.includes(model.id)}
                        test={tests.get(model.id)}
                        onToggle={() => select([model.id], !selected.includes(model.id))}
                      />
                    ))}
                  </fieldset>
                </div>
              ) : null}
              <div className="flex flex-wrap gap-2">
                {subscription ? null : (
                  <Input
                    id="model-service-models"
                    value={modelDraft}
                    onChange={(event) => setModelDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                      event.preventDefault()
                      addTypedModels()
                    }}
                    onBlur={addTypedModels}
                    placeholder="模型 ID，逗号分隔"
                    autoComplete="off"
                    className="min-w-48 flex-1 font-mono"
                  />
                )}
                <Button type="button" variant="outline" disabled={busy} onClick={discover}>
                  {discovering ? (
                    <Loader2 aria-hidden="true" data-icon="inline-start" className="animate-spin" />
                  ) : (
                    <RefreshCw aria-hidden="true" data-icon="inline-start" />
                  )}
                  {discovered ? '重新获取模型' : '获取模型'}
                </Button>
                <LoadingButton
                  type="button"
                  variant="outline"
                  loading={testing}
                  loadingLabel="测试中…"
                  disabled={!selected.length || (busy && !testing)}
                  onClick={testSelected}
                >
                  <FlaskConical aria-hidden="true" data-icon="inline-start" />
                  测试模型
                </LoadingButton>
              </div>
              {modelMessage ? (
                <p
                  className={cn(
                    'text-sm',
                    modelMessage.error ? 'text-destructive' : 'text-muted-foreground',
                  )}
                  aria-live="polite"
                >
                  {modelMessage.text}
                </p>
              ) : null}
            </Row>

            <Row label="最大并发" htmlFor="model-service-concurrency">
              <Input
                id="model-service-concurrency"
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_PROVIDER_CONCURRENT_CALLS}
                step={1}
                value={maxConcurrentCalls}
                onChange={(event) => setMaxConcurrentCalls(event.target.value)}
                required
                className="w-24 tabular-nums"
              />
            </Row>

            <Row label="可用环境">
              <div className="flex min-h-8 flex-wrap items-center gap-x-5 gap-y-2">
                {environmentOptions.map((option) => (
                  <span key={option.value} className="inline-flex items-center gap-2">
                    <Checkbox
                      id={`model-service-environment-${option.value}`}
                      checked={environments.includes(option.value)}
                      onCheckedChange={(checked) =>
                        setEnvironments((current) =>
                          checked === true
                            ? [...new Set([...current, option.value])]
                            : current.filter((item) => item !== option.value),
                        )
                      }
                    />
                    <label
                      htmlFor={`model-service-environment-${option.value}`}
                      className="text-sm leading-none"
                    >
                      {option.label}
                    </label>
                  </span>
                ))}
              </div>
            </Row>
          </fieldset>
          {canWrite ? (
            <SheetFooter className="shrink-0 flex-row justify-end border-t p-4">
              <Button
                type="submit"
                disabled={pending || busy || !selected.length || !environments.length}
              >
                {pending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
                {pending ? '正在保存…' : '保存'}
              </Button>
            </SheetFooter>
          ) : null}
        </form>
      </SheetContent>
      <ModelServiceSaveConfirmation
        open={confirming}
        unverified={unverified}
        checkFailed={checkFailed}
        removedCount={removals.length}
        onCancel={() => setConfirming(false)}
        onConfirm={save}
      />
    </Sheet>
  )
}

export function ModelServiceSaveConfirmation({
  open,
  unverified,
  checkFailed,
  removedCount,
  onCancel,
  onConfirm,
}: {
  open: boolean
  unverified: boolean
  checkFailed: boolean
  removedCount: number
  onCancel: () => void
  onConfirm: () => void
}) {
  const title = unverified
    ? checkFailed
      ? '连接检测未通过，仍要保存？'
      : '尚未检测连接，仍要保存？'
    : `移除 ${removedCount} 个模型？`
  return (
    <AlertDialog
      open={open}
      onOpenChange={(value) => {
        if (!value) onCancel()
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>
            {[
              unverified && removedCount ? `同时移除 ${removedCount} 个模型。` : null,
              removedCount
                ? '移除的模型不再供新对话和新任务选择；已创建任务和历史调用保留。'
                : null,
              unverified && !removedCount ? '保存后仍可在列表中检查连接。' : null,
            ]
              .filter(Boolean)
              .join('')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel render={<Button variant="outline" />}>返回修改</AlertDialogCancel>
          <Button variant={removedCount ? 'destructive' : 'default'} onClick={onConfirm}>
            仍然保存
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
