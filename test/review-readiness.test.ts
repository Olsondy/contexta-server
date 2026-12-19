import { expect, it, vi } from 'vitest'
import type { DbHandle } from '@/modules/audit/service'

vi.mock('@/db/client', () => ({ db: {} }))
vi.mock('@/modules/content/revision-content-service', () => ({
  loadRevisionContentPackages: vi.fn(async () => new Map()),
  revisionContentHash: vi.fn(),
}))
vi.mock('@/modules/content/release/snapshot-builder', () => ({
  buildReleaseContentSnapshots: vi.fn(async () => new Map()),
}))

it('keeps an archived theme out of review blockers for existing content', async () => {
  const rows = [
    [
      {
        id: 'revision',
        wordId: 'word',
        purposeId: 'purpose',
        themeId: 'theme',
        themeArchivedAt: new Date(),
        wordArchivedAt: null,
        creationMethod: 'manual',
        contentStandardKey: 'standard',
        contentStandardVersion: '1',
        contentHash: null,
      },
    ],
    [{ id: 'revision', wordId: 'word', purposeId: 'purpose', themeId: 'theme' }],
    [],
  ]
  const handle = {
    select: vi.fn(() => {
      const result = Promise.resolve(rows.shift())
      const chain = Object.assign(result, {
        from: () => chain,
        innerJoin: () => chain,
        where: () => chain,
        orderBy: () => result,
      })
      return chain
    }),
  }
  const { loadReviewReadiness } = await import('@/modules/content/review-readiness')
  const readiness = (await loadReviewReadiness(['revision'], handle as unknown as DbHandle)).get(
    'revision',
  )
  expect(readiness?.reasons).toEqual(['content_missing'])
  expect(readiness?.reasons).not.toContain('content_owner_unavailable')
})
