'use client'

import {
  ArrowUp,
  CircleAlert,
  Code2,
  History,
  Info,
  MessageSquare,
  Plus,
  Search,
  Trash2,
  UserRound,
} from 'lucide-react'
import { useRouter, useSearchParams } from 'next/navigation'
import { useState, useTransition } from 'react'
import { toast } from 'sonner'
import {
  type AgentCopyActionState,
  listAgentCopyHistoryAction,
  restoreAgentCopyAction,
  saveAgentCopyAction,
} from '@/app/dashboard/(protected)/settings/agent/copy-actions'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { LoadingButton } from '@/components/ui/loading-button'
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
  SheetTrigger,
} from '@/components/ui/sheet'
import { SlidingHighlight } from '@/components/ui/sliding-highlight'
import {
  Table,
  TableBody,
  TableCell,
  TableDetail,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { formatExactDateTime } from '@/lib/format'
import { cn } from '@/lib/utils'
import {
  type CopyDiffEntry,
  type CopyPathLabelContext,
  copyDiffEntries,
  copyPathLabel,
  pruneCopyOverrides,
} from '@/modules/content/generation/agent-copy-diff'
import type {
  AgentCopyDocument,
  AgentCopyFactDto,
  AgentCopyPromptOperationDto,
  AgentCopyRequirementGroupDto,
  AgentCopyScopeDto,
  AgentCopyVersionSummary,
  AgentCopyWorkbenchDto,
} from '@/modules/content/generation/agent-copy-service'
import { alternativeFollowUpText } from '@/modules/content/generation/alternative-wording'
import type { AgentIdentityCopy } from '@/modules/content/generation/content-operations-definition'
import {
  promptTemplateSegments,
  undeclaredTemplateVariables,
} from '@/modules/content/generation/prompt-template-preview'

type HistoryItem = AgentCopyVersionSummary & { content: Record<string, unknown> }
type PromptTemplates = Record<string, { taskPromptTemplate: string; repairPromptTemplate: string }>
type FieldErrors = Record<string, string[]>

function displayListItem(item: unknown): string {
  if (item === null || typeof item !== 'object') return String(item)
  return JSON.stringify(item)
}

function displayValue(value: unknown): string {
  if (value === undefined || value === null) return '默认值'
  if (typeof value === 'boolean') return value ? '开启' : '关闭'
  if (Array.isArray(value)) {
    if (value.length === 0) return '无'
    return value.map((item, index) => `${index + 1}. ${displayListItem(item)}`).join('\n')
  }
  if (typeof value === 'object') return JSON.stringify(value, null, 2)
  return String(value)
}

function DiffList({
  entries,
  labelContext,
}: {
  entries: CopyDiffEntry[]
  labelContext?: CopyPathLabelContext
}) {
  if (!entries.length) return <p className="text-sm text-muted-foreground">两份内容相同。</p>
  return (
    <ul className="grid gap-3">
      {entries.map((entry) => (
        <li key={entry.path} className="rounded-lg border p-3">
          <p className="text-sm font-medium">{copyPathLabel(entry.path, labelContext)}</p>
          <p className="mt-2 text-xs text-muted-foreground">修改前</p>
          <p className="mt-1 max-h-48 overflow-y-auto rounded-md bg-muted px-3 py-2 text-sm whitespace-pre-wrap wrap-break-word">
            {displayValue(entry.before)}
          </p>
          <p className="mt-2 text-xs text-muted-foreground">修改后</p>
          <p className="mt-1 max-h-48 overflow-y-auto rounded-md bg-muted px-3 py-2 text-sm whitespace-pre-wrap wrap-break-word">
            {displayValue(entry.after)}
          </p>
        </li>
      ))}
    </ul>
  )
}

function IdentityForm({
  value,
  onChange,
  fieldErrors,
  disabled,
}: {
  value: AgentIdentityCopy
  onChange: (value: AgentIdentityCopy) => void
  fieldErrors: FieldErrors
  disabled: boolean
}) {
  const error = (path: string) => fieldErrors[`identity.${path}`]?.[0]
  const updateGuideline = (index: number, text: string) =>
    onChange({
      ...value,
      interactionGuidelines: value.interactionGuidelines.map((item, position) =>
        position === index ? text : item,
      ),
    })
  const moveUp = (index: number) => {
    const next = [...value.interactionGuidelines]
    const [item] = next.splice(index, 1)
    if (item !== undefined) next.splice(index - 1, 0, item)
    onChange({ ...value, interactionGuidelines: next })
  }
  return (
    <div className="grid gap-6">
      <Field>
        <FieldLabel htmlFor="agent-role-name">角色名称</FieldLabel>
        <Input
          id="agent-role-name"
          value={value.roleName}
          maxLength={120}
          disabled={disabled}
          aria-invalid={error('roleName') ? true : undefined}
          onChange={(event) => onChange({ ...value, roleName: event.target.value })}
        />
        <FieldError>{error('roleName')}</FieldError>
      </Field>
      <Field>
        <FieldLabel htmlFor="agent-business-goal">业务目标</FieldLabel>
        <Textarea
          id="agent-business-goal"
          value={value.businessGoal}
          rows={3}
          maxLength={2_000}
          disabled={disabled}
          aria-invalid={error('businessGoal') ? true : undefined}
          onChange={(event) => onChange({ ...value, businessGoal: event.target.value })}
        />
        <FieldError>{error('businessGoal')}</FieldError>
      </Field>
      <fieldset className="grid gap-3">
        <legend className="mb-2 text-sm font-medium">交互准则</legend>
        {value.interactionGuidelines.map((guideline, index) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: ordered free-text list without identity
            key={index}
            className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start"
          >
            <Field>
              <FieldLabel htmlFor={`agent-guideline-${index}`} className="sr-only">
                交互准则第 {index + 1} 条
              </FieldLabel>
              <Textarea
                id={`agent-guideline-${index}`}
                value={guideline}
                rows={2}
                maxLength={500}
                disabled={disabled}
                aria-invalid={error(`interactionGuidelines.${index}`) ? true : undefined}
                onChange={(event) => updateGuideline(index, event.target.value)}
              />
              <FieldError>{error(`interactionGuidelines.${index}`)}</FieldError>
            </Field>
            <div className="flex gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon-lg"
                disabled={disabled || index === 0}
                aria-label={`上移第 ${index + 1} 条`}
                onClick={() => moveUp(index)}
              >
                <ArrowUp />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-lg"
                disabled={disabled || value.interactionGuidelines.length <= 1}
                aria-label={`删除第 ${index + 1} 条`}
                onClick={() =>
                  onChange({
                    ...value,
                    interactionGuidelines: value.interactionGuidelines.filter(
                      (_item, position) => position !== index,
                    ),
                  })
                }
              >
                <Trash2 />
              </Button>
            </div>
          </div>
        ))}
        <FieldError>{error('interactionGuidelines')}</FieldError>
        <div>
          <Button
            type="button"
            variant="outline"
            size="default"
            disabled={disabled || value.interactionGuidelines.length >= 20}
            onClick={() =>
              onChange({ ...value, interactionGuidelines: [...value.interactionGuidelines, ''] })
            }
          >
            <Plus aria-hidden="true" data-icon="inline-start" />
            添加准则
          </Button>
        </div>
      </fieldset>
      <Field>
        <FieldLabel htmlFor="agent-system-fragment">身份说明</FieldLabel>
        <Textarea
          id="agent-system-fragment"
          value={value.systemPromptFragment}
          rows={4}
          maxLength={8_000}
          disabled={disabled}
          aria-invalid={error('systemPromptFragment') ? true : undefined}
          onChange={(event) => onChange({ ...value, systemPromptFragment: event.target.value })}
        />
        <FieldError>{error('systemPromptFragment')}</FieldError>
      </Field>
    </div>
  )
}

function PromptTemplateField({
  id,
  label,
  value,
  variables,
  error,
  disabled,
  onChange,
}: {
  id: string
  label: string
  value: string
  variables: string[]
  error?: string
  disabled: boolean
  onChange: (value: string) => void
}) {
  const undeclared = undeclaredTemplateVariables(value, variables)
  function insertVariable(variable: string) {
    const element = document.getElementById(id)
    const token = `{{${variable}}}`
    if (!(element instanceof HTMLTextAreaElement)) {
      onChange(`${value}${token}`)
      return
    }
    const start = element.selectionStart ?? value.length
    const end = element.selectionEnd ?? start
    onChange(`${value.slice(0, start)}${token}${value.slice(end)}`)
    requestAnimationFrame(() => {
      element.focus()
      element.setSelectionRange(start + token.length, start + token.length)
    })
  }
  return (
    <Field>
      <div className="flex flex-wrap items-center gap-2">
        <FieldLabel htmlFor={id} className="mr-auto">
          {label}
        </FieldLabel>
        <span className="text-sm text-muted-foreground">插入变量</span>
        {variables.map((variable) => (
          <Button
            key={variable}
            type="button"
            variant="outline"
            size="sm"
            className="font-mono"
            disabled={disabled}
            onClick={() => insertVariable(variable)}
          >
            {`{{${variable}}}`}
          </Button>
        ))}
      </div>
      <Textarea
        id={id}
        value={value}
        rows={label === '主模板' ? 12 : 5}
        maxLength={40_000}
        spellCheck={false}
        className="font-mono text-sm"
        disabled={disabled}
        aria-invalid={error || undeclared.length ? true : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      <FieldError>
        {undeclared.length ? `使用了不可用的变量：${undeclared.join('、')}` : error}
      </FieldError>
    </Field>
  )
}

function PromptPreview({
  template,
  variables,
  policy,
  samples,
}: {
  template: string
  variables: string[]
  policy: string
  samples: Record<string, string>
}) {
  return (
    <section aria-label="渲染预览" className="grid gap-2">
      <h3 className="text-sm font-medium">预览（示例数据）</h3>
      <div className="max-h-[32rem] overflow-y-auto rounded-lg bg-muted p-3 text-sm leading-6 whitespace-pre-wrap wrap-break-word">
        <p className="text-muted-foreground">{policy}</p>
        <p className="mt-3">
          {promptTemplateSegments(template, variables).map((segment, index) =>
            segment.kind === 'text' ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional
              <span key={index}>{segment.text}</span>
            ) : (
              <mark
                // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional
                key={index}
                title={`{{${segment.name}}}`}
                className={cn(
                  'rounded-sm px-1',
                  segment.allowed
                    ? 'bg-background font-medium text-foreground'
                    : 'bg-destructive/10 text-destructive',
                )}
              >
                {segment.allowed ? (samples[segment.name] ?? 'null') : `{{${segment.name}}} 不可用`}
              </mark>
            ),
          )}
        </p>
      </div>
    </section>
  )
}

function PromptTemplatesEditor({
  scope,
  operations,
  activeKey,
  onActiveChange,
  value,
  onChange,
  fieldErrors,
  disabled,
  preview,
}: {
  scope: string
  operations: AgentCopyPromptOperationDto[]
  activeKey: string | null
  onActiveChange: (key: string) => void
  value: PromptTemplates
  onChange: (value: PromptTemplates) => void
  fieldErrors: FieldErrors
  disabled: boolean
  preview: AgentCopyWorkbenchDto['promptPreview']
}) {
  const operation = operations.find((item) => item.key === activeKey) ?? operations[0]
  if (!operation) return <p className="text-sm text-muted-foreground">暂无可编辑的 Prompt 模板。</p>
  const templates = value[operation.key] ?? { taskPromptTemplate: '', repairPromptTemplate: '' }
  const update = (field: 'taskPromptTemplate' | 'repairPromptTemplate', text: string) =>
    onChange({ ...value, [operation.key]: { ...templates, [field]: text } })
  const errorFor = (field: string) => fieldErrors[`prompts.${operation.key}.${field}`]?.[0]
  return (
    <div className="grid gap-6">
      <Field orientation="horizontal" className="flex-wrap">
        <FieldLabel htmlFor="copy-prompt-operation">模板用途</FieldLabel>
        <Select
          items={operations.map((item) => ({ value: item.key, label: item.label }))}
          value={operation.key}
          onValueChange={(key) => {
            if (key) onActiveChange(key)
          }}
        >
          <SelectTrigger id="copy-prompt-operation" className="w-full sm:w-60">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {operations.map((item) => (
                <SelectItem key={item.key} value={item.key}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
      <div className="grid gap-6 xl:grid-cols-2">
        <div className="grid min-w-0 content-start gap-6">
          <PromptTemplateField
            id={`${scope}-${operation.key}-task`}
            label="主模板"
            value={templates.taskPromptTemplate}
            variables={operation.variables}
            error={errorFor('taskPromptTemplate')}
            disabled={disabled}
            onChange={(text) => update('taskPromptTemplate', text)}
          />
          <PromptTemplateField
            id={`${scope}-${operation.key}-repair`}
            label="修复模板"
            value={templates.repairPromptTemplate}
            variables={operation.repairVariables}
            error={errorFor('repairPromptTemplate')}
            disabled={disabled}
            onChange={(text) => update('repairPromptTemplate', text)}
          />
        </div>
        <PromptPreview
          template={templates.taskPromptTemplate}
          variables={operation.variables}
          policy={preview.policy}
          samples={preview.samples}
        />
      </div>
    </div>
  )
}

function TechnicalDetails({ technical }: { technical: AgentCopyWorkbenchDto['technical'] }) {
  return (
    <dl className="grid gap-4 text-sm">
      <div>
        <dt className="text-muted-foreground">代码定义版本</dt>
        <dd className="mt-1 font-mono">{technical.definitionVersion}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">安全策略</dt>
        <dd className="mt-1 font-mono">
          {technical.platformPolicyVersion} · {technical.domainPolicyVersion}
        </dd>
      </div>
      <div>
        <dt className="text-muted-foreground">能力与工具</dt>
        <dd className="mt-2 grid gap-2">
          {technical.intents.map((intent) => (
            <div key={intent.intentKey} className="rounded-lg border p-3">
              <p className="font-mono">{intent.intentKey}</p>
              <p className="mt-1 font-mono text-muted-foreground wrap-anywhere">
                {intent.toolKeys.join(' · ')}
              </p>
            </div>
          ))}
        </dd>
      </div>
    </dl>
  )
}

function HistorySheet({
  scope,
  open,
  onOpenChange,
  canWrite,
  disabled,
  onRestore,
  labelContext,
}: {
  scope: AgentCopyScopeDto
  open: boolean
  onOpenChange: (open: boolean) => void
  canWrite: boolean
  disabled: boolean
  onRestore: (version: HistoryItem) => void
  labelContext: CopyPathLabelContext
}) {
  const [items, setItems] = useState<HistoryItem[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [compare, setCompare] = useState<HistoryItem | null>(null)
  const [loading, startLoading] = useTransition()

  function load() {
    startLoading(async () => {
      const result = await listAgentCopyHistoryAction({ scope: scope.scope, page: 1 })
      if ('history' in result && result.history) {
        setItems(result.history.items)
        setError(null)
      } else {
        setError(('error' in result && result.error) || '读取版本历史失败')
      }
    })
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next)
        if (next) load()
      }}
    >
      <SheetTrigger disabled={disabled} render={<Button type="button" variant="outline" />}>
        <History data-icon="inline-start" />
        版本历史
      </SheetTrigger>
      <SheetContent className="min-h-0 overflow-hidden data-[side=right]:w-full sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{scope.label} · 版本历史</SheetTitle>
          <SheetDescription>恢复会生成一个新版本，只影响之后开始的需求。</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
          {error ? (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertDescription>
                {error}
                <Button type="button" variant="outline" size="sm" onClick={load} disabled={loading}>
                  重试
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}
          {loading && !items ? <p className="text-sm text-muted-foreground">读取中…</p> : null}
          {items && !items.length ? (
            <p className="text-sm text-muted-foreground">还没有保存过版本，当前使用默认配置。</p>
          ) : null}
          <ol className="grid gap-3">
            {items?.map((item) => {
              const isCurrent = item.id === scope.currentVersion?.id
              return (
                <li key={item.id} className="rounded-lg border p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-medium">v{item.version}</span>
                    {isCurrent ? (
                      <Badge variant="status">
                        <BadgeDot tone="success" />
                        <BadgeLabel>当前</BadgeLabel>
                      </Badge>
                    ) : null}
                    <span className="ml-auto text-sm text-muted-foreground tabular-nums">
                      {formatExactDateTime(item.createdAt)} · {item.createdBy}
                    </span>
                  </div>
                  <p className="mt-2 text-sm">
                    {item.changedPaths.length
                      ? item.changedPaths
                          .map((path) => copyPathLabel(path, labelContext))
                          .join('、')
                      : '恢复为默认配置'}
                  </p>
                  {isCurrent ? null : (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="default"
                        onClick={() => setCompare(item)}
                      >
                        与当前对比
                      </Button>
                      {canWrite ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="default"
                          onClick={() => onRestore(item)}
                        >
                          恢复为此版本
                        </Button>
                      ) : null}
                    </div>
                  )}
                </li>
              )
            })}
          </ol>
        </div>
        <Dialog open={compare !== null} onOpenChange={(next) => (next ? null : setCompare(null))}>
          <DialogContent className="sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>
                v{compare?.version} 与当前 v{scope.currentVersion?.version}
              </DialogTitle>
            </DialogHeader>
            <div className="max-h-[60vh] overflow-y-auto">
              <DiffList
                labelContext={labelContext}
                entries={compare ? copyDiffEntries(compare.content, scope.content) : []}
              />
            </div>
          </DialogContent>
        </Dialog>
      </SheetContent>
    </Sheet>
  )
}

type FactCopy = {
  displayName: string
  description: string
  suggestPrompt?: string
  range?: { min: number; max: number }
  candidates?: Record<string, { label: string; description: string; enabled: boolean }>
}
type FactCopies = Record<string, FactCopy>

const valueTypeLabels: Readonly<Record<string, string>> = {
  text: '文本',
  number: '数字',
  boolean: '是或否',
  enum: '单选',
  multi_enum: '多选',
  number_range: '数值范围',
  string_list: '文本列表',
  entity_ref_list: '词条列表',
  entity_ref: '已有词本',
  allocation: '题型分配',
}

const sourceLabels: Readonly<Record<string, string>> = {
  none: '用户直接给出',
  static_enum: '固定候选',
  llm_suggest: '模型建议',
}

function copyLabelContext(draft: AgentCopyDocument): CopyPathLabelContext {
  const facts = asRecord(draft.facts)
  const nameOf = (value: unknown) => {
    const name = asRecord(value).displayName
    return typeof name === 'string' ? name : ''
  }
  return {
    factNames: Object.fromEntries(
      Object.entries(facts).map(([key, value]) => [key, nameOf(value)]),
    ),
  }
}

function FactEditor({
  structure,
  value,
  factNames,
  followUp,
  onChange,
  fieldErrors,
  disabled,
}: {
  structure: AgentCopyFactDto
  value: FactCopy
  factNames: Readonly<Record<string, string>>
  /** Follow-up sentence this Fact's name is worded into, when its group can ask one. */
  followUp: string | null
  onChange: (value: FactCopy) => void
  fieldErrors: FieldErrors
  disabled: boolean
}) {
  const base = `facts.${structure.factId}`
  const error = (path: string) => fieldErrors[`${base}.${path}`]?.[0]
  const id = (field: string) => `fact-${structure.factId}-${field}`
  const limits = structure.rangeLimits
  const range = value.range
  return (
    <div className="grid gap-5">
      <Field>
        <FieldLabel htmlFor={id('name')}>名称</FieldLabel>
        <Input
          id={id('name')}
          value={value.displayName}
          maxLength={120}
          disabled={disabled}
          aria-invalid={error('displayName') ? true : undefined}
          onChange={(event) => onChange({ ...value, displayName: event.target.value })}
        />
        {followUp ? <FieldDescription>也用于追问：{followUp}</FieldDescription> : null}
        <FieldError>{error('displayName')}</FieldError>
      </Field>
      <Field>
        <FieldLabel htmlFor={id('description')}>说明</FieldLabel>
        <Textarea
          id={id('description')}
          value={value.description}
          rows={2}
          maxLength={1_000}
          disabled={disabled}
          aria-invalid={error('description') ? true : undefined}
          onChange={(event) => onChange({ ...value, description: event.target.value })}
        />
        <FieldError>{error('description')}</FieldError>
      </Field>
      {value.suggestPrompt !== undefined ? (
        <Field>
          <FieldLabel htmlFor={id('suggest')}>建议提示语</FieldLabel>
          <Textarea
            id={id('suggest')}
            value={value.suggestPrompt}
            rows={2}
            maxLength={2_000}
            disabled={disabled}
            aria-invalid={error('suggestPrompt') ? true : undefined}
            onChange={(event) => onChange({ ...value, suggestPrompt: event.target.value })}
          />
          <FieldError>{error('suggestPrompt')}</FieldError>
        </Field>
      ) : null}
      {range && limits ? (
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">取值范围</legend>
          <div className="flex flex-wrap items-center gap-2">
            <FieldLabel htmlFor={id('min')} className="sr-only">
              最小值
            </FieldLabel>
            <Input
              id={id('min')}
              type="number"
              className="w-28"
              value={range.min}
              min={limits.min}
              max={limits.max}
              step={limits.integer ? 1 : 'any'}
              disabled={disabled}
              aria-invalid={error('range') ? true : undefined}
              onChange={(event) =>
                onChange({ ...value, range: { ...range, min: Number(event.target.value) } })
              }
            />
            <span className="text-sm text-muted-foreground">至</span>
            <FieldLabel htmlFor={id('max')} className="sr-only">
              最大值
            </FieldLabel>
            <Input
              id={id('max')}
              type="number"
              className="w-28"
              value={range.max}
              min={limits.min}
              max={limits.max}
              step={limits.integer ? 1 : 'any'}
              disabled={disabled}
              aria-invalid={error('range') ? true : undefined}
              onChange={(event) =>
                onChange({ ...value, range: { ...range, max: Number(event.target.value) } })
              }
            />
          </div>
          <p className="text-sm text-muted-foreground">
            允许范围 {limits.min}–{limits.max}
          </p>
          <FieldError>{error('range')}</FieldError>
        </fieldset>
      ) : null}
      {value.candidates && structure.candidateValues ? (
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">候选项</legend>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-16">启用</TableHead>
                  <TableHead className="w-32">取值</TableHead>
                  <TableHead>展示名</TableHead>
                  <TableHead>说明</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {structure.candidateValues.map((candidateValue) => {
                  const candidate = value.candidates?.[candidateValue] ?? {
                    label: candidateValue,
                    description: '',
                    enabled: true,
                  }
                  const updateCandidate = (patch: Partial<typeof candidate>) =>
                    onChange({
                      ...value,
                      candidates: {
                        ...value.candidates,
                        [candidateValue]: { ...candidate, ...patch },
                      },
                    })
                  return (
                    <TableRow key={candidateValue}>
                      <TableCell>
                        <Checkbox
                          aria-label={`启用候选 ${candidateValue}`}
                          checked={candidate.enabled}
                          disabled={disabled}
                          onCheckedChange={(checked) =>
                            updateCandidate({ enabled: checked === true })
                          }
                        />
                      </TableCell>
                      <TableCell className="font-mono">{candidateValue}</TableCell>
                      <TableCell>
                        <Input
                          aria-label={`候选 ${candidateValue} 展示名`}
                          value={candidate.label}
                          maxLength={120}
                          disabled={disabled}
                          onChange={(event) => updateCandidate({ label: event.target.value })}
                        />
                      </TableCell>
                      <TableCell>
                        <Input
                          aria-label={`候选 ${candidateValue} 说明`}
                          value={candidate.description}
                          maxLength={500}
                          disabled={disabled}
                          onChange={(event) => updateCandidate({ description: event.target.value })}
                        />
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
          <p className="text-sm text-muted-foreground">
            取值由系统使用，不能修改；至少保留 2 个启用的候选。
          </p>
          <FieldError>{error('candidates')}</FieldError>
        </fieldset>
      ) : null}
      <details className="rounded-lg border px-3 py-2 text-sm">
        <summary className="min-h-8 cursor-pointer content-center text-muted-foreground">
          技术详情
        </summary>
        <dl className="mt-2 grid gap-2 sm:grid-cols-2">
          <div>
            <dt className="text-muted-foreground">标识</dt>
            <dd className="font-mono">{structure.factId}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">在这些问题之后提问</dt>
            <dd>
              {structure.askAfter.length
                ? structure.askAfter.map((factId) => factNames[factId] ?? factId).join('、')
                : '无'}
            </dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-muted-foreground">使用方</dt>
            <dd className="font-mono wrap-anywhere">{structure.consumers.join(' · ')}</dd>
          </div>
        </dl>
      </details>
    </div>
  )
}

function FactRows({
  open,
  onToggle,
  fact,
  structure,
  placement,
  hasIssue,
  readOnly,
  children,
}: {
  open: boolean
  onToggle: () => void
  fact: FactCopy
  structure: AgentCopyFactDto
  placement: FactPlacement
  hasIssue: boolean
  readOnly: boolean
  children: React.ReactNode
}) {
  const panelId = `fact-${structure.factId}-panel`
  return (
    <>
      <TableRow data-state={open ? 'selected' : undefined}>
        <TableCell className="min-w-56 whitespace-normal">
          <span className="font-medium">{fact.displayName}</span>{' '}
          <span className="font-mono text-xs text-muted-foreground">{structure.factId}</span>
          <span className="block text-sm text-muted-foreground">{fact.description}</span>
        </TableCell>
        <TableCell className="min-w-40 text-sm whitespace-normal">
          {placement.step ? `${placement.step}. ` : ''}
          {placement.label}
          <span className="block text-xs text-muted-foreground">{placement.detail}</span>
        </TableCell>
        <TableCell className="text-sm">
          {valueTypeLabels[structure.valueType] ?? structure.valueType}
        </TableCell>
        <TableCell className="text-sm">{sourceLabels[structure.source]}</TableCell>
        <TableCell>
          {hasIssue ? (
            <Badge variant="status">
              <BadgeDot tone="warning" />
              <BadgeLabel>需要处理</BadgeLabel>
            </Badge>
          ) : null}
        </TableCell>
        <TableCell className="text-right">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            onClick={onToggle}
          >
            {open ? '收起' : readOnly ? '查看' : '编辑'}
            <span className="sr-only">{fact.displayName}</span>
          </Button>
        </TableCell>
      </TableRow>
      {open ? (
        <TableRow>
          <TableCell colSpan={6} id={panelId} className="bg-muted/40 p-4 whitespace-normal">
            <TableDetail>{children}</TableDetail>
          </TableCell>
        </TableRow>
      ) : null}
    </>
  )
}

const scopeLabels: Readonly<Record<AgentCopyFactDto['scope'], string>> = {
  scheme: '方案级',
  purpose: '每个用途',
}

const UNGROUPED = 'ungrouped'

type FactPlacement = {
  /** Ask order of the group, or null for Facts recorded only when mentioned. */
  step: number | null
  groupId: string
  label: string
  detail: string
}

/** Facts in the order the assistant asks them, each with the group it is asked in. */
function factsInAskOrder(
  structure: NonNullable<AgentCopyScopeDto['clarification']>,
): Array<{ fact: AgentCopyFactDto; placement: FactPlacement }> {
  const factsById = new Map(structure.facts.map((fact) => [fact.factId, fact]))
  const placed = new Set<string>()
  const rows = structure.groups.flatMap((group, index) =>
    group.factIds.flatMap((factId) => {
      const fact = factsById.get(factId)
      if (!fact || placed.has(factId)) return []
      placed.add(factId)
      const alternative = group.alternatives?.find((item) => item.factIds.includes(factId))
      const detail = [
        scopeLabels[group.scope],
        alternative ? '二选一' : null,
        alternative && alternative.alternativeId === group.defaultAlternativeId ? '默认路径' : null,
      ]
        .filter(Boolean)
        .join(' · ')
      return [
        {
          fact,
          placement: { step: index + 1, groupId: group.groupId, label: group.label, detail },
        },
      ]
    }),
  )
  const ungrouped = structure.facts
    .filter((fact) => !placed.has(fact.factId))
    .map((fact) => ({
      fact,
      placement: {
        step: null,
        groupId: UNGROUPED,
        label: '对话中提到才记录',
        detail: `${scopeLabels[fact.scope]} · 不主动追问`,
      },
    }))
  return [...rows, ...ungrouped]
}

/** One-of groups without a default path ask a follow-up worded from their Facts' names. */
export function clarificationFollowUp(
  factId: string,
  groups: readonly AgentCopyRequirementGroupDto[],
  factNames: Readonly<Record<string, string>>,
): string | null {
  const group = groups.find(
    (item) => item.alternatives && !item.defaultAlternativeId && item.factIds.includes(factId),
  )
  if (!group?.alternatives) return null
  return alternativeFollowUpText({ alternatives: group.alternatives }, (id) => factNames[id] || id)
}

function ClarificationEditor({
  structure,
  facts,
  onFactsChange,
  fieldErrors,
  disabled,
  issuePaths,
}: {
  structure: NonNullable<AgentCopyScopeDto['clarification']>
  facts: FactCopies
  onFactsChange: (value: FactCopies) => void
  fieldErrors: FieldErrors
  disabled: boolean
  issuePaths: ReadonlySet<string>
}) {
  const [openFactId, setOpenFactId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [groupFilter, setGroupFilter] = useState('all')
  const factNames = Object.fromEntries(
    Object.entries(facts).map(([factId, fact]) => [factId, fact.displayName]),
  )
  const factHasIssue = (factId: string) =>
    [...issuePaths, ...Object.keys(fieldErrors)].some((path) => path.startsWith(`facts.${factId}.`))
  const ordered = factsInAskOrder(structure)
  const filters = [
    { value: 'all', label: '全部' },
    ...structure.groups.map((group) => ({ value: group.groupId, label: group.label })),
    ...(ordered.some((row) => row.placement.groupId === UNGROUPED)
      ? [{ value: UNGROUPED, label: '对话中提到才记录' }]
      : []),
  ]
  const needle = query.trim().toLowerCase()
  const rows = ordered.filter(({ fact, placement }) => {
    if (groupFilter !== 'all' && placement.groupId !== groupFilter) return false
    if (!needle) return true
    const copy = facts[fact.factId]
    return [copy?.displayName, fact.factId, copy?.description, placement.label].some((text) =>
      text?.toLowerCase().includes(needle),
    )
  })
  return (
    <Tabs
      value={groupFilter}
      onValueChange={setGroupFilter}
      render={<section aria-labelledby="clarification-facts-title" />}
      className="min-w-0 gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="clarification-facts-title" className="text-sm font-medium">
          澄清问题
        </h3>
        <InputGroup className="w-full md:w-64">
          <InputGroupAddon align="inline-start">
            <Search />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索名称、标识或问题组"
            aria-label="搜索澄清问题"
          />
        </InputGroup>
      </div>
      <div className="min-w-0 overflow-x-auto overscroll-x-contain scrollbar-none [&::-webkit-scrollbar]:hidden">
        <TabsList variant="line" motion="slide" aria-label="澄清问题分组" className="gap-4 px-0">
          {filters.map((item) => (
            <TabsTrigger key={item.value} value={item.value}>
              {item.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      <TabsContent
        value={groupFilter}
        motion="slide"
        className="min-w-0 overflow-x-auto rounded-lg border"
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>名称</TableHead>
              <TableHead>所属问题</TableHead>
              <TableHead className="w-28">类型</TableHead>
              <TableHead className="w-32">候选来源</TableHead>
              <TableHead className="w-28">状态</TableHead>
              <TableHead className="w-24 text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!rows.length ? (
              <TableRow>
                <TableCell colSpan={6} className="h-32 text-center text-muted-foreground">
                  {structure.facts.length ? '没有匹配的问题。' : '暂无澄清问题。'}
                </TableCell>
              </TableRow>
            ) : null}
            {rows.map(({ fact: factStructure, placement }) => {
              const fact = facts[factStructure.factId]
              if (!fact) return null
              const open = openFactId === factStructure.factId
              return (
                <FactRows
                  key={factStructure.factId}
                  open={open}
                  onToggle={() => setOpenFactId(open ? null : factStructure.factId)}
                  fact={fact}
                  structure={factStructure}
                  placement={placement}
                  hasIssue={factHasIssue(factStructure.factId)}
                  readOnly={disabled}
                >
                  <FactEditor
                    structure={factStructure}
                    value={fact}
                    factNames={factNames}
                    followUp={clarificationFollowUp(
                      factStructure.factId,
                      structure.groups,
                      factNames,
                    )}
                    onChange={(next) => onFactsChange({ ...facts, [factStructure.factId]: next })}
                    fieldErrors={fieldErrors}
                    disabled={disabled}
                  />
                </FactRows>
              )
            })}
          </TableBody>
        </Table>
      </TabsContent>
    </Tabs>
  )
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

const copySections = {
  identity: { label: '身份文案', icon: UserRound },
  clarification: { label: '澄清问题', icon: MessageSquare },
  prompts: { label: 'Prompt 模板', icon: Code2 },
} as const

type CopySection = keyof typeof copySections

function sectionsForScope(scope: AgentCopyScopeDto): CopySection[] {
  return [
    ...('identity' in scope.effective ? ['identity' as const] : []),
    ...(scope.clarification ? ['clarification' as const] : []),
    'prompts',
  ]
}

export function AgentCopyWorkbench({ data }: { data: AgentCopyWorkbenchDto }) {
  const router = useRouter()
  const params = useSearchParams()
  const [drafts, setDrafts] = useState<Record<string, AgentCopyDocument>>({})
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [restoreTarget, setRestoreTarget] = useState<HistoryItem | null>(null)
  const [pending, startTransition] = useTransition()

  const scope =
    data.scopes.find((candidate) => candidate.scope === params.get('scope')) ?? data.scopes[0]
  if (!scope) return null
  const availableSections = sectionsForScope(scope)
  const requestedSection = params.get('section')
  const section =
    availableSections.find((key) => key === requestedSection) ?? availableSections[0] ?? 'prompts'
  const draft = drafts[scope.scope] ?? scope.effective
  const changes = copyDiffEntries(scope.effective, draft)
  const updateSection = (section: string, value: unknown) =>
    setDrafts((current) => ({ ...current, [scope.scope]: { ...draft, [section]: value } }))
  const dirtyScopes = new Set(
    data.scopes
      .filter(
        (candidate) =>
          copyDiffEntries(candidate.effective, drafts[candidate.scope] ?? candidate.effective)
            .length > 0,
      )
      .map((candidate) => candidate.scope),
  )

  function navigate(nextScope: string, nextSection: CopySection, operation?: string) {
    const query = new URLSearchParams(params.toString())
    query.set('scope', nextScope)
    query.set('section', nextSection)
    if (operation) query.set('operation', operation)
    else query.delete('operation')
    // All scopes are loaded; keep local drafts while syncing the navigation URL.
    window.history.replaceState(null, '', `/dashboard/settings/agent?${query}`)
    if (nextScope !== scope?.scope) setFieldErrors({})
  }

  function resetDraft(scopeKey: string) {
    setDrafts((currentDrafts) => {
      const next = { ...currentDrafts }
      delete next[scopeKey]
      return next
    })
  }

  function handleResult(result: AgentCopyActionState, onSuccess: () => void) {
    if (result.error) {
      setFieldErrors(result.fieldErrors ?? {})
      toast.error(result.error)
      return
    }
    setFieldErrors({})
    if (scope) resetDraft(scope.scope)
    onSuccess()
    toast.success(result.success ?? '已保存')
    router.refresh()
  }

  function save() {
    if (!scope) return
    startTransition(async () => {
      const result = await saveAgentCopyAction({
        scope: scope.scope,
        expectedCurrentVersionId: scope.currentVersion?.id ?? null,
        content: pruneCopyOverrides(draft, scope.defaults),
      })
      handleResult(result, () => setConfirmOpen(false))
    })
  }

  function restore() {
    if (!scope || !restoreTarget) return
    startTransition(async () => {
      const result = await restoreAgentCopyAction({
        scope: scope.scope,
        versionId: restoreTarget.id,
        expectedCurrentVersionId: scope.currentVersion?.id ?? null,
      })
      handleResult(result, () => {
        setRestoreTarget(null)
        setHistoryOpen(false)
      })
    })
  }

  const current = scope.currentVersion
  const disabled = !data.canWrite || pending
  const labelContext = copyLabelContext(draft)

  return (
    <div
      data-slot="admin-page"
      data-layout="workspace"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card"
    >
      <h1 className="sr-only">助手配置</h1>
      <div className="flex min-h-0 flex-1 flex-col lg:grid lg:grid-cols-[15rem_minmax(0,1fr)]">
        <nav
          aria-label="配置导航"
          className="relative isolate max-h-40 shrink-0 space-y-4 overflow-y-auto border-b bg-card p-3 lg:max-h-none lg:space-y-6 lg:border-r lg:border-b-0"
        >
          <SlidingHighlight className="rounded-lg" />
          {data.scopes.map((candidate) => (
            <div key={candidate.scope}>
              <div className="mb-2 flex flex-wrap items-center gap-2 px-3 text-xs text-muted-foreground">
                <span>{candidate.label}</span>
                {dirtyScopes.has(candidate.scope) ? (
                  <Badge variant="status">
                    <BadgeDot tone="warning" />
                    <BadgeLabel>未保存</BadgeLabel>
                  </Badge>
                ) : null}
                {candidate.issues.length ? (
                  <Badge variant="status">
                    <BadgeDot tone="warning" />
                    <BadgeLabel>{candidate.issues.length} 处需处理</BadgeLabel>
                  </Badge>
                ) : null}
              </div>
              <div className="flex flex-wrap gap-1 lg:grid">
                {sectionsForScope(candidate).map((key) => {
                  const item = copySections[key]
                  const Icon = item.icon
                  const active = candidate.scope === scope.scope && key === section
                  return (
                    <button
                      key={key}
                      type="button"
                      data-highlight-item=""
                      aria-current={active ? 'page' : undefined}
                      disabled={pending}
                      className={cn(
                        'flex min-h-11 items-center gap-2 rounded-lg px-3 text-left text-sm outline-none transition-colors duration-100 hover:text-accent-muted-foreground active:bg-accent-muted active:text-accent-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none',
                        active && 'bg-accent-muted font-medium text-accent-muted-foreground',
                      )}
                      onClick={() => navigate(candidate.scope, key)}
                    >
                      <Icon aria-hidden="true" className="size-4 shrink-0" />
                      {item.label}
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
        </nav>
        <section
          aria-labelledby="agent-copy-section-title"
          className="flex min-h-0 min-w-0 flex-1 flex-col"
        >
          <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b bg-card px-[16px] py-[12px]">
            <div className="min-w-0">
              <h2 id="agent-copy-section-title" className="sr-only">
                {copySections[section].label}
              </h2>
              <p className="text-sm text-muted-foreground wrap-anywhere tabular-nums">
                {scope.label} ·{' '}
                {current
                  ? `当前 v${current.version} · ${formatExactDateTime(current.createdAt)} · ${current.createdBy}`
                  : '当前使用默认配置'}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Sheet>
                <SheetTrigger render={<Button type="button" variant="outline" />}>
                  <Info data-icon="inline-start" />
                  技术详情
                </SheetTrigger>
                <SheetContent className="min-h-0 overflow-hidden data-[side=right]:w-full sm:max-w-md">
                  <SheetHeader>
                    <SheetTitle>技术详情</SheetTitle>
                    <SheetDescription>当前代码定义与安全策略，只读查看。</SheetDescription>
                  </SheetHeader>
                  <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
                    <TechnicalDetails technical={data.technical} />
                  </div>
                </SheetContent>
              </Sheet>
              <HistorySheet
                key={`${scope.scope}:${current?.id ?? 'default'}`}
                scope={scope}
                open={historyOpen}
                onOpenChange={setHistoryOpen}
                canWrite={!disabled}
                disabled={pending}
                onRestore={setRestoreTarget}
                labelContext={labelContext}
              />
            </div>
          </header>
          <div
            key={`${scope.scope}:${section}`}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-[16px]"
          >
            <div className="grid gap-6">
              {scope.issues.length ? (
                <Alert>
                  <CircleAlert />
                  <AlertTitle>{scope.issues.length} 处配置需要处理</AlertTitle>
                  <AlertDescription>
                    <ul className="mt-1 grid gap-1">
                      {scope.issues.map((issue) => (
                        <li key={`${issue.path}:${issue.message}`}>
                          {copyPathLabel(issue.path, labelContext)}：{issue.message}
                        </li>
                      ))}
                    </ul>
                  </AlertDescription>
                </Alert>
              ) : null}
              {section === 'identity' ? (
                <div className="max-w-3xl">
                  <IdentityForm
                    value={draft.identity as AgentIdentityCopy}
                    onChange={(value) => updateSection('identity', value)}
                    fieldErrors={fieldErrors}
                    disabled={disabled}
                  />
                </div>
              ) : null}
              {section === 'clarification' && scope.clarification ? (
                <ClarificationEditor
                  structure={scope.clarification}
                  facts={asRecord(draft.facts) as FactCopies}
                  onFactsChange={(value) => updateSection('facts', value)}
                  fieldErrors={fieldErrors}
                  disabled={disabled}
                  issuePaths={new Set(scope.issues.map((issue) => issue.path))}
                />
              ) : null}
              {section === 'prompts' ? (
                <PromptTemplatesEditor
                  scope={scope.scope}
                  operations={scope.promptOperations}
                  activeKey={params.get('operation')}
                  onActiveChange={(key) => navigate(scope.scope, 'prompts', key)}
                  value={asRecord(draft.prompts) as PromptTemplates}
                  onChange={(value) => updateSection('prompts', value)}
                  fieldErrors={fieldErrors}
                  disabled={disabled}
                  preview={data.promptPreview}
                />
              ) : null}
            </div>
          </div>
          <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t bg-card px-[16px] py-[12px]">
            {data.canWrite ? (
              <>
                <div className="min-w-0 text-sm" aria-live="polite">
                  <p>
                    {changes.length
                      ? `${scope.label}：${changes.length} 处未保存的修改`
                      : '没有未保存的修改'}
                  </p>
                  {data.scopes
                    .filter(
                      (candidate) =>
                        candidate.scope !== scope.scope && dirtyScopes.has(candidate.scope),
                    )
                    .map((candidate) => (
                      <p key={candidate.scope} className="mt-1 text-xs text-muted-foreground">
                        {candidate.label}还有未保存的修改，请切换后保存。
                      </p>
                    ))}
                </div>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!changes.length || pending}
                    onClick={() => {
                      resetDraft(scope.scope)
                      setFieldErrors({})
                    }}
                  >
                    放弃修改
                  </Button>
                  <Button
                    type="button"
                    disabled={!changes.length || pending}
                    onClick={() => setConfirmOpen(true)}
                  >
                    检查并保存
                  </Button>
                </div>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">当前为只读展示</p>
            )}
          </footer>
        </section>
      </div>
      <Dialog
        open={confirmOpen}
        onOpenChange={(open) => {
          if (!pending) setConfirmOpen(open)
        }}
      >
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              保存{scope.label}的 {changes.length} 处修改
            </DialogTitle>
            <DialogDescription>保存后立即生效，只影响之后开始的需求。</DialogDescription>
          </DialogHeader>
          <div className="max-h-[60vh] overflow-y-auto">
            <DiffList entries={changes} labelContext={labelContext} />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="default"
              disabled={pending}
              onClick={() => setConfirmOpen(false)}
            >
              继续编辑
            </Button>
            <LoadingButton
              type="button"
              size="default"
              loading={pending}
              loadingLabel="保存中"
              onClick={save}
            >
              保存并生效
            </LoadingButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={restoreTarget !== null}
        onOpenChange={(next) => {
          if (!next && !pending) setRestoreTarget(null)
        }}
      >
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>恢复为 v{restoreTarget?.version}</DialogTitle>
            <DialogDescription>
              会生成一个新版本并立即生效，只影响之后开始的需求。
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[60vh] overflow-y-auto">
            <DiffList
              labelContext={labelContext}
              entries={restoreTarget ? copyDiffEntries(scope.content, restoreTarget.content) : []}
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="default"
              disabled={pending}
              onClick={() => setRestoreTarget(null)}
            >
              取消
            </Button>
            <LoadingButton
              type="button"
              size="default"
              loading={pending}
              loadingLabel="恢复中"
              onClick={restore}
            >
              恢复并生效
            </LoadingButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
