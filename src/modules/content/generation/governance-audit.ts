type ConfigurationChange = {
  action: string
  requestId: string | null
}

const modelRemovalCopies = new Set([
  'generation.provider_version.created',
  'generation.model_version.created',
  'generation.provider.updated',
])

/**
 * Keep raw audit facts intact while presenting a model removal, or a model checklist save, as one
 * operation: the version copies it caused are hidden behind the removal or the summary record.
 */
export function collapseModelRemovalChanges<T extends ConfigurationChange>(
  changes: readonly T[],
): T[] {
  const removals = new Set(
    changes
      .filter((change) => change.action === 'generation.model.removed' && change.requestId)
      .map((change) => change.requestId),
  )
  const syncs = new Set(
    changes
      .filter((change) => change.action === 'generation.provider_models.synced' && change.requestId)
      .map((change) => change.requestId),
  )
  return changes.filter((change) => {
    if (!change.requestId) return true
    // Not a consequence of the model change: the operator set it in the same save.
    if (change.action === 'generation.provider.concurrency_updated') return true
    if (syncs.has(change.requestId)) return change.action === 'generation.provider_models.synced'
    return !removals.has(change.requestId) || !modelRemovalCopies.has(change.action)
  })
}
