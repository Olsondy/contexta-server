'use client'

import { useMemo, useState } from 'react'
import { Badge, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { WordbookDescriptionField } from '@/components/wordbook-description-field'
import type { ApprovedSchemeProposalBody } from '@/modules/content/generation/approved-scheme-contracts'
import {
  contentOperationsFactLabel,
  presentContentOperationsFact,
} from '@/modules/content/generation/operator-presentation'
import type { ProductionCandidateDto } from '@/modules/content/generation/production-query'
import {
  WORDBOOK_NAME_MAX_LENGTH,
  WORDBOOK_TITLE_EN_MAX_LENGTH,
} from '@/modules/content/wordbook-cover-presets'
import { wordbookDescriptionSchema } from '@/modules/content/wordbook-description'

type PurposePlan = ApprovedSchemeProposalBody['purposePlans'][number]

export type PurposePlanDraft = {
  wordbookName: string
  wordbookTitleEn: string
  wordbookDescription: string
  /** Add the words to the proposed existing wordbook instead of creating one. */
  joinExistingWordbook: boolean
  newPurposeConfirmed: boolean
  regenerateWordIds: string[]
  selectedWordIds: string[]
  /** Editable name for a proposed new content theme. */
  themeName: string
}

/** Facts shown elsewhere on the card: the word list and the wordbook fields. */
const hiddenPurposeFacts = new Set([
  'targetWords',
  'wordbookName',
  'wordbookTitleEn',
  'wordbookDescription',
  'targetWordbook',
])

export function initialPurposePlanDraft(plan: PurposePlan): PurposePlanDraft {
  return {
    wordbookName: plan.suggestedName,
    wordbookTitleEn: plan.suggestedTitleEn,
    wordbookDescription: plan.suggestedDescription ?? '',
    joinExistingWordbook: Boolean(plan.existingWordbook),
    newPurposeConfirmed: false,
    regenerateWordIds: [],
    selectedWordIds: [],
    themeName: plan.theme?.name ?? '',
  }
}

export function explicitWordsOf(purposeFacts: Record<string, unknown>) {
  return Array.isArray(purposeFacts.targetWords)
    ? purposeFacts.targetWords.flatMap((value) => {
        if (!value || typeof value !== 'object') return []
        const item = value as Record<string, unknown>
        return typeof item.displayValue === 'string' && typeof item.normalizedValue === 'string'
          ? [
              {
                wordId: typeof item.entityId === 'string' ? item.entityId : null,
                label: item.displayValue,
                normalized: item.normalizedValue,
              },
            ]
          : []
      })
    : []
}

function requestedWordCountOf(purposeFacts: Record<string, unknown>) {
  const explicitWords = explicitWordsOf(purposeFacts)
  if (explicitWords.length > 0) return explicitWords.length
  return typeof purposeFacts.requestedWordCount === 'number' ? purposeFacts.requestedWordCount : 0
}

/** The approval entry for one purpose, or null while it is not ready to confirm. */
export function purposePlanApproval(
  plan: PurposePlan,
  purposeFacts: Record<string, unknown>,
  draft: PurposePlanDraft,
) {
  const explicitWords = explicitWordsOf(purposeFacts)
  const requestedWordCount = requestedWordCountOf(purposeFacts)
  const existingWordbook = draft.joinExistingWordbook ? plan.existingWordbook : undefined
  // A joined wordbook keeps its own name; the suggestions only satisfy the approval contract.
  const name = existingWordbook ? plan.suggestedName : draft.wordbookName.trim()
  const titleEn = existingWordbook ? plan.suggestedTitleEn : draft.wordbookTitleEn.trim()
  const ready =
    Boolean(plan.theme && draft.themeName.trim()) &&
    requestedWordCount > 0 &&
    (explicitWords.length > 0
      ? plan.wordRegistration.archivedLemmas.length === 0
      : draft.selectedWordIds.length === requestedWordCount) &&
    Boolean(name && titleEn) &&
    (Boolean(existingWordbook) ||
      wordbookDescriptionSchema.safeParse(draft.wordbookDescription).success) &&
    (!plan.purposeIsNew || draft.newPurposeConfirmed)
  if (!ready) return null
  return {
    purposeCode: plan.purposeCode,
    createPurpose: plan.purposeIsNew && draft.newPurposeConfirmed,
    ...(existingWordbook ? { existingWordbookId: existingWordbook.wordbookId } : {}),
    ...(plan.existingWordbook && !existingWordbook
      ? { declineExistingWordbook: true as const }
      : {}),
    name,
    titleEn,
    ...(!existingWordbook ? { description: draft.wordbookDescription.trim() } : {}),
    selection: explicitWords.length
      ? { mode: 'explicit_words' as const, lemmas: explicitWords.map((word) => word.label) }
      : { mode: 'select_by_criteria' as const, wordIds: draft.selectedWordIds },
    theme:
      plan.theme?.mode === 'existing'
        ? {
            mode: 'existing' as const,
            themeId: plan.theme.themeId,
            expectedScopeRevisionId: plan.theme.themeScopeRevisionId,
          }
        : { mode: 'new' as const, name: draft.themeName.trim() },
    regenerateWordIds: draft.regenerateWordIds,
  }
}

/** One purpose of a multi-purpose proposal: its requirements, wordbook and final words. */
export function AgentProposalPurposePlan({
  proposalId,
  plan,
  purposeFacts,
  draft,
  onChange,
  editable,
  disabled,
  productionCandidates,
  sharedWith,
}: {
  proposalId: string
  plan: PurposePlan
  purposeFacts: Record<string, unknown>
  /** Words this purpose shares with each other purpose of the scheme. */
  sharedWith: Array<{ purposeName: string; lemmas: string[] }>
  draft: PurposePlanDraft
  onChange: (draft: PurposePlanDraft) => void
  editable: boolean
  disabled: boolean
  productionCandidates: ProductionCandidateDto[]
}) {
  const idPrefix = `${proposalId}-${plan.purposeCode}`
  const presentedFacts = Object.entries(purposeFacts).flatMap(([factId, value]) => {
    if (hiddenPurposeFacts.has(factId)) return []
    const label = contentOperationsFactLabel(factId)
    const presentedValue = presentContentOperationsFact(factId, value)
    return label && presentedValue ? [{ factId, label, value: presentedValue }] : []
  })
  const explicitWords = explicitWordsOf(purposeFacts)
  const requestedWordCount = requestedWordCountOf(purposeFacts)
  const newLemmas = new Set(plan.wordRegistration.newLemmas)
  const archivedLemmas = plan.wordRegistration.archivedLemmas
  const [wordFilter, setWordFilter] = useState<'all' | 'registered' | 'new'>('all')
  const [wordQuery, setWordQuery] = useState('')
  const visibleExplicitWords = explicitWords.filter((word) =>
    wordFilter === 'all' ? true : newLemmas.has(word.normalized) === (wordFilter === 'new'),
  )
  const reusableWords = explicitWords.flatMap((word) =>
    word.wordId && plan.reusableWordIds.includes(word.wordId)
      ? [{ ...word, wordId: word.wordId }]
      : [],
  )
  const visibleCandidates = useMemo(() => {
    const normalized = wordQuery.trim().toLocaleLowerCase('zh-CN')
    if (!normalized) return productionCandidates
    return productionCandidates.filter((candidate) =>
      candidate.lemma.toLocaleLowerCase('en-US').includes(normalized),
    )
  }, [productionCandidates, wordQuery])
  const update = (patch: Partial<PurposePlanDraft>) => onChange({ ...draft, ...patch })

  return (
    <section
      className="mt-4 grid gap-3 border-t pt-4"
      aria-labelledby={`purpose-heading-${idPrefix}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h4 id={`purpose-heading-${idPrefix}`} className="text-base font-semibold">
          {plan.purposeName}
        </h4>
        {plan.purposeIsNew ? (
          <Badge variant="outline">
            <BadgeLabel>新建用途</BadgeLabel>
          </Badge>
        ) : null}
      </div>
      {presentedFacts.length ? (
        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
          {presentedFacts.map((fact) => (
            <div key={fact.factId} className="min-w-0">
              <dt className="text-muted-foreground">{fact.label}</dt>
              <dd className="mt-1 wrap-break-word font-medium">{fact.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      {plan.theme ? (
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-muted-foreground">
              内容主题 · {plan.theme.mode === 'new' ? '新建' : '已有'}
            </dt>
            <dd>
              {plan.theme.mode === 'new' && editable ? (
                <Input
                  aria-label="新主题名称"
                  maxLength={80}
                  value={draft.themeName}
                  onChange={(event) => update({ themeName: event.target.value })}
                  disabled={disabled}
                />
              ) : (
                plan.theme.name
              )}
            </dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-muted-foreground">场景范围</dt>
            <dd>{plan.theme.scenes.join('、')}</dd>
          </div>
        </dl>
      ) : (
        <p className="text-sm text-destructive">方案缺少内容主题，请重新生成方案。</p>
      )}
      {editable ? (
        <>
          <div className="grid gap-3 rounded-lg border p-3">
            {plan.purposeIsNew ? (
              <Field orientation="horizontal" className="min-h-11">
                <Checkbox
                  id={`confirm-new-purpose-${idPrefix}`}
                  checked={draft.newPurposeConfirmed}
                  onCheckedChange={(checked) => update({ newPurposeConfirmed: checked === true })}
                  disabled={disabled}
                />
                <FieldLabel htmlFor={`confirm-new-purpose-${idPrefix}`} className="font-normal">
                  确认新建学习用途“{plan.purposeName}”
                </FieldLabel>
              </Field>
            ) : null}
            {plan.existingWordbook ? (
              <div className="grid gap-1">
                <Field orientation="horizontal" className="min-h-11">
                  <Checkbox
                    id={`join-wordbook-${idPrefix}`}
                    checked={draft.joinExistingWordbook}
                    onCheckedChange={(checked) =>
                      update({ joinExistingWordbook: checked === true })
                    }
                    disabled={disabled}
                  />
                  <FieldLabel htmlFor={`join-wordbook-${idPrefix}`} className="font-normal">
                    加入已有词本“{plan.existingWordbook.name}”
                  </FieldLabel>
                </Field>
                <p className="text-sm text-muted-foreground">
                  {draft.joinExistingWordbook
                    ? plan.existingWordbook.addedWordCount > 0
                      ? `将新增 ${plan.existingWordbook.addedWordCount} 个成员。`
                      : '词表中的词都已在这本词本中。'
                    : '取消勾选后将新建一本词本。'}
                </p>
              </div>
            ) : null}
            {plan.existingWordbook && draft.joinExistingWordbook ? null : (
              <>
                <label htmlFor={`wordbook-name-${idPrefix}`} className="grid gap-1 text-sm">
                  <span>词本名称</span>
                  <Input
                    id={`wordbook-name-${idPrefix}`}
                    value={draft.wordbookName}
                    maxLength={WORDBOOK_NAME_MAX_LENGTH}
                    disabled={disabled}
                    onChange={(event) => update({ wordbookName: event.target.value })}
                  />
                </label>
                <label htmlFor={`wordbook-title-${idPrefix}`} className="grid gap-1 text-sm">
                  <span>英文标题</span>
                  <Input
                    id={`wordbook-title-${idPrefix}`}
                    value={draft.wordbookTitleEn}
                    maxLength={WORDBOOK_TITLE_EN_MAX_LENGTH}
                    disabled={disabled}
                    onChange={(event) => update({ wordbookTitleEn: event.target.value })}
                  />
                </label>
                <WordbookDescriptionField
                  id={`wordbook-description-${idPrefix}`}
                  value={draft.wordbookDescription}
                  onValueChange={(wordbookDescription) => update({ wordbookDescription })}
                  disabled={disabled}
                />
              </>
            )}
          </div>

          {reusableWords.length ? (
            <fieldset className="grid gap-2 rounded-lg border p-3">
              <legend className="px-1 text-sm font-medium">已有已批准内容</legend>
              <p className="text-sm text-muted-foreground">
                以下 {reusableWords.length}{' '}
                个词在该用途下已有已批准内容，默认复用；勾选的词将重新生成。
              </p>
              <Field orientation="horizontal" className="min-h-11">
                <Checkbox
                  id={`regenerate-all-${idPrefix}`}
                  checked={draft.regenerateWordIds.length === reusableWords.length}
                  indeterminate={
                    draft.regenerateWordIds.length > 0 &&
                    draft.regenerateWordIds.length < reusableWords.length
                  }
                  onCheckedChange={(checked) =>
                    update({
                      regenerateWordIds: checked ? reusableWords.map((word) => word.wordId) : [],
                    })
                  }
                  disabled={disabled}
                />
                <FieldLabel htmlFor={`regenerate-all-${idPrefix}`} className="font-normal">
                  全部重新生成
                </FieldLabel>
              </Field>
              {reusableWords.map((word) => (
                <Field key={word.wordId} orientation="horizontal" className="min-h-11">
                  <Checkbox
                    id={`regenerate-${idPrefix}-${word.wordId}`}
                    checked={draft.regenerateWordIds.includes(word.wordId)}
                    onCheckedChange={(checked) =>
                      update({
                        regenerateWordIds: checked
                          ? [...draft.regenerateWordIds, word.wordId]
                          : draft.regenerateWordIds.filter((wordId) => wordId !== word.wordId),
                      })
                    }
                    disabled={disabled}
                  />
                  <FieldLabel
                    htmlFor={`regenerate-${idPrefix}-${word.wordId}`}
                    className="ctxa-type-word font-normal"
                    lang="en"
                  >
                    {word.label}
                  </FieldLabel>
                </Field>
              ))}
            </fieldset>
          ) : null}
        </>
      ) : null}

      {explicitWords.length ? (
        <div className="grid gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium">词表 · {explicitWords.length} 个词</p>
            {newLemmas.size ? (
              <fieldset className="flex flex-wrap gap-1">
                <legend className="sr-only">筛选“{plan.purposeName}”词表</legend>
                {(
                  [
                    ['all', `全部 ${explicitWords.length}`],
                    ['registered', `已登记 ${explicitWords.length - newLemmas.size}`],
                    ['new', `新登记 ${newLemmas.size}`],
                  ] as const
                ).map(([value, label]) => (
                  <Button
                    key={value}
                    type="button"
                    size="sm"
                    variant="navigation"
                    aria-pressed={wordFilter === value}
                    onClick={() => setWordFilter(value)}
                  >
                    {label}
                  </Button>
                ))}
              </fieldset>
            ) : null}
          </div>
          {newLemmas.size ? (
            <p className="text-sm text-muted-foreground">
              其中 {newLemmas.size} 个将在确认时登记为新词条，只校验词形，请核对拼写。
            </p>
          ) : null}
          {sharedWith.map((shared) => (
            <p key={shared.purposeName} className="text-sm text-muted-foreground">
              与“{shared.purposeName}”重叠 {shared.lemmas.length} 个：
              <span lang="en" className="ctxa-type-word">
                {shared.lemmas.join('、')}
              </span>
              。两个用途分别生成内容。
            </p>
          ))}
          <ul
            className="flex max-h-64 flex-wrap gap-x-4 gap-y-2 overflow-y-auto"
            aria-label={`“${plan.purposeName}”词表`}
          >
            {visibleExplicitWords.map((word) => (
              <li key={word.normalized} className="flex items-center gap-2">
                <span lang="en" className="ctxa-type-word text-sm wrap-anywhere">
                  {word.label}
                </span>
                {newLemmas.has(word.normalized) ? (
                  <Badge variant="outline">
                    <BadgeLabel>新登记</BadgeLabel>
                  </Badge>
                ) : null}
              </li>
            ))}
          </ul>
          {archivedLemmas.length ? (
            <p role="alert" className="text-sm text-destructive">
              词条 {archivedLemmas.join('、')}{' '}
              已归档，暂不能确认。请先在词条库恢复，或在对话中把它从词表移除。
            </p>
          ) : null}
        </div>
      ) : editable ? (
        <div className="grid gap-3">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div className="min-w-56 flex-1">
              <label className="text-sm font-medium" htmlFor={`word-query-${idPrefix}`}>
                最终词条 · 需要选择 {requestedWordCount} 个
              </label>
              <Input
                id={`word-query-${idPrefix}`}
                className="mt-2"
                value={wordQuery}
                onChange={(event) => setWordQuery(event.target.value)}
                placeholder="搜索单词"
                disabled={disabled}
              />
            </div>
            <Button
              type="button"
              variant="outline"
              disabled={disabled || visibleCandidates.length < requestedWordCount}
              onClick={() =>
                update({
                  selectedWordIds: visibleCandidates
                    .slice(0, requestedWordCount)
                    .map((item) => item.wordId),
                })
              }
            >
              选择当前结果前 {requestedWordCount} 个
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">
            已选择 {draft.selectedWordIds.length}/{requestedWordCount} 个；确认前可以逐项调整。
          </p>
          <div className="max-h-64 divide-y overflow-y-auto border-y">
            {visibleCandidates.map((candidate) => {
              const checked = draft.selectedWordIds.includes(candidate.wordId)
              return (
                <label
                  key={candidate.wordId}
                  className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 text-sm"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={
                      disabled || (!checked && draft.selectedWordIds.length >= requestedWordCount)
                    }
                    onChange={() =>
                      update({
                        selectedWordIds: checked
                          ? draft.selectedWordIds.filter((wordId) => wordId !== candidate.wordId)
                          : [...draft.selectedWordIds, candidate.wordId],
                      })
                    }
                  />
                  <span lang="en" className="ctxa-type-word min-w-0 flex-1 font-medium">
                    {candidate.lemma}
                  </span>
                </label>
              )
            })}
          </div>
        </div>
      ) : null}
    </section>
  )
}
