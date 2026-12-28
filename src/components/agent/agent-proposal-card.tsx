'use client'

import { Check, X } from 'lucide-react'
import { useState } from 'react'
import {
  ContentModelLabel,
  contentModelOptionLabel,
} from '@/components/agent/subscription-vendor-logo'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { approvedSchemeProposalBodySchema } from '@/modules/content/generation/approved-scheme-contracts'
import {
  PURPOSE_FACTS_KEY,
  purposeScopeKey,
  scopedFacts,
} from '@/modules/content/generation/clarification-strategy-runtime'
import type { SelectableContentModel } from '@/modules/content/generation/execution-model-service'
import {
  contentOperationsFactLabel,
  presentContentOperationsFact,
} from '@/modules/content/generation/operator-presentation'
import type { ProductionCandidateDto } from '@/modules/content/generation/production-query'
import type { SchemeWorkbenchProposalDto } from '@/modules/content/generation/workbench-service'
import {
  type BatchAudioOptions,
  type BatchAudioSelection,
  defaultBatchAudioSelection,
} from '@/modules/content/tts/batch-audio-selection'
import { AgentProposalAudioFields } from './agent-proposal-audio-fields'
import {
  AgentProposalPurposePlan,
  explicitWordsOf,
  initialPurposePlanDraft,
  type PurposePlanDraft,
  purposePlanApproval,
} from './agent-proposal-purpose-plan'

const statusLabels = {
  pending: '等待确认',
  applied: '任务已创建',
  rejected: '已放弃',
  expired: '内容要求已更新',
  conflicted: '方案状态已变化',
} as const

export function proposalPresentation(value: Record<string, unknown>) {
  const issues = Array.isArray(value.validationIssues)
    ? value.validationIssues.filter(
        (item): item is { path: string; message: string } =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as Record<string, unknown>).path === 'string' &&
          typeof (item as Record<string, unknown>).message === 'string',
      )
    : []
  return {
    title: typeof value.title === 'string' ? value.title : '内容方案草案',
    issues,
  }
}

export function agentProposalAnchorId(proposalId: string) {
  return `agent-proposal-${proposalId}`
}

/** Plan variant adapted from AICSS ApprovalCard without timer or auto-approval. */
export function AgentProposalCard({
  proposal,
  canWrite,
  canApprove,
  executionModels,
  sourceModelVersionId,
  audioOptions,
  productionCandidates,
  pending,
  approvedTitle,
  approvedSchemeId,
  onOpenArtifact,
  onApply,
  onReject,
}: {
  proposal: SchemeWorkbenchProposalDto
  canWrite: boolean
  canApprove: boolean
  executionModels: SelectableContentModel[]
  sourceModelVersionId: string | null
  audioOptions: BatchAudioOptions | null
  productionCandidates: ProductionCandidateDto[]
  pending: boolean
  approvedTitle?: string
  approvedSchemeId?: string
  onOpenArtifact: (schemeId: string, trigger: HTMLButtonElement) => void
  onApply: (execution: {
    title: string
    contentModelVersionId: string
    purposes: Array<{
      purposeCode: string
      createPurpose: boolean
      existingWordbookId?: string
      declineExistingWordbook?: true
      name: string
      titleEn: string
      selection:
        | { mode: 'explicit_words'; lemmas: string[] }
        | { mode: 'select_by_criteria'; wordIds: string[] }
      theme?:
        | { mode: 'existing'; themeId: string; expectedScopeRevisionId: string }
        | { mode: 'new'; name: string }
      regenerateWordIds: string[]
    }>
    audioSelection: BatchAudioSelection
  }) => void
  onReject: () => void
}) {
  const presentation = proposalPresentation(proposal.inputSummary)
  const approvedSchemeProposal = approvedSchemeProposalBodySchema.safeParse(proposal.body)
  const proposalIsValid = approvedSchemeProposal.success
  const active = proposal.status === 'pending'
  const confirmedFacts = approvedSchemeProposal.success
    ? approvedSchemeProposal.data.confirmedFacts
    : {}
  // Scheme-level requirements are shared; each purpose shows its own section below.
  const presentedFacts = Object.entries(confirmedFacts).flatMap(([factId, value]) => {
    if (factId === PURPOSE_FACTS_KEY || factId === 'learningPurposes') return []
    const label = contentOperationsFactLabel(factId)
    const presentedValue = presentContentOperationsFact(factId, value)
    return label && presentedValue ? [{ factId, label, value: presentedValue }] : []
  })
  const purposePlans = approvedSchemeProposal.success
    ? approvedSchemeProposal.data.purposePlans
    : []
  const [purposeDrafts, setPurposeDrafts] = useState<Record<string, PurposePlanDraft>>(() =>
    Object.fromEntries(
      purposePlans.map((plan) => [plan.purposeCode, initialPurposePlanDraft(plan)]),
    ),
  )
  const purposeEntries = purposePlans.map((plan) => {
    const purposeFacts = scopedFacts(confirmedFacts, purposeScopeKey(plan.purposeName))
    const draft = purposeDrafts[plan.purposeCode] ?? initialPurposePlanDraft(plan)
    return { plan, purposeFacts, draft, approval: purposePlanApproval(plan, purposeFacts, draft) }
  })
  const purposeWords = purposeEntries.map((entry) => ({
    purposeName: entry.plan.purposeName,
    words: explicitWordsOf(entry.purposeFacts),
  }))
  const sharedWordsOf = (purposeName: string) => {
    const own = purposeWords.find((entry) => entry.purposeName === purposeName)?.words ?? []
    return purposeWords.flatMap((other) => {
      if (other.purposeName === purposeName) return []
      const otherWords = new Set(other.words.map((word) => word.normalized))
      const lemmas = own.filter((word) => otherWords.has(word.normalized)).map((word) => word.label)
      return lemmas.length ? [{ purposeName: other.purposeName, lemmas }] : []
    })
  }
  const [selectedContentModelId, setSelectedContentModelId] = useState<string | null>(null)
  const contentModelOptions = executionModels.map((model) => ({
    value: model.modelVersionId,
    label: contentModelOptionLabel(model),
    vendor: model.subscriptionVendor,
  }))
  const contentModel = contentModelOptions.find(
    (option) => option.value === (selectedContentModelId ?? sourceModelVersionId),
  )
  const [schemeTitle, setSchemeTitle] = useState(
    approvedSchemeProposal.success ? approvedSchemeProposal.data.title : '',
  )
  const [audioSelection, setAudioSelection] = useState(() =>
    defaultBatchAudioSelection(audioOptions),
  )
  const normalizedSchemeTitle = schemeTitle.trim()
  const schemeTitleError = normalizedSchemeTitle ? null : '请输入方案名称。'
  const purposeApprovals = purposeEntries.flatMap((entry) =>
    entry.approval ? [entry.approval] : [],
  )
  const selectionReady =
    purposeEntries.length > 0 &&
    purposeApprovals.length === purposeEntries.length &&
    Boolean(contentModel) &&
    !schemeTitleError
  if (proposal.status === 'applied' && approvedTitle) {
    return (
      <section
        id={agentProposalAnchorId(proposal.id)}
        data-slot="agent-proposal-receipt"
        className="scroll-my-6 border-y py-3"
        aria-label={`已确认方案：${approvedTitle}`}
      >
        <p className="text-xs text-muted-foreground">方案已确认</p>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
          <h3 className="wrap-break-word text-sm font-semibold">{approvedTitle}</h3>
          {approvedSchemeId ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={(event) => onOpenArtifact(approvedSchemeId, event.currentTarget)}
            >
              查看产物
            </Button>
          ) : null}
        </div>
      </section>
    )
  }
  return (
    <section
      id={agentProposalAnchorId(proposal.id)}
      data-slot="agent-proposal-card"
      className="scroll-my-6 rounded-xl border bg-card p-5 outline-none focus:border-ring focus:ring-3 focus:ring-ring/20"
      aria-labelledby={`proposal-heading-${proposal.id}`}
      tabIndex={-1}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={`proposal-heading-${proposal.id}`} className="min-w-0 text-base font-semibold">
          {approvedTitle ?? presentation.title}
        </h3>
        <Badge variant="status" role={active ? 'status' : undefined}>
          <BadgeDot
            tone={active ? 'warning' : proposal.status === 'applied' ? 'success' : 'neutral'}
          />
          <BadgeLabel>{statusLabels[proposal.status]}</BadgeLabel>
        </Badge>
      </div>

      {presentation.issues.length ? (
        <div className="mt-4 py-1" role="alert">
          <p className="text-sm font-medium text-destructive">这份方案暂时不能确认</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-destructive">
            {presentation.issues.map((issue) => (
              <li key={`${issue.path}:${issue.message}`}>{issue.message}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {approvedSchemeProposal.success ? (
        <section className="mt-4 border-t pt-4" aria-labelledby={`requirements-${proposal.id}`}>
          <h4 id={`requirements-${proposal.id}`} className="text-base font-semibold">
            内容要求
          </h4>
          <dl className="mt-3 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
            {presentedFacts.map((fact) => (
              <div key={fact.factId} className="min-w-0">
                <dt className="text-muted-foreground">{fact.label}</dt>
                <dd className="mt-1 wrap-break-word font-medium">{fact.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : (
        <p className="mt-4 text-sm text-destructive" role="alert">
          方案内容不完整，请重新描述需求后再试。
        </p>
      )}

      {purposeEntries.map((entry) => (
        <AgentProposalPurposePlan
          key={entry.plan.purposeCode}
          proposalId={proposal.id}
          plan={entry.plan}
          purposeFacts={entry.purposeFacts}
          sharedWith={sharedWordsOf(entry.plan.purposeName)}
          draft={entry.draft}
          onChange={(draft) =>
            setPurposeDrafts((current) => ({ ...current, [entry.plan.purposeCode]: draft }))
          }
          editable={active}
          disabled={!canApprove || pending}
          productionCandidates={productionCandidates}
        />
      ))}

      {active && approvedSchemeProposal.success ? (
        <section className="mt-4 border-t pt-4" aria-label="确认方案与生成范围">
          <h4 className="text-base font-semibold">确认方案</h4>
          <div className="mt-4 grid gap-2">
            <label className="text-sm font-medium" htmlFor={`scheme-title-${proposal.id}`}>
              方案名称
            </label>
            <Input
              id={`scheme-title-${proposal.id}`}
              value={schemeTitle}
              onChange={(event) => setSchemeTitle(event.target.value)}
              required
              maxLength={160}
              autoComplete="off"
              aria-invalid={Boolean(schemeTitleError)}
              aria-describedby={`scheme-title-description-${proposal.id}`}
              disabled={!canApprove || pending}
            />
            <p
              id={`scheme-title-description-${proposal.id}`}
              className={
                schemeTitleError ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'
              }
              role={schemeTitleError ? 'alert' : undefined}
            >
              {schemeTitleError ?? '用于在当前会话、任务中心和后续追溯中识别本次方案。'}
            </p>
          </div>
          <div className="mt-4 grid gap-2">
            <label className="text-sm font-medium" htmlFor={`content-model-${proposal.id}`}>
              内容生成模型
            </label>
            <Select
              items={contentModelOptions}
              value={contentModel?.value ?? null}
              onValueChange={setSelectedContentModelId}
              required
              disabled={!canApprove || pending || contentModelOptions.length === 0}
            >
              <SelectTrigger id={`content-model-${proposal.id}`} className="w-full min-w-0">
                <SelectValue placeholder="选择模型">
                  {contentModel?.vendor ? (
                    <ContentModelLabel vendor={contentModel.vendor} label={contentModel.label} />
                  ) : undefined}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {contentModelOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value} title={option.label}>
                    <ContentModelLabel vendor={option.vendor} label={option.label} />
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <AgentProposalAudioFields
            options={audioOptions}
            selection={audioSelection}
            disabled={!canApprove || pending}
            onChange={setAudioSelection}
          />
        </section>
      ) : null}

      <div className="mt-4 flex flex-wrap justify-end gap-2">
        {active && canWrite ? (
          <>
            <Button type="button" variant="outline" size="lg" disabled={pending} onClick={onReject}>
              <X data-icon="inline-start" />
              放弃此方案
            </Button>
            <Button
              type="button"
              size="lg"
              disabled={
                pending ||
                !canApprove ||
                presentation.issues.length > 0 ||
                !proposalIsValid ||
                !selectionReady
              }
              onClick={() => {
                if (!contentModel) return
                onApply({
                  title: normalizedSchemeTitle,
                  contentModelVersionId: contentModel.value,
                  purposes: purposeApprovals,
                  audioSelection: audioSelection,
                })
              }}
            >
              <Check data-icon="inline-start" />
              {pending ? '正在创建任务…' : '确认并创建任务'}
            </Button>
          </>
        ) : active ? (
          <p className="text-sm text-muted-foreground">当前角色只读，不能修改或确认方案。</p>
        ) : null}
      </div>
    </section>
  )
}
