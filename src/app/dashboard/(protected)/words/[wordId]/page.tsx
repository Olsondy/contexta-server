import { ArrowLeft, Check, ClipboardPenLine, Plus, Send, Undo2 } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import {
  approveWordRevisionAction,
  createWordRevisionAction,
  returnWordRevisionAction,
  submitWordRevisionAction,
  updateDraftRevisionContentAction,
  updateDraftRevisionSectionAction,
} from '@/app/dashboard/actions/content'
import {
  AlertConfirmButton,
  ConfirmActionButton,
  RevisionTransitionButton,
} from '@/components/action-buttons'
import { QualityEvidence } from '@/components/content-quality-evidence'
import {
  ContentQualityReportProvider,
  ContentQualitySummary,
} from '@/components/content-quality-report'
import { ManualContentSheet } from '@/components/manual-content-sheet'
import { PendingNavigationScope } from '@/components/pending-navigation'
import { QuestionReportPanel } from '@/components/question-report-panel'
import { RevisionAudioControl, RevisionAudioRefresh } from '@/components/revision-audio-control'
import { RevisionContentEditor } from '@/components/revision-content-editor'
import { RevisionLearningPriority } from '@/components/revision-learning-priority'
import {
  RevisionSectionEditor,
  type RevisionSectionEditorConfig,
} from '@/components/revision-section-editor'
import { RevisionTtsPanel } from '@/components/revision-tts-panel'
import { RevisionStatusBadge, TaskStatusBadge } from '@/components/status-badges'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from '@/components/ui/empty'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { WordDetailActions } from '@/components/word-detail-actions'
import {
  WordContentScopeSelect,
  WordDetailNavigation,
  WordRevisionSelect,
} from '@/components/word-detail-navigation'
import { WordDetailSheet } from '@/components/word-detail-sheet'
import {
  audioForContent,
  WordRevisionQuestions,
  WordRevisionReading,
} from '@/components/word-revision-reader'
import { getServerEnvironment } from '@/config/env'
import { formatDate, formatDateTime, formatExactDateTime } from '@/lib/format'
import { logger } from '@/lib/logger'
import { hasAdminPermission } from '@/modules/auth/roles'
import { requireAdminPermission } from '@/modules/auth/service'
import { countRevisionCardReadingLikes } from '@/modules/card-reading-likes/admin-service'
import {
  getAdminGeneratedContentForWord,
  listAdminGenerationRunsForWord,
} from '@/modules/content/generation/admin-service'
import { listLearningPurposes } from '@/modules/content/generation/learning-purpose-service'
import { loadWordPriorityScopes } from '@/modules/content/learning-priority/service'
import { loadRevisionQualityReport } from '@/modules/content/quality/report-service'
import {
  type QualityReportResult,
  qualityReportReturnHref,
} from '@/modules/content/quality/report-view'
import {
  getRevisionSectionForm,
  type RevisionSection,
} from '@/modules/content/revision-section-edit'
import {
  getRevisionEditableContent,
  getWordDetail,
  type WordRevisionListItem,
} from '@/modules/content/service'
import { listContentThemeOptions } from '@/modules/content/theme-service'
import { getRevisionTtsState } from '@/modules/content/tts/admin-query'
import { getActiveTtsExecutionPreview } from '@/modules/content/tts/governance-service'
import {
  listWordbookContentScopes,
  listWordGenerationProgress,
} from '@/modules/content/word-generation-query'
import { listContentLineQuestionReports } from '@/modules/question-reports/admin-service'

export const metadata: Metadata = { title: '词条详情' }

const revisionSourceLabels = {
  agent: 'Agent 生成',
  import: '导入',
  manual: '人工录入',
} as const

function revisionSource(revision: WordRevisionListItem): string {
  return revision.schemeTitle
    ? `方案：${revision.schemeTitle}`
    : revisionSourceLabels[revision.creationMethod]
}

const runStatusLabels = {
  pending: '等待处理',
  running: '生成中',
  succeeded: '已生成',
  failed: '失败',
  cancelled: '已取消',
} as const

export default async function WordDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ wordId: string }>
  searchParams: Promise<{
    revision?: string
    purpose?: string
    theme?: string
    returnTo?: string
    tab?: string
    question?: string
    translation?: string
  }>
}) {
  const [{ wordId }, query] = await Promise.all([params, searchParams])
  const returnHref = qualityReportReturnHref(query.returnTo) ?? '/dashboard/words'
  const session = await requireAdminPermission({ content: ['read'] })
  const actor = { adminUserId: session.user.id, role: session.user.role }
  const word = await getWordDetail(wordId, actor)
  if (!word) notFound()

  const progress = (await listWordGenerationProgress([word.id], undefined, actor))[word.id] ?? []
  const intendedScopes = (await listWordbookContentScopes([word.id], actor))[word.id] ?? []
  const contentScopes = [
    ...word.revisions,
    ...intendedScopes.filter(
      (scope) =>
        !word.revisions.some(
          (revision) =>
            revision.purposeId === scope.purposeId && revision.themeId === scope.themeId,
        ),
    ),
    ...progress
      .filter(
        (run) =>
          !word.revisions.some(
            (revision) => revision.purposeId === run.purposeId && revision.themeId === run.themeId,
          ),
      )
      .map((run) => ({
        purposeId: run.purposeId,
        purposeName: run.purposeName,
        themeId: run.themeId,
        themeName: run.themeName,
      })),
  ]
  const pendingScope = contentScopes.find(
    (scope) =>
      (!query.purpose || scope.purposeId === query.purpose) &&
      (!query.theme || scope.themeId === query.theme),
  )
  if ((query.purpose || query.theme) && !pendingScope) notFound()
  const environment = getServerEnvironment()
  const canUpdate = hasAdminPermission(session.user.role, { content: ['update'] })
  const canReadAudit = hasAdminPermission(session.user.role, { audit: ['read'] })
  const explicitRevision = query.revision
    ? word.revisions.find((row) => row.id === query.revision)
    : undefined
  if (query.revision && !explicitRevision) notFound()
  if (
    explicitRevision &&
    ((query.purpose && query.purpose !== explicitRevision.purposeId) ||
      (query.theme && query.theme !== explicitRevision.themeId))
  )
    notFound()
  const selectedRevision =
    explicitRevision ??
    word.revisions
      .filter(
        (row) =>
          (!query.purpose || row.purposeId === query.purpose) &&
          (!query.theme || row.themeId === query.theme),
      )
      .sort(
        (a, b) =>
          b.createdAt.getTime() - a.createdAt.getTime() || b.revisionNumber - a.revisionNumber,
      )[0]
  const scopeRevisions = selectedRevision
    ? word.revisions.filter(
        (row) =>
          row.purposeId === selectedRevision.purposeId && row.themeId === selectedRevision.themeId,
      )
    : []
  const [generationRuns, generatedContent, ttsExecution, purposeOptions, themeOptions] =
    await Promise.all([
      listAdminGenerationRunsForWord(word.id, actor, {
        purposeId: selectedRevision?.purposeId ?? query.purpose,
        themeId: selectedRevision?.themeId ?? query.theme,
      }),
      selectedRevision
        ? getAdminGeneratedContentForWord(word.id, actor, selectedRevision.id)
        : Promise.resolve(null),
      canUpdate
        ? getActiveTtsExecutionPreview(environment.APP_ENV, actor)
        : Promise.resolve({ mode: 'unavailable' } as const),
      listLearningPurposes(),
      listContentThemeOptions(actor),
    ])
  // ADR 0096: priority belongs to this purpose and theme, not to the Revision being viewed.
  const priorityScope = selectedRevision
    ? ((
        await loadWordPriorityScopes(
          [word.id],
          { purposeId: selectedRevision.purposeId, themeId: selectedRevision.themeId },
          actor,
        )
      ).get(word.id)?.[0] ?? null)
    : null
  // ADR 0097: likes follow the viewed Revision's reading text, read-only.
  const readingLikes = selectedRevision
    ? await countRevisionCardReadingLikes(selectedRevision.id, actor)
    : null
  const lineReports = selectedRevision
    ? await listContentLineQuestionReports(
        {
          wordId: word.id,
          purposeId: selectedRevision.purposeId,
          themeId: selectedRevision.themeId,
        },
        actor,
      )
    : []
  const openReportCounts: Record<string, number> = {}
  for (const report of lineReports) {
    if (report.status === 'open')
      openReportCounts[report.questionKey] = (openReportCounts[report.questionKey] ?? 0) + 1
  }
  const canCreate = hasAdminPermission(session.user.role, { content: ['create'] })
  const canGenerate =
    hasAdminPermission(session.user.role, { content: ['update'] }) &&
    environment.APP_ENV !== 'production'
  const canSubmit = hasAdminPermission(session.user.role, { content: ['submit_review'] })
  const canApprove = hasAdminPermission(session.user.role, { content: ['approve'] })
  const latestRevisionPurposes = new Set<string>()
  const currentRevisionIds = new Set<string>()
  for (const revision of word.revisions) {
    if (!latestRevisionPurposes.has(`${revision.purposeId}:${revision.themeId}`)) {
      latestRevisionPurposes.add(`${revision.purposeId}:${revision.themeId}`)
      currentRevisionIds.add(revision.id)
    }
  }
  const editableContent =
    generatedContent?.revisionStatus === 'draft' &&
    generatedContent.contentCompatibility === 'current' &&
    canUpdate
      ? await getRevisionEditableContent(generatedContent.revisionId, actor)
      : null
  const ttsState = generatedContent
    ? await getRevisionTtsState(generatedContent.revisionId, actor)
    : null

  const tab = query.tab === 'questions' || query.tab === 'history' ? query.tab : 'reading'
  const showTranslation = query.translation !== 'hide'
  const revisionId = selectedRevision?.id
  const visibleContent = generatedContent?.revisionId === revisionId ? generatedContent : null
  const visibleAudio = visibleContent ? ttsState : null
  let qualityView: QualityReportResult | undefined
  if (visibleContent && selectedRevision) {
    try {
      qualityView = await loadRevisionQualityReport(word.id, selectedRevision.id, actor)
    } catch (error) {
      logger.warn({ err: error, revisionId }, 'Content detail quality report read failed')
      qualityView = { status: 'error' }
    }
  }
  const pronunciationText = visibleContent?.package.lexical.pronunciationText
  // A slot the scheme does not require has no audio state to show.
  const pronunciationAudio = (
    [
      { slot: 'word.pronunciation.us', label: '美', text: pronunciationText?.us },
      { slot: 'word.pronunciation.uk', label: '英', text: pronunciationText?.uk },
    ] as const
  ).flatMap((item) => {
    const audio = audioForContent(visibleAudio, item.slot)
    return audio ? [{ ...item, audio }] : []
  })
  function sectionEditor(section: RevisionSection): RevisionSectionEditorConfig | undefined {
    if (!editableContent?.contentHash || editableContent.revisionId !== visibleContent?.revisionId)
      return undefined
    const form = getRevisionSectionForm(editableContent.modules, section)
    if (!form) return undefined
    return {
      form,
      contentHash: editableContent.contentHash,
      action: updateDraftRevisionSectionAction.bind(
        null,
        wordId,
        editableContent.revisionId,
        section,
      ),
    }
  }
  const senseEditors = Object.fromEntries(
    (visibleContent?.package.lexical.senses ?? []).map((sense) => [
      sense.senseKey,
      sectionEditor({ kind: 'sense', senseKey: sense.senseKey }),
    ]),
  )
  const questionEditors = Object.fromEntries(
    (visibleContent?.package.exercise.questions ?? []).map((question) => [
      question.questionKey,
      sectionEditor({ kind: 'question', questionKey: question.questionKey }),
    ]),
  )
  function detailHref(values: { revision?: string; tab?: string; question?: string }) {
    const params = new URLSearchParams()
    if (query.returnTo) params.set('returnTo', query.returnTo)
    if (selectedRevision) {
      params.set('purpose', selectedRevision.purposeId)
      params.set('theme', selectedRevision.themeId)
    }
    if (values.revision ?? revisionId) params.set('revision', values.revision ?? revisionId ?? '')
    params.set('tab', values.tab ?? tab)
    if (values.question) params.set('question', values.question)
    if (!showTranslation) params.set('translation', 'hide')
    return `/dashboard/words/${wordId}?${params}`
  }
  const renderRevisionActions = (revision: WordRevisionListItem, size: 'default' | 'sm' = 'sm') => {
    return (
      <div className="flex flex-wrap items-center gap-2">
        {canCreate &&
        !word.archivedAt &&
        revision.status === 'approved' &&
        currentRevisionIds.has(revision.id) ? (
          <ConfirmActionButton
            action={createWordRevisionAction.bind(null, word.id, revision.id)}
            label="新建手工版本"
            variant="outline"
            size={size}
            icon={size === 'default' ? <Plus aria-hidden="true" data-icon="inline-start" /> : null}
          />
        ) : null}
        {revision.status === 'draft' && canSubmit && revision.reviewReady ? (
          <RevisionTransitionButton
            action={submitWordRevisionAction.bind(null, revision.id, word.id)}
            label="提交审核"
            variant="default"
            size={size}
            icon={size === 'default' ? <Send aria-hidden="true" data-icon="inline-start" /> : null}
          />
        ) : null}
        {revision.status === 'in_review' && canApprove ? (
          <>
            <RevisionTransitionButton
              action={approveWordRevisionAction.bind(null, revision.id, word.id)}
              label="批准"
              variant="default"
              size={size}
              icon={
                size === 'default' ? <Check aria-hidden="true" data-icon="inline-start" /> : null
              }
            />
            <AlertConfirmButton
              action={returnWordRevisionAction.bind(null, revision.id, word.id)}
              triggerLabel="退回"
              triggerSize={size}
              triggerIcon={
                size === 'default' ? <Undo2 aria-hidden="true" data-icon="inline-start" /> : null
              }
              title="退回内容版本？"
              description="退回后该内容版本会回到草稿状态。"
              confirmLabel="确认退回"
              confirmVariant="destructive"
              notePlaceholder="退回原因（必填）"
              noteRequired
              triggerVariant="destructive"
            />
          </>
        ) : null}
      </div>
    )
  }
  const records = (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle>内容生成</CardTitle>
              <p className="mt-1 text-sm text-muted-foreground">
                在内容助手中确认词条、生成要求和模型，完成后可检查生成的内容草稿。
              </p>
            </div>
            {canGenerate && !word.archivedAt ? (
              <div className="flex flex-wrap gap-2">
                {generationRuns.some(
                  (run) => run.status === 'pending' || run.status === 'running',
                ) ? (
                  <Badge variant="status">
                    <BadgeDot
                      tone={
                        generationRuns.some((run) => run.status === 'running')
                          ? 'accent'
                          : 'neutral'
                      }
                      active
                    />
                    <BadgeLabel>任务处理中</BadgeLabel>
                  </Badge>
                ) : (
                  <Button variant="outline" render={<Link href="/dashboard/content-plans" />}>
                    <ClipboardPenLine aria-hidden="true" data-icon="inline-start" />
                    打开内容助手
                  </Button>
                )}
              </div>
            ) : null}
          </div>
        </CardHeader>
        <CardContent>
          {generationRuns.length === 0 ? (
            <p className="text-sm text-muted-foreground">尚未创建生成任务。</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>生成方案</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>运行方式</TableHead>
                  <TableHead>触发</TableHead>
                  <TableHead>创建时间</TableHead>
                  <TableHead>结果</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {generationRuns.map((run) => (
                  <TableRow key={run.runId}>
                    <TableCell>
                      <div className="font-medium">
                        Approved Scheme {run.approvedSchemeId.slice(0, 8)}
                      </div>
                    </TableCell>
                    <TableCell>
                      <TaskStatusBadge status={run.status} label={runStatusLabels[run.status]} />
                    </TableCell>
                    <TableCell>后台生成</TableCell>
                    <TableCell>{run.trigger === 'regenerate' ? '重新生成' : '首次生成'}</TableCell>
                    <TableCell className="text-muted-foreground tabular-nums">
                      {formatExactDateTime(run.createdAt)}
                    </TableCell>
                    <TableCell className="max-w-56 text-sm text-muted-foreground">
                      {run.revisionId ? (
                        <Link
                          href={detailHref({
                            revision: run.revisionId ?? undefined,
                            tab: 'reading',
                          })}
                          className="underline-offset-4 hover:underline"
                        >
                          查看生成内容
                        </Link>
                      ) : (
                        (run.errorMessage ?? '尚无结果')
                      )}
                      <details className="mt-2 text-xs">
                        <summary className="cursor-pointer text-muted-foreground">技术信息</summary>
                        <p className="mt-2 text-muted-foreground">
                          仅用于定位任务异常；内容运营请以上方状态和结果为准。
                        </p>
                        <dl className="mt-2 space-y-1 font-mono text-muted-foreground">
                          <div>Run：{run.runId}</div>
                          <div>Job：{run.jobId}</div>
                          <div>Approved Scheme：{run.approvedSchemeId}</div>
                          <div>
                            运行通道：{run.provider}/{run.model}
                          </div>
                        </dl>
                      </details>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>内容版本</CardTitle>
          </div>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>版本</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>学习用途</TableHead>
                <TableHead>备注</TableHead>
                <TableHead>创建</TableHead>
                <TableHead>送审</TableHead>
                <TableHead>批准</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {scopeRevisions.map((revision) => (
                <TableRow key={revision.id}>
                  <TableCell className="font-mono text-sm">
                    {revision.hasGeneratedContent ? (
                      <Link
                        href={detailHref({ revision: revision.id, tab: 'reading' })}
                        className="underline-offset-4 hover:underline"
                      >
                        v{revision.revisionNumber}
                      </Link>
                    ) : (
                      `v${revision.revisionNumber}`
                    )}
                  </TableCell>
                  <TableCell>
                    <RevisionStatusBadge status={revision.status} />
                  </TableCell>
                  <TableCell>{revision.purposeName ?? '未指定'}</TableCell>
                  <TableCell className="max-w-48 text-muted-foreground">
                    <p className="truncate">{revision.note ?? '—'}</p>
                    {revision.operatorNote ? (
                      <p className="mt-1 text-sm wrap-break-word text-foreground">
                        补充说明：{revision.operatorNote}
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-muted-foreground tabular-nums">
                    {revision.createdByName} · {formatDateTime(revision.createdAt)}
                  </TableCell>
                  <TableCell className="text-muted-foreground tabular-nums">
                    {revision.submittedAt ? formatDateTime(revision.submittedAt) : '—'}
                  </TableCell>
                  <TableCell className="text-muted-foreground tabular-nums">
                    {revision.approvedAt ? formatDateTime(revision.approvedAt) : '—'}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-2">
                      {renderRevisionActions(revision)}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {visibleContent ? (
        <details className="rounded-lg border p-4 text-sm">
          <summary className="cursor-pointer font-medium">技术信息</summary>
          <dl className="mt-4 grid gap-3 sm:grid-cols-2">
            <div>
              <dt className="text-muted-foreground">方案标识</dt>
              <dd className="wrap-anywhere">{visibleContent.run?.approvedSchemeId ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">内容哈希</dt>
              <dd className="wrap-anywhere">{visibleContent.contentHash}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">内容包</dt>
              <dd>{visibleContent.package.schemaVersion}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">输入快照</dt>
              <dd>{visibleContent.run?.inputSchemaVersion ?? '—'}</dd>
            </div>
          </dl>
        </details>
      ) : null}
    </div>
  )

  const page = (
    <PendingNavigationScope>
      <div data-slot="admin-page" className="mx-auto w-full max-w-7xl min-w-0 pb-6">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <Button variant="ghost" size="sm" render={<Link href={returnHref} />}>
            <ArrowLeft aria-hidden="true" data-icon="inline-start" />
            {returnHref.startsWith('/dashboard/tasks') ? '返回任务中心' : '返回内容管理'}
          </Button>
          <div className="flex max-w-full flex-wrap items-center gap-2">
            <WordDetailActions
              wordId={word.id}
              canReadAudit={canReadAudit}
              importOptions={
                canCreate && !word.archivedAt
                  ? { purposes: purposeOptions, themes: themeOptions }
                  : undefined
              }
            />
          </div>
        </div>
        <header className="pb-6">
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <h1
              lang="en"
              className="ctxa-type-word text-4xl font-bold tracking-tight wrap-anywhere sm:text-5xl"
            >
              {word.lemma}
            </h1>
            {word.archivedAt ? (
              <Badge variant="status">
                <BadgeDot />
                <BadgeLabel>已归档</BadgeLabel>
              </Badge>
            ) : null}
          </div>
          <QualityEvidence target="pronunciation">
            {visibleContent ? (
              pronunciationAudio.length > 0 || sectionEditor({ kind: 'pronunciation' }) ? (
                <div className="mt-3 [&>div]:justify-start">
                  <RevisionSectionEditor
                    key={revisionId}
                    editor={sectionEditor({ kind: 'pronunciation' })}
                    label="编辑发音"
                    fieldLayout="row"
                    heading={
                      pronunciationAudio.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                          {pronunciationAudio.map((item) => (
                            <div key={item.slot} className="flex min-w-0 items-center gap-2">
                              {pronunciationAudio.length > 1 ? (
                                <span className="shrink-0 text-sm text-muted-foreground">
                                  {item.label}
                                </span>
                              ) : null}
                              {item.text ? (
                                <span
                                  lang="en"
                                  className="min-w-0 text-lg text-muted-foreground wrap-anywhere sm:text-xl"
                                >
                                  {item.text}
                                </span>
                              ) : null}
                              <RevisionAudioControl
                                key={`${revisionId}:${item.slot}`}
                                item={item.audio}
                              />
                            </div>
                          ))}
                        </div>
                      ) : null
                    }
                  />
                </div>
              ) : null
            ) : null}
          </QualityEvidence>
          <p className="mt-3 text-sm text-muted-foreground">
            {word.createdByName} 创建 · 更新于{' '}
            <time className="tabular-nums" dateTime={word.updatedAt.toISOString()}>
              {formatDateTime(word.updatedAt)}
            </time>
          </p>
        </header>
        {selectedRevision || contentScopes.length > 0 ? (
          <section aria-label="内容范围" className="mb-6 grid gap-3 border-t pt-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="grid w-full min-w-0 gap-3 sm:w-auto sm:grid-cols-[11rem_11rem_auto]">
                <WordContentScopeSelect
                  purposeId={selectedRevision?.purposeId ?? pendingScope?.purposeId}
                  themeId={selectedRevision?.themeId ?? pendingScope?.themeId}
                  revisions={contentScopes}
                />
                {selectedRevision ? (
                  <WordRevisionSelect
                    value={selectedRevision.id}
                    options={scopeRevisions.map((revision) => {
                      const source = revisionSource(revision)
                      return {
                        value: revision.id,
                        label: `v${revision.revisionNumber}`,
                        status: revision.status,
                        source,
                        date: formatDate(revision.createdAt),
                        detail: `${source} · ${formatDateTime(revision.createdAt)}`,
                      }
                    })}
                    adornment={
                      visibleContent?.run?.provider === 'mock' ||
                      visibleContent?.contentCompatibility === 'historical' ? (
                        <>
                          {visibleContent.run?.provider === 'mock' ? (
                            <Badge variant="outline">
                              <BadgeLabel>Mock 内容</BadgeLabel>
                            </Badge>
                          ) : null}
                          {visibleContent.contentCompatibility === 'historical' ? (
                            <Badge variant="outline">
                              <BadgeLabel>历史内容</BadgeLabel>
                            </Badge>
                          ) : null}
                        </>
                      ) : null
                    }
                  />
                ) : null}
              </div>
              {selectedRevision ? (
                <div className="flex flex-wrap items-center gap-2">
                  {visibleAudio && visibleContent ? (
                    <WordDetailSheet
                      title="当前版本音频"
                      scrollBody={false}
                      description={`${word.lemma} · v${visibleContent.revisionNumber}`}
                      trigger={<Button variant="outline">音频操作</Button>}
                    >
                      <RevisionTtsPanel
                        wordId={word.id}
                        revisionId={visibleContent.revisionId}
                        state={visibleAudio}
                        canGenerate={canUpdate}
                        execution={ttsExecution}
                      />
                    </WordDetailSheet>
                  ) : null}
                  {editableContent && visibleContent ? (
                    <WordDetailSheet
                      title="编辑结构化内容"
                      scrollBody={false}
                      description={`${word.lemma} · v${visibleContent.revisionNumber}`}
                      trigger={<Button variant="outline">编辑内容</Button>}
                    >
                      <RevisionContentEditor
                        action={updateDraftRevisionContentAction.bind(
                          null,
                          word.id,
                          editableContent.revisionId,
                        )}
                        modules={editableContent.modules}
                      />
                    </WordDetailSheet>
                  ) : null}
                  {renderRevisionActions(selectedRevision, 'default')}
                </div>
              ) : null}
            </div>
            {selectedRevision ? null : (
              <Empty className="mt-1 border">
                <EmptyHeader>
                  <EmptyTitle>待生成本主题内容</EmptyTitle>
                  <EmptyDescription>已有写好的结构化内容时，可直接录入为草稿。</EmptyDescription>
                </EmptyHeader>
                {canCreate && !word.archivedAt ? (
                  <EmptyContent>
                    <ManualContentSheet
                      wordId={word.id}
                      purposes={purposeOptions}
                      themes={themeOptions}
                      defaultPurposeId={pendingScope?.purposeId}
                      defaultThemeId={pendingScope?.themeId}
                    />
                  </EmptyContent>
                ) : null}
              </Empty>
            )}
          </section>
        ) : null}
        {visibleContent ? <ContentQualitySummary /> : null}
        <section id="generated-content" aria-label="当前版本内容">
          <WordDetailNavigation
            tab={tab}
            questionCount={visibleContent?.package.exercise.questions.length ?? 0}
            openReportCount={lineReports.filter((report) => report.status === 'open').length}
            showTranslation={showTranslation}
          >
            {tab === 'history' ? (
              records
            ) : visibleContent ? (
              tab === 'reading' ? (
                <WordRevisionReading
                  content={visibleContent}
                  audio={visibleAudio}
                  showTranslation={showTranslation}
                  readingLikes={readingLikes}
                  priority={
                    selectedRevision ? (
                      <RevisionLearningPriority
                        wordId={word.id}
                        lemma={word.lemma}
                        scope={{
                          purposeId: selectedRevision.purposeId,
                          purposeName: selectedRevision.purposeName,
                          themeId: selectedRevision.themeId,
                          themeName: selectedRevision.themeName,
                        }}
                        value={priorityScope}
                        canEdit={canUpdate && !word.archivedAt}
                      />
                    ) : null
                  }
                  editors={{
                    senses: senseEditors,
                    reading: sectionEditor({ kind: 'reading' }),
                    related: sectionEditor({ kind: 'related' }),
                  }}
                />
              ) : (
                <WordRevisionQuestions
                  content={visibleContent}
                  editors={questionEditors}
                  audio={visibleAudio}
                  showTranslation={showTranslation}
                  questionKey={query.question}
                  href={(question) => detailHref({ tab: 'questions', question })}
                  openReportCounts={openReportCounts}
                  renderReports={(questionKey) => (
                    <QuestionReportPanel
                      reports={lineReports.filter((report) => report.questionKey === questionKey)}
                      wordId={word.id}
                      viewedRevisionId={visibleContent.revisionId}
                      viewedRevisionNumber={selectedRevision?.revisionNumber ?? 0}
                      canDispose={canApprove}
                      revisionHref={(revision) =>
                        detailHref({ revision, tab: 'questions', question: questionKey })
                      }
                    />
                  )}
                />
              )
            ) : (
              <Empty className="border">
                <EmptyTitle>当前版本还没有生成内容</EmptyTitle>
                <EmptyDescription>生成完成后，可在这里检查词义、阅读和练习题。</EmptyDescription>
                {canGenerate && !word.archivedAt ? (
                  <Button variant="outline" render={<Link href="/dashboard/content-plans" />}>
                    <ClipboardPenLine aria-hidden="true" data-icon="inline-start" />
                    打开内容助手
                  </Button>
                ) : null}
              </Empty>
            )}
          </WordDetailNavigation>
        </section>
        <RevisionAudioRefresh
          active={Boolean(
            visibleAudio?.items.some(
              (item) => item.status === 'pending' || item.status === 'running',
            ),
          )}
        />
      </div>
    </PendingNavigationScope>
  )
  return visibleContent && selectedRevision ? (
    <ContentQualityReportProvider
      key={`${selectedRevision.id}:${visibleContent.contentHash}:${qualityView && qualityView.status !== 'error' ? (qualityView.report?.id ?? 'unrated') : 'error'}`}
      wordId={word.id}
      revisionId={selectedRevision.id}
      initialView={qualityView}
      renderedHash={visibleContent.contentHash}
      returnTo={query.returnTo}
    >
      {page}
    </ContentQualityReportProvider>
  ) : (
    page
  )
}
