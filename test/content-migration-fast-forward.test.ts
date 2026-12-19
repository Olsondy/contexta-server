import { describe, expect, it } from 'vitest'
import { decideRevisionImport } from '../scripts/content-migration/fast-forward'

const scope = 'scope-1'
const source = { id: 'r4', contentHash: 'h4', themeScopeRevisionId: scope }
const lineage = { revisionIds: ['r1', 'r3', 'r4'], contentHashes: ['h1', 'h3'] }
const target = (
  values: Partial<{
    id: string
    contentHash: string | null
    themeScopeRevisionId: string
    editedInTarget: boolean
  }>,
) => ({
  id: 'r3',
  contentHash: 'h3',
  themeScopeRevisionId: scope,
  editedInTarget: false,
  ...values,
})

describe('content import fast-forward decision', () => {
  it('inserts a line the target does not hold', () => {
    expect(decideRevisionImport({ source, lineage, target: null })).toBe('insert')
  })

  it('matches only when the target latest holds the package content in the same scope', () => {
    expect(decideRevisionImport({ source, lineage, target: target({ contentHash: 'h4' }) })).toBe(
      'match',
    )
    expect(
      decideRevisionImport({
        source,
        lineage,
        target: target({ contentHash: 'h4', themeScopeRevisionId: 'scope-0' }),
      }),
    ).toBe('update')
  })

  it('fast-forwards a target whose latest content is an earlier local state', () => {
    expect(decideRevisionImport({ source, lineage, target: target({}) })).toBe('update')
    expect(decideRevisionImport({ source, lineage, target: target({ contentHash: 'h1' }) })).toBe(
      'update',
    )
  })

  it('fast-forwards an unedited target revision that was edited in place locally', () => {
    expect(
      decideRevisionImport({ source, lineage, target: target({ id: 'r4', contentHash: 'h-old' }) }),
    ).toBe('update')
    expect(
      decideRevisionImport({
        source,
        lineage,
        target: target({ id: 'r4', contentHash: 'h-old', editedInTarget: true }),
      }),
    ).toBe('changed')
  })

  it('reports content the target changed or diverged on', () => {
    expect(
      decideRevisionImport({
        source,
        lineage,
        target: target({ id: 'r5-target', contentHash: 'h5-target' }),
      }),
    ).toBe('changed')
    expect(
      decideRevisionImport({
        source,
        lineage,
        target: target({ id: 'r5-target', contentHash: null }),
      }),
    ).toBe('changed')
  })

  it('matches legacy content without a hash by revision identity', () => {
    const legacy = { ...source, contentHash: null }
    expect(decideRevisionImport({ source: legacy, lineage, target: target({ id: 'r4' }) })).toBe(
      'match',
    )
  })
})
