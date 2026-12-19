import { describe, expect, it } from 'vitest'
import { planWordbookBulkActions } from '@/components/wordbook-list-selection'

const book = (
  id: string,
  extra: Partial<Parameters<typeof planWordbookBulkActions>[0][number]> = {},
) => ({
  id,
  name: id,
  accessTier: 'free' as const,
  archivedAt: null,
  archiveBlock: null,
  ...extra,
})

describe('wordbook bulk action plan', () => {
  it('counts only the wordbooks each action would change', () => {
    const plan = planWordbookBulkActions([
      book('free'),
      book('paid', { accessTier: 'paid' }),
      book('published', { archiveBlock: 'published' }),
      book('drafted', { archiveBlock: 'release_draft' }),
      book('archived', { archivedAt: new Date(), archiveBlock: 'published' }),
    ])
    const ids = (items: { id: string }[]) => items.map((item) => item.id)

    expect(ids(plan.paid)).toEqual(['free', 'published', 'drafted', 'archived'])
    expect(ids(plan.free)).toEqual(['paid'])
    expect(ids(plan.archive)).toEqual(['free', 'paid'])
    expect(ids(plan.archiveBlocked)).toEqual(['published', 'drafted'])
    expect(ids(plan.restore)).toEqual(['archived'])
  })
})
