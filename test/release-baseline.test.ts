import { describe, expect, it } from 'vitest'
import {
  classifyReleaseBaseline,
  diffReleaseItems,
  releaseRemovalConfirmation,
} from '@/modules/content/release/contracts'

const wordId = (index: number) => `word-${String(index).padStart(2, '0')}`

/** 50 planned members; the first 40 are approved at revision 1 and public in order. */
function wordbook() {
  const members = Array.from({ length: 50 }, (_, index) => ({
    wordId: wordId(index + 1),
    lemma: `lemma${index + 1}`,
    position: index + 1,
    active: true,
  }))
  const publicItems = members.slice(0, 40).map((member) => ({
    wordId: member.wordId,
    lemma: member.lemma,
    position: member.position,
    revisionId: `${member.wordId}-r1`,
    revisionNumber: 1,
  }))
  const latestByWord = new Map(
    members.map((member, index) => [
      member.wordId,
      {
        revisionId: `${member.wordId}-r1`,
        revisionNumber: 1,
        approved: index < 40,
        wordArchived: false,
      },
    ]),
  )
  return { activeReleaseId: 'release-1', members, publicItems, latestByWord }
}

describe('release baseline', () => {
  it('separates planned, approved and public members without calling the plan published', () => {
    const baseline = classifyReleaseBaseline(wordbook())
    expect(baseline.counts).toEqual({ planned: 50, approved: 40, public: 40, candidate: 40 })
    expect(baseline.members.filter((member) => member.status === 'unprepared')).toHaveLength(10)
  })

  it('removes one member and replaces another: 40 public become a 39-word candidate', () => {
    const input = wordbook()
    input.members[0] = { ...input.members[0], active: false } as (typeof input.members)[number]
    input.latestByWord.set(wordId(2), {
      revisionId: `${wordId(2)}-r2`,
      revisionNumber: 2,
      approved: true,
      wordArchived: false,
    })
    const baseline = classifyReleaseBaseline(input)

    expect(baseline.counts).toEqual({ planned: 49, approved: 39, public: 40, candidate: 39 })
    expect(baseline.members[0]).toMatchObject({ wordId: wordId(1), status: 'remove' })
    expect(baseline.members[1]).toMatchObject({
      wordId: wordId(2),
      status: 'replace',
      publicRevisionNumber: 1,
      latestRevisionNumber: 2,
    })
    expect(baseline.candidateWordIds).toHaveLength(39)
    expect(baseline.candidateWordIds[0]).toBe(wordId(2))
  })

  it('keeps all 40 when only one member gets a new approved revision', () => {
    const input = wordbook()
    input.latestByWord.set(wordId(5), {
      revisionId: `${wordId(5)}-r2`,
      revisionNumber: 2,
      approved: true,
      wordArchived: false,
    })
    const baseline = classifyReleaseBaseline(input)
    expect(baseline.counts.candidate).toBe(40)
    expect(baseline.members.filter((member) => member.status === 'replace')).toHaveLength(1)
  })

  it('flags a public member whose newest revision is still in review', () => {
    const input = wordbook()
    input.latestByWord.set(wordId(3), {
      revisionId: `${wordId(3)}-r2`,
      revisionNumber: 2,
      approved: false,
      wordArchived: false,
    })
    const baseline = classifyReleaseBaseline(input)
    expect(baseline.members[2]).toMatchObject({ status: 'blocked' })
    expect(baseline.candidateWordIds).not.toContain(wordId(3))
  })

  it('offers prepared but unpublished members without adding them', () => {
    const input = wordbook()
    const latest = input.latestByWord.get(wordId(41))
    if (latest) input.latestByWord.set(wordId(41), { ...latest, approved: true })
    const baseline = classifyReleaseBaseline(input)
    expect(baseline.members.find((member) => member.wordId === wordId(41))?.status).toBe(
      'available',
    )
    expect(baseline.candidateWordIds).not.toContain(wordId(41))
  })

  it('starts empty for a first release so a prepared subset can be chosen', () => {
    const input = { ...wordbook(), activeReleaseId: null, publicItems: [] }
    const baseline = classifyReleaseBaseline(input)
    expect(baseline.counts).toMatchObject({ public: 0, candidate: 0 })
    expect(baseline.members.filter((member) => member.status === 'available')).toHaveLength(40)
  })
})

describe('release removal confirmation', () => {
  const current = Array.from({ length: 40 }, (_, index) => ({
    wordId: wordId(index + 1),
    revisionId: `${wordId(index + 1)}-r1`,
    position: index + 1,
  }))

  it('requires confirming all 39 members when a candidate shrinks 40 to 1', () => {
    const { removed } = diffReleaseItems(current, current.slice(0, 1))
    expect(removed).toHaveLength(39)
    expect(releaseRemovalConfirmation(removed, [])).toBe('missing')
    expect(releaseRemovalConfirmation(removed, removed.slice(1))).toBe('mismatch')
    expect(releaseRemovalConfirmation(removed, [...removed].reverse())).toBe('confirmed')
  })

  it('needs no confirmation for a pure replacement and rejects a stale one', () => {
    const candidate = current.map((item, index) =>
      index === 0 ? { ...item, revisionId: `${item.wordId}-r2` } : item,
    )
    const { removed } = diffReleaseItems(current, candidate)
    expect(releaseRemovalConfirmation(removed, [])).toBe('confirmed')
    expect(releaseRemovalConfirmation(removed, [wordId(1)])).toBe('mismatch')
  })
})
