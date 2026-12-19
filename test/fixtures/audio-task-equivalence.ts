import { expect } from 'vitest'
import type { ContentActor } from '@/modules/content/service-contracts'

/**
 * The paged audio task list (#174) must return exactly what the former full scan returned. The
 * unscoped `loadAudioTaskGroups()` is that full scan, and the list's own words are the search
 * reference, so this compares the new SQL paths against them on whatever data the test has built.
 */
export async function expectAudioTaskListMatchesFullScan(actor: ContentActor) {
  const { loadAudioTaskGroups, loadAudioTaskIndex } = await import(
    '@/modules/content/tts/task-groups'
  )
  const { listRecentTtsJobs } = await import('@/modules/content/tts/admin-query')
  const all = await loadAudioTaskGroups()
  expect(all.length).toBeGreaterThan(0)

  // Scoping to keys changes nothing about the tasks it keeps.
  expect(await loadAudioTaskGroups(undefined, { taskKeys: all.map((group) => group.key) })).toEqual(
    all,
  )
  const subset = all.filter((_, index) => index % 3 === 0)
  expect(
    await loadAudioTaskGroups(undefined, { taskKeys: subset.map((group) => group.key) }),
  ).toEqual(subset)

  // Status and trigger filters keep the full scan's order.
  const statuses = ['all', ...new Set(all.map((group) => group.status))] as const
  const triggers = ['all', ...new Set(all.map((group) => group.trigger))] as const
  for (const status of statuses) {
    for (const trigger of triggers) {
      const expected = all
        .filter(
          (group) =>
            (status === 'all' || group.status === status) &&
            (trigger === 'all' || group.trigger === trigger),
        )
        .map((group) => group.key)
      expect(await loadAudioTaskIndex({ status, trigger, search: '' })).toEqual(expected)
    }
  }

  // Search matches the words the list shows, case-insensitively and literally.
  const wordsByKey = new Map<string, string[]>()
  for (let page = 1; ; page += 1) {
    const result = await listRecentTtsJobs(actor, {
      page,
      search: '',
      status: 'all',
      trigger: 'all',
    })
    for (const item of result.items) {
      if (item.taskKey)
        wordsByKey.set(
          item.taskKey,
          item.words.map((word) => word.lemma),
        )
    }
    if (page * result.pageSize >= result.total) break
  }
  expect(wordsByKey.size).toBe(all.length)
  const lemmas = [...new Set([...wordsByKey.values()].flat())]
  const searches = [
    ...lemmas.slice(0, 3).map((lemma) => lemma.slice(0, 3)),
    ...lemmas.slice(0, 1).map((lemma) => lemma.toUpperCase()),
    '%',
    'zz-no-such-word',
  ]
  for (const search of searches) {
    const expected = all
      .filter((group) =>
        (wordsByKey.get(group.key) ?? []).some((lemma) =>
          lemma.toLowerCase().includes(search.toLowerCase()),
        ),
      )
      .map((group) => group.key)
    expect(await loadAudioTaskIndex({ status: 'all', trigger: 'all', search })).toEqual(expected)
    const failed = all
      .filter((group) => group.status === 'failed' && expected.includes(group.key))
      .map((group) => group.key)
    expect(await loadAudioTaskIndex({ status: 'failed', trigger: 'all', search })).toEqual(failed)
  }
}
