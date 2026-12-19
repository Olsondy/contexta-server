import { describe, expect, it } from 'vitest'
import { collapseModelRemovalChanges } from '@/modules/content/generation/governance-audit'

describe('model removal configuration records', () => {
  it('presents a removal and its internal version copies as one operation without changing raw facts', () => {
    const removed = { action: 'generation.model.removed', requestId: 'remove-1' }
    const raw = [
      removed,
      { action: 'generation.provider.updated', requestId: 'remove-1' },
      { action: 'generation.model_version.created', requestId: 'remove-1' },
      { action: 'generation.model_version.created', requestId: 'remove-1' },
      { action: 'generation.provider_version.created', requestId: 'remove-1' },
    ]
    expect(collapseModelRemovalChanges(raw)).toEqual([removed])
    expect(raw).toHaveLength(5)
  })

  it('keeps genuine additions and unrelated operations even when they are adjacent', () => {
    const removal = { action: 'generation.model.removed', requestId: 'remove-1' }
    const addition = { action: 'generation.model_version.created', requestId: 'add-1' }
    const check = { action: 'generation.provider_connection.checked', requestId: 'remove-1' }
    const records = [removal, addition, check]
    expect(collapseModelRemovalChanges(records)).toEqual(records)
  })

  it('does not infer grouping when a request identifier or parent operation is missing', () => {
    const records = [
      { action: 'generation.model.removed', requestId: null },
      { action: 'generation.model_version.created', requestId: null },
      { action: 'generation.model_version.created', requestId: 'older-page' },
    ]
    expect(collapseModelRemovalChanges(records)).toEqual(records)
  })

  it('preserves the ordering of separate removals', () => {
    const latest = { action: 'generation.model.removed', requestId: 'remove-2' }
    const earlier = { action: 'generation.model.removed', requestId: 'remove-1' }
    expect(
      collapseModelRemovalChanges([
        latest,
        { action: 'generation.model_version.created', requestId: 'remove-2' },
        earlier,
        { action: 'generation.model_version.created', requestId: 'remove-1' },
      ]),
    ).toEqual([latest, earlier])
  })
})
