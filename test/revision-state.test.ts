import { describe, expect, it } from 'vitest'
import { RevisionTransitionError, transitionRevisionStatus } from '@/modules/content/revision-state'

describe('revision transitions', () => {
  it('allows editors to submit a draft for review', () => {
    expect(
      transitionRevisionStatus({
        status: 'draft',
        transition: 'submit_review',
        actorRole: 'editor',
      }),
    ).toBe('in_review')
  })

  it('allows publishers to approve an in-review revision', () => {
    expect(
      transitionRevisionStatus({
        status: 'in_review',
        transition: 'approve',
        actorRole: 'publisher',
      }),
    ).toBe('approved')
  })

  it('does not allow editors to approve revisions', () => {
    expect(() =>
      transitionRevisionStatus({
        status: 'in_review',
        transition: 'approve',
        actorRole: 'editor',
      }),
    ).toThrowError(RevisionTransitionError)
  })

  it('keeps approved revisions immutable', () => {
    expect(() =>
      transitionRevisionStatus({
        status: 'approved',
        transition: 'return_to_draft',
        actorRole: 'admin',
      }),
    ).toThrowError(RevisionTransitionError)
  })
})
