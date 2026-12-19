'use client'

import { Search, Sparkles } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useActionState, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { toast } from 'sonner'
import {
  adoptLearningPrioritySuggestionsAction,
  type ContentActionState,
  setWordLearningPriorityAction,
} from '@/app/dashboard/actions/content'
import { BulkConfirmDialog } from '@/components/bulk-selection'
import { PriorityFields, PriorityLevelText } from '@/components/learning-priority-fields'
import { AdoptSuggestionLine, SuggestionHint } from '@/components/learning-priority-suggestion'
import { SheetActions } from '@/components/sheet-layout'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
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
} from '@/components/ui/sheet'
import { formatDateTime } from '@/lib/format'
import { learningPriorityLevelLabels } from '@/modules/content/learning-priority/domain'
import {
  differsFromSuggestion,
  type PrioritySheetScopeView,
  type PrioritySheetView,
  type SuggestionView,
} from '@/modules/content/learning-priority/view'

type StatusFilter = 'all' | 'unset' | 'set' | 'differs'
const ALL = '__all__'
const statusItems = [
  { value: 'all', label: '全部状态' },
  { value: 'unset', label: '未设置' },
  { value: 'set', label: '已设置' },
  { value: 'differs', label: '与建议不同' },
]

const scopeKey = (scope: PrioritySheetScopeView) => `${scope.purposeId}:${scope.themeId}`

/** Every purpose and theme of one Word, opened from the registry summary cell (ADR 0096). */
export function LearningPrioritySheet({
  detail,
  closeHref,
  canUpdate,
  initialPurposeId,
}: {
  detail: PrioritySheetView | null
  closeHref: string
  canUpdate: boolean
  initialPurposeId: string | null
}) {
  const router = useRouter()
  const [navigating, startNavigation] = useTransition()
  const close = () => startNavigation(() => router.replace(closeHref, { scroll: false }))
  return (
    <Sheet
      open={Boolean(detail)}
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <SheetContent className="min-h-0 overflow-hidden data-[side=right]:w-full sm:max-w-xl">
        {detail ? (
          <SheetBodyContent
            key={detail.word.id}
            detail={detail}
            canUpdate={canUpdate && !detail.word.archived}
            initialPurposeId={initialPurposeId}
            busy={navigating}
          />
        ) : null}
        <SheetActions>
          {detail && canUpdate && !detail.word.archived ? <FillWordButton detail={detail} /> : null}
          <Button variant="outline" onClick={close} disabled={navigating}>
            关闭
          </Button>
        </SheetActions>
      </SheetContent>
    </Sheet>
  )
}

/** “按建议填写未设置” for every unset scope of this Word. */
function FillWordButton({ detail }: { detail: PrioritySheetView }) {
  const { suggestion } = detail
  const targets = suggestion ? detail.scopes.filter((scope) => !scope.level) : []
  return (
    <BulkConfirmDialog
      triggerLabel={`按建议填写未设置（${targets.length}）`}
      triggerIcon={<Sparkles aria-hidden="true" data-icon="inline-start" />}
      triggerDisabled={targets.length === 0}
      title={`按建议填写 ${targets.length} 个主题`}
      description={
        suggestion
          ? `全部设为${learningPriorityLevelLabels[suggestion.level]}（${suggestion.basisLabel}），理由记为词表依据；已设置的主题不受影响，下次发布对应词本后对学员可见。`
          : ''
      }
      itemsLabel="涉及主题"
      items={targets.map((scope) => ({
        id: scopeKey(scope),
        label: `${scope.purposeName} · ${scope.themeName}`,
      }))}
      confirmLabel={`确认填写（${targets.length}）`}
      confirmVariant="default"
      loadingLabel="正在按建议填写…"
      action={adoptLearningPrioritySuggestionsAction}
      onSuccess={() => undefined}
    >
      <input type="hidden" name="mode" value="word-unset" />
      <input type="hidden" name="wordId" value={detail.word.id} />
    </BulkConfirmDialog>
  )
}

function SheetBodyContent({
  detail,
  canUpdate,
  initialPurposeId,
  busy,
}: {
  detail: PrioritySheetView
  canUpdate: boolean
  initialPurposeId: string | null
  busy: boolean
}) {
  const purposes = useMemo(
    () => [
      ...new Map(detail.scopes.map((scope) => [scope.purposeId, scope.purposeName])).entries(),
    ],
    [detail.scopes],
  )
  const [query, setQuery] = useState('')
  const [purposeId, setPurposeId] = useState(
    initialPurposeId && purposes.some(([id]) => id === initialPurposeId) ? initialPurposeId : ALL,
  )
  const [status, setStatus] = useState<StatusFilter>('all')
  const [editing, setEditing] = useState<string | null>(null)
  const set = detail.scopes.filter((scope) => scope.level).length
  const keyword = query.trim()
  const visible = detail.scopes.filter(
    (scope) =>
      (purposeId === ALL || scope.purposeId === purposeId) &&
      (!keyword || `${scope.themeName}${scope.wordbookNames.join('')}`.includes(keyword)) &&
      (status === 'all' ||
        (status === 'set'
          ? Boolean(scope.level)
          : status === 'differs'
            ? differsFromSuggestion(scope.level, detail.suggestion)
            : !scope.level)),
  )
  const groups = [...new Set(visible.map((scope) => scope.purposeId))]
  const purposeItems = [
    { value: ALL, label: '全部用途' },
    ...purposes.map(([id, name]) => ({ value: id, label: name })),
  ]

  return (
    <>
      <SheetHeader>
        <SheetTitle variant="object">
          <span lang="en" className="ctxa-type-word">
            {detail.word.lemma}
          </span>{' '}
          的学习优先级
        </SheetTitle>
        <SheetDescription>
          {detail.scopes.length} 个主题 · 已设置 {set} ·{' '}
          {detail.suggestion
            ? `建议${learningPriorityLevelLabels[detail.suggestion.level]}（${detail.suggestion.basisLabel}）`
            : '无建议'}
          {detail.word.archived ? ' · 词条已归档，恢复后可编辑' : ''}
        </SheetDescription>
      </SheetHeader>
      {detail.scopes.length ? (
        <div className="grid grid-cols-1 gap-2 border-b px-4 pb-4 sm:grid-cols-[minmax(0,1fr)_9rem_8rem]">
          <InputGroup>
            <InputGroupAddon align="inline-start">
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索主题或词本"
              aria-label="搜索主题或词本"
            />
          </InputGroup>
          <Select
            items={purposeItems}
            value={purposeId}
            onValueChange={(value) => setPurposeId(value ?? ALL)}
          >
            <SelectTrigger className="w-full" aria-label="用途">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {purposeItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <Select
            items={statusItems}
            value={status}
            onValueChange={(value) => setStatus((value as StatusFilter | null) ?? 'all')}
          >
            <SelectTrigger className="w-full" aria-label="设置状态">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {statusItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4" aria-busy={busy}>
        {detail.scopes.length === 0 ? (
          <p className="py-10 text-center text-muted-foreground">这个词条还没有加入任何词本。</p>
        ) : groups.length === 0 ? (
          <p className="py-10 text-center text-muted-foreground">
            没有匹配的主题，调整筛选后再试。
          </p>
        ) : (
          groups.map((groupId) => {
            const scopes = visible.filter((scope) => scope.purposeId === groupId)
            return (
              <section key={groupId} aria-label={scopes[0]?.purposeName}>
                <div className="sticky top-0 z-1 flex items-center justify-between bg-popover py-3 text-sm font-medium">
                  {scopes[0]?.purposeName}
                  <span className="font-normal text-muted-foreground tabular-nums">
                    已设置 {scopes.filter((scope) => scope.level).length} / {scopes.length}
                  </span>
                </div>
                <ul className="flex flex-col gap-2">
                  {scopes.map((scope) => (
                    <ScopeRow
                      key={scopeKey(scope)}
                      wordId={detail.word.id}
                      scope={scope}
                      suggestion={detail.suggestion}
                      canUpdate={canUpdate}
                      editing={editing === scopeKey(scope)}
                      onEdit={() => setEditing(scopeKey(scope))}
                      onDone={() => setEditing(null)}
                    />
                  ))}
                </ul>
              </section>
            )
          })
        )}
        <p className="pt-4 text-sm text-muted-foreground">下次发布对应词本后对学员可见</p>
      </div>
    </>
  )
}

function ScopeRow({
  wordId,
  scope,
  suggestion,
  canUpdate,
  editing,
  onEdit,
  onDone,
}: {
  wordId: string
  scope: PrioritySheetScopeView
  suggestion: SuggestionView | null
  canUpdate: boolean
  editing: boolean
  onEdit: () => void
  onDone: () => void
}) {
  const router = useRouter()
  const [state, formAction, pending] = useActionState(
    async (previous: ContentActionState, formData: FormData): Promise<ContentActionState> => {
      try {
        return await setWordLearningPriorityAction(
          wordId,
          scope.purposeId,
          scope.themeId,
          previous,
          formData,
        )
      } catch {
        return { error: '保存失败，请稍后重试。' }
      }
    },
    {},
  )
  const handled = useRef<ContentActionState | null>(null)
  const [openedState, setOpenedState] = useState<ContentActionState | null>(null)
  const visibleState = state === openedState ? {} : state

  useEffect(() => {
    if (!state.success || handled.current === state) return
    handled.current = state
    toast.success(state.success)
    onDone()
    router.refresh()
  }, [state, router, onDone])

  return (
    <li className={`rounded-lg border ${editing ? 'border-accent' : ''}`}>
      <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 px-3 py-2.5">
        <div className="min-w-0">
          <p className="font-medium">{scope.themeName}</p>
          <p className="truncate text-sm text-muted-foreground">
            {scope.wordbookNames.join('、')}
            {scope.reasonZh ? ` · ${scope.reasonZh}` : ''}
          </p>
        </div>
        <div className="flex flex-col items-end">
          <PriorityLevelText level={scope.level} />
          {!scope.level || differsFromSuggestion(scope.level, suggestion) ? (
            <SuggestionHint
              suggestion={suggestion}
              differs={differsFromSuggestion(scope.level, suggestion)}
              showBasis={false}
              className="text-xs"
            />
          ) : null}
          {scope.updatedAt ? (
            <p className="text-xs text-muted-foreground tabular-nums">
              {scope.updatedByName} · {formatDateTime(new Date(scope.updatedAt))}
            </p>
          ) : null}
        </div>
        {canUpdate && !editing ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setOpenedState(state)
              onEdit()
            }}
            aria-label={`设置${scope.purposeName}·${scope.themeName}`}
          >
            设置
          </Button>
        ) : (
          <span />
        )}
      </div>
      {editing ? (
        <div className="border-t px-3 pt-3">
          <AdoptSuggestionLine
            wordId={wordId}
            purposeId={scope.purposeId}
            themeId={scope.themeId}
            suggestion={suggestion}
            disabled={pending || suggestion?.level === scope.level}
            onAdopted={onDone}
          />
        </div>
      ) : null}
      {editing ? (
        <form
          action={formAction}
          aria-busy={pending}
          className="flex flex-col gap-3 px-3 pt-3 pb-3"
        >
          {visibleState.error && !visibleState.fieldErrors ? (
            <Alert variant="destructive">
              <AlertDescription>{visibleState.error}</AlertDescription>
            </Alert>
          ) : null}
          <PriorityFields
            defaultLevel={scope.level}
            defaultReason={scope.reasonZh ?? ''}
            disabled={pending}
            reasonError={visibleState.fieldErrors?.reasonZh?.[0]}
            levelError={visibleState.fieldErrors?.level?.[0]}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onDone} disabled={pending}>
              取消
            </Button>
            <LoadingButton
              type="submit"
              size="sm"
              loading={pending}
              loadingLabel="正在保存学习优先级…"
            >
              保存
            </LoadingButton>
          </div>
        </form>
      ) : null}
    </li>
  )
}
