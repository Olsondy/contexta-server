'use client'

import { ChevronRight } from 'lucide-react'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { type ComponentProps, type ReactNode, useContext, useEffect, useRef, useState } from 'react'
import { readContentQualityReportAction } from '@/app/dashboard/actions/content-quality'
import { ContentQualityContext as Context } from '@/components/content-quality-evidence'
import { QualityGrade } from '@/components/quality-grade'
import { SheetActions, SheetBody } from '@/components/sheet-layout'
import { Button } from '@/components/ui/button'
import {
  createSheetHandle,
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { formatDateTime } from '@/lib/format'
import { qualityActionLabel } from '@/modules/content/quality/presentation'
import {
  bindQualityReport,
  downgradeReason,
  type QualityReportResult,
  type QualityReportView,
  qualityEvidenceHref,
  reportSummary,
  severityLabel,
} from '@/modules/content/quality/report-view'

export function ContentQualityReportProvider({
  wordId,
  revisionId,
  initialView,
  renderedHash,
  returnTo,
  children,
}: {
  wordId: string
  revisionId: string
  initialView?: QualityReportResult
  renderedHash?: string
  returnTo?: string
  children: ReactNode
}) {
  const query = useSearchParams()
  const pathname = usePathname()
  const [isOpen, setOpen] = useState(false)
  const [handle] = useState(createSheetHandle)
  const [view, setView] = useState<QualityReportResult | null>(
    initialView ? bindQualityReport(initialView, renderedHash) : null,
  )
  const [loading, setLoading] = useState(false)
  const request = useRef(0)
  useEffect(
    () => () => {
      request.current++
    },
    [],
  )
  async function load() {
    const token = ++request.current
    setLoading(true)
    try {
      const result = await readContentQualityReportAction(wordId, revisionId)
      if (request.current === token) setView(bindQualityReport(result, renderedHash))
    } catch {
      if (request.current === token) setView({ status: 'error' })
    } finally {
      if (request.current === token) setLoading(false)
    }
  }
  function open() {
    setOpen(true)
    void load()
  }
  const activeView = view?.status !== 'error' ? view : null
  const selected =
    activeView?.status === 'ready' &&
    pathname === `/dashboard/words/${activeView.scope.wordId}` &&
    query.get('revision') === activeView.scope.revisionId &&
    query.get('purpose') === activeView.scope.purposeId &&
    query.get('theme') === activeView.scope.themeId &&
    activeView.report?.id === query.get('qualityReport') &&
    /^\d+$/u.test(query.get('qualityFinding') ?? '')
      ? activeView.report.findings.find(
          (f) =>
            String(f.index) === query.get('qualityFinding') &&
            (!f.target?.questionKey || f.target.questionKey === query.get('question')),
        )
      : undefined
  const focused = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!isOpen || !selected) return
    const token = requestAnimationFrame(() => {
      const target = focused.current?.querySelector<HTMLElement>(
        `[data-finding-index="${selected.index}"]`,
      )
      target?.scrollIntoView({ block: 'nearest' })
      target?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(token)
  }, [isOpen, selected])
  return (
    <Context.Provider value={{ view, loading, selected, open, handle }}>
      {/* The page stays outside the Sheet root: Base UI treats a Sheet or Dialog rendered inside
          another root as nested and leaves out its backdrop, so the detail page's own drawers
          would open without an overlay. Report triggers reach this Sheet through the handle. */}
      {children}
      <Sheet
        handle={handle}
        open={isOpen}
        onOpenChange={(value) => {
          if (value) open()
          else setOpen(false)
        }}
      >
        <SheetContent
          className="min-h-0 overflow-hidden data-[side=right]:w-full sm:max-w-[600px]"
          finalFocus={() => document.getElementById('quality-evidence') ?? true}
        >
          <SheetHeader>
            <SheetTitle>质检报告</SheetTitle>
            <SheetDescription>
              {activeView
                ? `${activeView.scope.lemma} · ${activeView.scope.purposeName} · ${activeView.scope.themeName} · v${activeView.scope.revisionNumber}`
                : '当前内容版本的质量检查结果'}
            </SheetDescription>
          </SheetHeader>
          <SheetBody ref={focused} aria-busy={loading}>
            {!view ? (
              <div aria-label="正在读取质检报告" role="status" className="space-y-4">
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-32 w-full" />
                <span className="sr-only">正在读取质检报告…</span>
              </div>
            ) : (
              <ContentQualityReportBody
                view={view}
                loading={loading}
                onRetry={() => void load()}
                returnTo={returnTo}
              />
            )}
          </SheetBody>
          <SheetActions>
            <SheetClose render={<Button variant="outline" />}>关闭报告</SheetClose>
          </SheetActions>
        </SheetContent>
      </Sheet>
    </Context.Provider>
  )
}

export function ContentQualityReason({
  wordId,
  revisionId,
  returnTo,
  label,
}: {
  wordId: string
  revisionId: string
  returnTo?: string
  label?: string
}) {
  return (
    <ContentQualityReportProvider wordId={wordId} revisionId={revisionId} returnTo={returnTo}>
      <ContentQualityReportTrigger
        aria-label={label}
        render={
          <Button
            variant="ghost"
            size="sm"
            className="cursor-pointer text-accent-strong underline underline-offset-4"
          />
        }
      >
        查看原因
      </ContentQualityReportTrigger>
    </ContentQualityReportProvider>
  )
}

/** Opens the report Sheet of the nearest `ContentQualityReportProvider`. */
function ContentQualityReportTrigger(props: Omit<ComponentProps<typeof SheetTrigger>, 'handle'>) {
  const context = useContext(Context)
  return <SheetTrigger handle={context?.handle} {...props} />
}

export function ContentQualitySummary() {
  const context = useContext(Context)
  if (!context?.view) return null
  const { view } = context
  const report = view.status === 'ready' ? view.report : null
  return (
    <section
      aria-label="质量摘要"
      data-quality-status={view.status}
      className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/30 px-4 py-3"
    >
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
        <span className="text-muted-foreground">内容质量</span>
        {report ? (
          <QualityGrade
            quality={{
              grade: report.grade,
              action: report.action,
              majorCount: report.findings.filter((f) => f.severity === 'major').length,
            }}
          />
        ) : (
          <span>
            {view.status === 'stale' ? '等待重算' : view.status === 'error' ? '读取失败' : '未评级'}
          </span>
        )}
        <span>{reportSummary(view)}</span>
      </div>
      <ContentQualityReportTrigger render={<Button variant="ghost" size="sm" />}>
        {context.selected ? '返回质检报告' : '查看质检报告'}
        <ChevronRight aria-hidden="true" data-icon="inline-end" />
      </ContentQualityReportTrigger>
    </section>
  )
}

/** A stored-report view shared by the Sheet and its isolated state/SSR checks. */
export function ContentQualityReportBody({
  view,
  loading = false,
  onRetry,
  returnTo,
}: {
  view: QualityReportResult
  loading?: boolean
  onRetry: () => void
  returnTo?: string
}) {
  if (view.status === 'error')
    return (
      <div role="alert" className="space-y-4">
        <h3 className="font-medium">暂时无法读取质检报告</h3>
        <p className="text-sm leading-7 text-muted-foreground">内容仍可查看。请重试读取报告。</p>
        <Button variant="outline" size="sm" disabled={loading} onClick={onRetry}>
          {loading ? '正在读取…' : '重试读取'}
        </Button>
      </div>
    )
  if (view.status === 'unrated')
    return (
      <div role="status" className="space-y-3">
        <h3 className="font-medium">内容已生成，等待首次评级</h3>
        <p className="text-sm leading-7 text-muted-foreground">
          评级完成后，可在这里查看等级、问题和处理建议。
        </p>
        <Button variant="outline" size="sm" disabled={loading} onClick={onRetry}>
          {loading ? '正在读取…' : '刷新报告'}
        </Button>
      </div>
    )
  const report = view.report
  if (!report) return null
  if (view.status === 'stale')
    return (
      <div className="space-y-5" role="status">
        <div className="space-y-3">
          <h3 className="font-medium">{reportSummary(view)}</h3>
          <p className="text-sm leading-7 text-muted-foreground">
            上次评级 {report.grade}。该报告已不适用于当前内容，重算完成后再查看问题与定位原文。
          </p>
          {view.contentChanged && view.rulesChanged ? (
            <p className="text-sm text-muted-foreground">内容与检查规则均已更新。</p>
          ) : null}
        </div>
        <Button variant="outline" size="sm" disabled={loading} onClick={onRetry}>
          {loading ? '正在读取…' : '刷新报告'}
        </Button>
        <ReportMetadata view={view} />
      </div>
    )
  return (
    <div className="space-y-7" data-quality-status="ready">
      <section aria-label="评级结论" className="space-y-3">
        <div className="flex items-baseline gap-4">
          <span className="text-3xl font-semibold">
            <QualityGrade
              quality={{
                grade: report.grade,
                action: report.action,
                majorCount: report.findings.filter((f) => f.severity === 'major').length,
              }}
            />
          </span>
          <span className="font-medium">{qualityActionLabel[report.action]}</span>
        </div>
        <p className="text-sm leading-7">{reportSummary(view)}</p>
      </section>
      <section aria-label="降级原因" className="space-y-3 border-t pt-5">
        <h3 className="text-sm font-semibold">{report.grade === 'A' ? '检查摘要' : '降级原因'}</h3>
        <p className="text-sm leading-7">{downgradeReason(view)}</p>
        <details className="text-sm text-muted-foreground">
          <summary className="w-fit cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring">
            等级如何判定
          </summary>
          <p className="mt-2 leading-7">
            A 建议抽查；B 建议快速复核；C 需逐项校对或局部修改；D 需重新生成或局部修改；F
            必须修复。确定性重大问题会限制等级最高为 C。评级供人工审核参考。
          </p>
        </details>
      </section>
      <section aria-label="问题列表" className="space-y-4 border-t pt-5">
        <div className="flex flex-wrap justify-between gap-2 text-sm">
          <h3 className="font-semibold">问题列表 · {report.findings.length}</h3>
          <p className="text-muted-foreground">
            {(['blocker', 'major', 'minor', 'hint'] as const)
              .map(
                (s) =>
                  `${severityLabel[s]} ${report.findings.filter((f) => f.severity === s).length}`,
              )
              .join(' · ')}
          </p>
        </div>
        {!report.findings.length ? (
          <p className="rounded-lg bg-muted/40 p-4 text-sm leading-7">
            本次未发现规则问题，可继续阅读并按审核流程抽查。
          </p>
        ) : (
          report.findings.map((finding) => {
            const href = qualityEvidenceHref(view, finding, returnTo)
            return (
              <article
                key={finding.index}
                data-finding-index={finding.index}
                tabIndex={-1}
                className="space-y-4 rounded-lg border p-4 focus-visible:outline-2 focus-visible:outline-ring"
              >
                <header className="space-y-2">
                  <h4 className="font-medium">{finding.title}</h4>
                  <p className="text-xs text-muted-foreground">
                    {severityLabel[finding.severity]} ·{' '}
                    {finding.kind === 'determinate' ? '确定性' : '启发式'}
                    {finding.target ? ` · ${finding.target.label}` : ''}
                  </p>
                  <p className="text-sm leading-7 text-muted-foreground">{finding.messageZh}</p>
                </header>
                <div className="space-y-2">
                  <h5 className="text-sm font-medium text-muted-foreground">原文证据</h5>
                  <blockquote className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-md bg-muted/50 px-3 py-3 text-sm leading-7 wrap-anywhere">
                    {finding.evidence || '未记录原文片段，请结合问题说明核实。'}
                  </blockquote>
                </div>
                <div>
                  <h5 className="text-sm font-medium text-muted-foreground">处理建议</h5>
                  <p className="mt-2 text-sm leading-7">{finding.suggestion}</p>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
                  <details className="text-xs text-muted-foreground">
                    <summary className="cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring">
                      规则与位置
                    </summary>
                    <p className="mt-2 font-mono wrap-anywhere">{finding.ruleId}</p>
                    <p className="mt-1 wrap-anywhere">
                      {Object.entries(finding.locator)
                        .map(([k, v]) => `${k}: ${v}`)
                        .join(' · ')}
                    </p>
                  </details>
                  {href ? (
                    <SheetClose
                      render={
                        <Button
                          variant="outline"
                          size="sm"
                          render={<Link href={href} scroll={false} />}
                        />
                      }
                    >
                      定位原文
                      <ChevronRight aria-hidden="true" data-icon="inline-end" />
                    </SheetClose>
                  ) : (
                    <span className="text-xs text-muted-foreground">
                      该问题没有可定位的原文字段
                    </span>
                  )}
                </div>
              </article>
            )
          })
        )}
      </section>
      <ReportMetadata view={view} />
    </div>
  )
}

function ReportMetadata({ view }: { view: QualityReportView }) {
  const report = view.report
  return (
    <footer className="space-y-3 border-t pt-5 text-sm leading-7 text-muted-foreground">
      <p>报告对应当前用途、主题与 v{view.scope.revisionNumber}。</p>
      <details>
        <summary className="w-fit cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring">
          检查信息
        </summary>
        <p className="mt-2">{report?.rulesetVersion}</p>
        <p className="tabular-nums">
          {report?.createdAt ? formatDateTime(new Date(report.createdAt)) : null}
        </p>
      </details>
    </footer>
  )
}
