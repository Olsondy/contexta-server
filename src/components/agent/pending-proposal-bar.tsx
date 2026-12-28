'use client'

import { type RefObject, useEffect, useState } from 'react'
import { agentProposalAnchorId } from '@/components/agent/agent-proposal-card'
import { Button } from '@/components/ui/button'

/** Two thresholds, so resting near the edge does not make the bar flicker. */
export function proposalNeedsReminder(shown: boolean, visibleShare: number) {
  return shown ? visibleShare <= 0.35 : visibleShare < 0.15
}

/** Leads back to a proposal that waits outside the view. It never confirms anything itself. */
export function PendingProposalBar({
  proposalId,
  title,
  viewportRef,
  contentRef,
  onNavigate,
}: {
  proposalId: string
  title: string
  viewportRef: RefObject<HTMLElement | null>
  contentRef: RefObject<HTMLElement | null>
  onNavigate: () => void
}) {
  const [shown, setShown] = useState(false)

  useEffect(() => {
    const viewport = viewportRef.current
    const content = contentRef.current
    if (!viewport || !content) return
    function measure() {
      const card = document.getElementById(agentProposalAnchorId(proposalId))
      if (!viewport || !card) {
        setShown(false)
        return
      }
      const view = viewport.getBoundingClientRect()
      const box = card.getBoundingClientRect()
      if (!view.height || !box.height) return
      const visible = Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top)
      const share = visible / Math.min(box.height, view.height)
      setShown((current) => proposalNeedsReminder(current, share))
    }
    measure()
    viewport.addEventListener('scroll', measure, { passive: true })
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    observer.observe(content)
    return () => {
      viewport.removeEventListener('scroll', measure)
      observer.disconnect()
    }
  }, [proposalId, viewportRef, contentRef])

  if (!shown) return null

  function showProposal() {
    const card = document.getElementById(agentProposalAnchorId(proposalId))
    if (!card) return
    onNavigate()
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    card.scrollIntoView({ block: 'start', behavior: reduced ? 'auto' : 'smooth' })
    card.focus({ preventScroll: true })
  }

  return (
    <div
      data-slot="pending-proposal-bar"
      className="absolute inset-x-0 bottom-full z-10 mb-2 flex animate-in items-center gap-3 rounded-xl border bg-card py-2 pr-2 pl-4 text-sm shadow-composer duration-(--duration-reveal) ease-(--ease-out) fade-in-0 motion-safe:slide-in-from-bottom-4"
    >
      <p className="min-w-0 flex-1 truncate">
        <span className="font-semibold">等待确认</span> · {title}
      </p>
      <Button type="button" variant="outline" size="sm" onClick={showProposal}>
        查看方案
      </Button>
    </div>
  )
}
