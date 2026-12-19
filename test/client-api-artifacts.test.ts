import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

async function artifact(name: string) {
  return JSON.parse(await readFile(path.resolve(process.cwd(), 'docs/api', name), 'utf8'))
}

describe('standalone Client API artifacts', () => {
  it('can be consumed as JSON without importing Server source or runtime packages', async () => {
    const [openapi, fixtures] = await Promise.all([
      artifact('openapi.v1.json'),
      artifact('fixtures.v1.json'),
    ])

    expect(openapi.openapi).toBe('3.1.0')
    expect(openapi.paths['/api/v1/wordbooks']).toHaveProperty('get')
    expect(fixtures.clientApiVersion).toBe(openapi.info.version)
    expect(fixtures.fixtures.map((fixture: { name: string }) => fixture.name)).toEqual(
      expect.arrayContaining([
        'public-release-item-with-both-question-types',
        'wechat-seven-day-bearer-login',
        'wechat-account-closure-reauthentication',
        'qq-handoff-login',
        'qq-account-closure-reauthentication',
        'closure-cancelled-without-session',
        'authenticated-training-session',
        'revoked-learning-state-safe-vocabulary',
        'bookmark-with-current-context',
        'session-version-conflict',
        'revoked-release',
      ]),
    )
    expect(
      new Set(
        fixtures.fixtures
          .filter((fixture: { kind: string }) => fixture.kind === 'error')
          .map((fixture: { status: number }) => fixture.status),
      ),
    ).toEqual(new Set([401, 403, 404, 409, 410, 422, 429]))
    const revokedState = fixtures.fixtures.find(
      (fixture: { name: string }) => fixture.name === 'revoked-learning-state-safe-vocabulary',
    ).body
    expect(JSON.stringify(revokedState)).not.toMatch(
      /cardReading|questionType|solution|prompt|optionAnalyses|explanationZh|evidence/,
    )
    const today = fixtures.fixtures.find(
      (fixture: { name: string }) => fixture.name === 'today-across-two-wordbooks',
    ).body
    for (const key of ['handledQuestionCount', 'xpGranted', 'pointsGranted']) {
      expect(
        today.wordbooks.reduce(
          (total: number, wordbook: Record<string, number>) => total + (wordbook[key] ?? 0),
          0,
        ),
      ).toBe(today[key])
    }
    const statistics = fixtures.fixtures.find(
      (fixture: { name: string }) => fixture.name === 'account-wide-seven-day-statistics',
    ).body
    expect(statistics.days).toHaveLength(7)
    expect(
      statistics.days.reduce(
        (total: number, day: { newWordCount: number }) => total + day.newWordCount,
        0,
      ),
    ).toBe(statistics.totalNewWordCount)
    expect(
      statistics.days.reduce(
        (total: number, day: { handledQuestionCount: number }) => total + day.handledQuestionCount,
        0,
      ),
    ).toBe(statistics.totalHandledQuestionCount)
    expect(
      statistics.days.filter((day: { goalReached: boolean | null }) => day.goalReached === true),
    ).toHaveLength(statistics.goalReachedDayCount)
    expect(
      new Set(statistics.days.map((day: { goalReached: boolean | null }) => day.goalReached)),
    ).toEqual(new Set([true, false, null]))
    const loweredGoal = fixtures.fixtures.find(
      (fixture: { name: string }) =>
        fixture.name === 'seven-day-statistics-after-lowering-todays-goal',
    ).body
    expect(loweredGoal.days.at(-1)).toMatchObject({ handledQuestionCount: 5, goalReached: true })
    expect(statistics).not.toHaveProperty('wordbookId')
    expect(statistics).not.toHaveProperty('sources')
  })
})
