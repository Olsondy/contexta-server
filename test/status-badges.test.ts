import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ReleaseStatusBadge, RevisionStatusBadge } from '@/components/status-badges'

describe('status badge presentation', () => {
  it('centers CJK labels in a neutral status badge with vertical padding', () => {
    const html = renderToStaticMarkup(createElement(RevisionStatusBadge, { status: 'in_review' }))

    expect(html).toContain('data-slot="badge-label"')
    expect(html).toContain('lang="zh-CN"')
    expect(html).toContain('group-data-[variant=status]/badge:translate-y-0')
    expect(html).toContain('leading-none')
    expect(html).toContain('gap-1.5')
    expect(html).toContain('py-1')
    expect(html).toContain('data-variant="status"')
    expect(html).toContain('bg-card')
    expect(html).toContain('[&amp;&gt;svg]:size-3')
    expect(html).not.toContain('size-3.5!')
  })

  it('pairs revision wording with a static semantic dot', () => {
    const draft = renderToStaticMarkup(createElement(RevisionStatusBadge, { status: 'draft' }))
    const inReview = renderToStaticMarkup(
      createElement(RevisionStatusBadge, { status: 'in_review' }),
    )
    const approved = renderToStaticMarkup(
      createElement(RevisionStatusBadge, { status: 'approved' }),
    )

    expect(draft).toContain('草稿')
    expect(draft).toContain('bg-muted-foreground/70')
    expect(inReview).toContain('待审核')
    expect(inReview).toContain('bg-warning/70')
    expect(approved).toContain('已批准')
    expect(approved).toContain('bg-success/70')
    for (const html of [draft, inReview, approved]) {
      expect(html).toContain('data-slot="badge-dot"')
      expect(html).not.toContain('<svg')
      expect(html).not.toContain('data-slot="badge-ripple"')
    }
  })

  it('renders an active release with a static success dot', () => {
    const html = renderToStaticMarkup(createElement(ReleaseStatusBadge, { status: 'active' }))

    expect(html).toContain('生效中')
    expect(html).toContain('bg-success/70')
    expect(html).not.toContain('data-slot="badge-ripple"')
    expect(html).not.toContain('<svg')
  })
})
