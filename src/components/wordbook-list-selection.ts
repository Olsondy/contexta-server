import type { WordbookArchiveBlock } from '@/modules/content/generation/wordbook-service'

export type SelectableWordbook = {
  id: string
  name: string
  accessTier: 'free' | 'paid'
  archivedAt: Date | null
  archiveBlock: WordbookArchiveBlock | null
}

/**
 * What each bulk action would change among the selected wordbooks. Books already in the target
 * state are left out; active books that cannot be archived are listed apart with their reason.
 */
export function planWordbookBulkActions<T extends SelectableWordbook>(selected: readonly T[]) {
  const active = selected.filter((wordbook) => !wordbook.archivedAt)
  return {
    paid: selected.filter((wordbook) => wordbook.accessTier !== 'paid'),
    free: selected.filter((wordbook) => wordbook.accessTier !== 'free'),
    archive: active.filter((wordbook) => !wordbook.archiveBlock),
    archiveBlocked: active.filter((wordbook) => wordbook.archiveBlock),
    restore: selected.filter((wordbook) => wordbook.archivedAt),
  }
}

export const archiveBlockLabels: Record<WordbookArchiveBlock, string> = {
  published: '已发布过',
  release_draft: '有未废弃的发布草稿',
}
