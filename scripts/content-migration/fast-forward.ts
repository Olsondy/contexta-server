export type RevisionImportDecision = 'insert' | 'update' | 'match' | 'changed'

export type RevisionLineage = { revisionIds: string[]; contentHashes: string[] }

/**
 * Fast-forward only, like git: the package content goes on top of the target's latest revision
 * of a content line only when that revision is a state the source line already went through.
 * A target revision that the source never held, or one the target edited itself, is changed.
 */
export function decideRevisionImport(input: {
  source: { id: string; contentHash: string | null; themeScopeRevisionId: string }
  lineage: RevisionLineage
  target: {
    id: string
    contentHash: string | null
    themeScopeRevisionId: string
    /** The target edited this revision's content in place after receiving it. */
    editedInTarget: boolean
  } | null
}): RevisionImportDecision {
  const { source, lineage, target } = input
  if (!target) return 'insert'
  const sameContent =
    source.contentHash === null
      ? target.id === source.id
      : target.contentHash === source.contentHash
  if (sameContent && target.themeScopeRevisionId === source.themeScopeRevisionId) return 'match'
  if (
    target.contentHash !== null &&
    (target.contentHash === source.contentHash ||
      lineage.contentHashes.includes(target.contentHash))
  )
    return 'update'
  if (lineage.revisionIds.includes(target.id) && !target.editedInTarget) return 'update'
  return 'changed'
}
