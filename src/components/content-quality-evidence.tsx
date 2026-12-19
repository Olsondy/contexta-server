'use client'

import { createContext, type ReactNode, useContext, useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import type { SheetHandle } from '@/components/ui/sheet'
import { cn } from '@/lib/utils'
import type { QualityReportResult, ReportFinding } from '@/modules/content/quality/report-view'

export const ContentQualityContext = createContext<{
  view: QualityReportResult | null
  loading: boolean
  selected?: ReportFinding
  open: () => void
  /** Connects report triggers in the page to the report Sheet, which is not their ancestor. */
  handle?: SheetHandle
} | null>(null)

/** Highlights the original visible section, never unrelated content or an outdated snapshot. */
export function QualityEvidence({
  target,
  children,
  className,
}: {
  target: string
  children: ReactNode
  className?: string
}) {
  const context = useContext(ContentQualityContext)
  const ref = useRef<HTMLDivElement>(null)
  const active = Boolean(
    context?.view?.status === 'ready' && context.selected?.target?.id === target,
  )
  const selectedIndex = context?.selected?.index
  useEffect(() => {
    if (!active || selectedIndex === undefined) return
    // A comparison may be inside a collapsed, native details element.
    for (let parent = ref.current?.parentElement; parent; parent = parent.parentElement)
      if (parent instanceof HTMLDetailsElement) parent.open = true
    const token = requestAnimationFrame(() => {
      ref.current?.scrollIntoView({ block: 'center' })
      ref.current?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(token)
  }, [active, selectedIndex])
  return (
    <div
      ref={ref}
      id={active ? 'quality-evidence' : undefined}
      tabIndex={active ? -1 : undefined}
      data-quality-evidence={active ? target : undefined}
      className={cn(
        className,
        active &&
          'scroll-mt-24 rounded-md bg-warning/10 p-3 ring-1 ring-warning focus-visible:outline-2 focus-visible:outline-ring',
      )}
    >
      {children}
      {active ? (
        <Button variant="ghost" size="sm" className="mt-2" onClick={() => context?.open()}>
          返回质检报告
        </Button>
      ) : null}
    </div>
  )
}

/** Exact text evidence is marked when present; otherwise the containing original field is highlighted. */
export function QualityEvidenceText({ target, text }: { target: string; text: string }) {
  const context = useContext(ContentQualityContext)
  const finding = context?.view?.status === 'ready' ? context.selected : undefined
  if (!finding?.evidence || finding.target?.id !== target || !text.includes(finding.evidence))
    return <>{text}</>
  const index = text.indexOf(finding.evidence)
  return (
    <>
      {text.slice(0, index)}
      <mark className="rounded-sm bg-warning/15 px-0.5 text-foreground">{finding.evidence}</mark>
      {text.slice(index + finding.evidence.length)}
    </>
  )
}
