import type { AdminRole } from '@/modules/auth/roles'

export const revisionStatuses = ['draft', 'in_review', 'approved'] as const
export type RevisionStatus = (typeof revisionStatuses)[number]

export type RevisionTransition = 'submit_review' | 'return_to_draft' | 'approve'

export class RevisionTransitionError extends Error {
  constructor(
    message: string,
    readonly code: 'INVALID_REVISION_TRANSITION' | 'INSUFFICIENT_REVISION_PERMISSION',
  ) {
    super(message)
    this.name = 'RevisionTransitionError'
  }
}

const transitionMap: Record<RevisionStatus, Partial<Record<RevisionTransition, RevisionStatus>>> = {
  draft: {
    submit_review: 'in_review',
  },
  in_review: {
    return_to_draft: 'draft',
    approve: 'approved',
  },
  approved: {},
}

export function transitionRevisionStatus(input: {
  status: RevisionStatus
  transition: RevisionTransition
  actorRole: AdminRole
}): RevisionStatus {
  const nextStatus = transitionMap[input.status][input.transition]
  if (!nextStatus) {
    throw new RevisionTransitionError(
      `Cannot apply ${input.transition} to a ${input.status} revision`,
      'INVALID_REVISION_TRANSITION',
    )
  }

  if (
    (input.transition === 'approve' || input.transition === 'return_to_draft') &&
    input.actorRole === 'editor'
  ) {
    throw new RevisionTransitionError(
      'Editors cannot approve or return revisions',
      'INSUFFICIENT_REVISION_PERMISSION',
    )
  }

  return nextStatus
}
