import { describe, expect, it } from 'vitest'
import {
  assignCreationCard,
  renderCreationCard,
  SENSE_ALLOCATION_HEADING,
  senseQuestionCounts,
} from '@/modules/content/generation/creation-card'

const wordIds = Array.from(
  { length: 12 },
  (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
)
const scenes = ['立场表态与主张', '因果推断与前提', '让步与反驳', '证据可信度评估']
const contentLine = 'purpose-a:theme-a'
const questionDistribution = {
  readingSingleChoice: 1,
  vocabularySingleChoice: 1,
  readingTrueFalse: 1,
  vocabularyTrueFalse: 0,
}

describe('creation card', () => {
  it('spreads the confirmed scenes evenly in selection order', () => {
    const assigned = wordIds.map(
      (wordId) =>
        assignCreationCard({
          wordId,
          contentLine,
          selectionWordIds: wordIds,
          scenes,
          questionDistribution,
        }).scene,
    )

    expect(assigned.slice(0, 4)).toEqual(scenes)
    for (const scene of scenes) expect(assigned.filter((item) => item === scene)).toHaveLength(3)
  })

  it('gives a word the same card on every retry', () => {
    const input = {
      wordId: wordIds[5] as string,
      contentLine,
      selectionWordIds: wordIds,
      scenes,
      questionDistribution,
    }

    expect(assignCreationCard(input)).toEqual(assignCreationCard(input))
  })

  it('varies the writing form across a batch', () => {
    const cards = wordIds.map((wordId) =>
      assignCreationCard({
        wordId,
        contentLine,
        selectionWordIds: wordIds,
        scenes,
        questionDistribution,
      }),
    )

    expect(new Set(cards.map((card) => card.genre)).size).toBeGreaterThan(4)
    expect(new Set(cards.map((card) => card.progression)).size).toBeGreaterThan(4)
    expect(cards.flatMap((card) => card.names)).not.toContain('Maya')
  })

  it('keeps the frozen scheme above the card', () => {
    const text = renderCreationCard(
      assignCreationCard({
        wordId: wordIds[0] as string,
        contentLine,
        selectionWordIds: wordIds,
        scenes,
        questionDistribution,
      }),
    )

    expect(text).toContain('与冻结 Scheme 冲突时以 Scheme 为准')
    expect(text).toContain('内容场景：立场表态与主张')
  })

  it('gives the same word a different card in another wordbook', () => {
    const cardIn = (line: string) =>
      wordIds.map((wordId) =>
        assignCreationCard({
          wordId,
          contentLine: line,
          selectionWordIds: wordIds,
          scenes,
          questionDistribution,
        }),
      )
    const here = cardIn(contentLine)
    const elsewhere = cardIn('purpose-b:theme-b')

    expect(
      here.filter(
        (card, index) =>
          JSON.stringify({ ...card, scene: '' }) ===
          JSON.stringify({ ...elsewhere[index], scene: '' }),
      ),
    ).toHaveLength(0)
  })

  it('assigns every question a distinct context form and keeps true/false answers balanced', () => {
    const tenQuestions = {
      readingSingleChoice: 4,
      vocabularySingleChoice: 3,
      readingTrueFalse: 2,
      vocabularyTrueFalse: 1,
    }
    for (const wordId of wordIds) {
      const card = assignCreationCard({
        wordId,
        contentLine,
        selectionWordIds: wordIds,
        scenes,
        questionDistribution: tenQuestions,
      })
      const { questions } = card

      expect(questions.map((question) => question.position)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
      ])
      expect(new Set(questions.map((question) => question.contextForm)).size).toBe(10)
      expect(new Set(questions.slice(0, 4).map((question) => question.style)).size).toBe(4)
      if (card.genre === '邮件或书信') {
        expect(questions.map((question) => question.contextForm)).not.toContain('邮件片段')
      }
      const answers = questions.flatMap((question) =>
        question.trueFalse ? [question.trueFalse.answer] : [],
      )
      expect(answers).toHaveLength(3)
      const trues = answers.filter(Boolean).length
      expect(Math.abs(trues - (answers.length - trues))).toBe(1)
    }
  })

  it('never repeats a context form back to back when questions outnumber the forms', () => {
    const { questions } = assignCreationCard({
      wordId: wordIds[0] as string,
      contentLine,
      selectionWordIds: wordIds,
      scenes,
      questionDistribution: {
        readingSingleChoice: 20,
        vocabularySingleChoice: 10,
        readingTrueFalse: 10,
        vocabularyTrueFalse: 0,
      },
    })

    expect(questions).toHaveLength(40)
    for (let index = 1; index < questions.length; index += 1) {
      expect(questions[index]?.contextForm).not.toBe(questions[index - 1]?.contextForm)
    }
  })

  it('gives each question its own opening move and varies the order across words', () => {
    const orders = wordIds.map((wordId) => {
      const { questions } = assignCreationCard({
        wordId,
        contentLine,
        selectionWordIds: wordIds,
        scenes,
        questionDistribution: {
          readingSingleChoice: 3,
          vocabularySingleChoice: 3,
          readingTrueFalse: 2,
          vocabularyTrueFalse: 2,
        },
      })
      const openings = questions.map((question) => question.opening)
      // Nine moves: the first nine questions all differ and no move repeats back to back.
      expect(new Set(openings.slice(0, 9)).size).toBe(9)
      for (let index = 1; index < openings.length; index += 1) {
        expect(openings[index]).not.toBe(openings[index - 1])
      }
      return openings[0]
    })

    expect(new Set(orders).size).toBeGreaterThan(1)
  })

  it('describes every opening move without English words to copy', () => {
    const openings = wordIds.flatMap((wordId) => {
      const card = assignCreationCard({
        wordId,
        contentLine,
        selectionWordIds: wordIds,
        scenes,
        questionDistribution: {
          readingSingleChoice: 3,
          vocabularySingleChoice: 3,
          readingTrueFalse: 2,
          vocabularyTrueFalse: 2,
        },
      })
      return [card.opening, ...card.questions.map((question) => question.opening)]
    })

    expect(openings.length).toBeGreaterThan(0)
    for (const opening of openings) expect(opening).not.toMatch(/[A-Za-z]/u)
    // Twelve words already reach clock-free time moves, so the split variants are in use.
    expect(openings.some((opening) => opening.includes('不写钟点'))).toBe(true)
  })

  it('names the opening move and rules out stock openers for question contexts', () => {
    const text = renderCreationCard(
      assignCreationCard({
        wordId: wordIds[1] as string,
        contentLine,
        selectionWordIds: wordIds,
        scenes,
        questionDistribution,
      }),
    )

    expect(text).toMatch(/第 1 题｜[^\n]*｜开头方式：/u)
    expect(text).toContain('不用寒暄或套话开场')
    expect(text).toContain('In response to…')
  })

  it('gives the main sense at least half of the vocabulary questions', () => {
    expect(senseQuestionCounts(5, 1)).toEqual([5])
    expect(senseQuestionCounts(5, 2)).toEqual([3, 2])
    expect(senseQuestionCounts(5, 3)).toEqual([3, 1, 1])
    expect(senseQuestionCounts(5, 4)).toEqual([3, 1, 1, 0])
    expect(senseQuestionCounts(3, 3)).toEqual([2, 1, 0])
    expect(senseQuestionCounts(2, 2)).toEqual([1, 1])
    expect(senseQuestionCounts(1, 3)).toEqual([1, 0, 0])
    expect(senseQuestionCounts(6, 2)).toEqual([3, 3])
    for (let questions = 1; questions <= 6; questions += 1) {
      for (let senses = 1; senses <= 5; senses += 1) {
        const counts = senseQuestionCounts(questions, senses)
        expect(counts.reduce((sum, count) => sum + count, 0)).toBe(questions)
        expect(counts[0]).toBeGreaterThanOrEqual(Math.ceil(questions / 2))
      }
    }
  })

  it('renders a sense mapping that matches the counts and varies across words', () => {
    const tenQuestions = {
      readingSingleChoice: 3,
      vocabularySingleChoice: 3,
      readingTrueFalse: 2,
      vocabularyTrueFalse: 2,
    }
    const secondaries = wordIds.map((wordId) => {
      const card = assignCreationCard({
        wordId,
        contentLine,
        selectionWordIds: wordIds,
        scenes,
        questionDistribution: tenQuestions,
      })
      const vocabulary = card.questions
        .filter((question) => question.label.startsWith('词汇'))
        .map((question) => question.position)
      expect([...card.senseSlots.main, ...card.senseSlots.secondary].sort((a, b) => a - b)).toEqual(
        vocabulary,
      )
      expect(card.senseSlots.main).toHaveLength(3)

      const text = renderCreationCard(card)
      expect(text).toContain(SENSE_ALLOCATION_HEADING)
      const twoSenses = text.split('\n').find((line) => line.startsWith('- 列出 2 个义项时'))
      expect(twoSenses?.match(/第 ([\d、]+) 题考第 2 个义项/u)?.[1]?.split('、')).toHaveLength(2)
      expect(text).toContain('- 列出 3 个或更多义项时')
      return card.senseSlots.secondary.join(',')
    })

    expect(new Set(secondaries).size).toBeGreaterThan(3)
  })

  it('leaves the sense mapping out when the scheme has no vocabulary questions', () => {
    const card = assignCreationCard({
      wordId: wordIds[0] as string,
      contentLine,
      selectionWordIds: wordIds,
      scenes,
      questionDistribution: {
        readingSingleChoice: 2,
        vocabularySingleChoice: 0,
        readingTrueFalse: 1,
        vocabularyTrueFalse: 0,
      },
    })

    expect(renderCreationCard(card)).not.toContain(SENSE_ALLOCATION_HEADING)
  })

  it('names the assigned answer of a true/false question in the prompt', () => {
    const card = assignCreationCard({
      wordId: wordIds[3] as string,
      contentLine,
      selectionWordIds: wordIds,
      scenes,
      questionDistribution,
    })
    const text = renderCreationCard(card)
    const answer = card.questions[2]?.trueFalse?.answer

    expect(text).toContain('第 3 题｜阅读判断')
    expect(text).toContain(answer ? '答案：正确（true）' : '答案：错误（false）')
  })

  it('assigns neighbouring words different attitudes and covers all of them in each round', () => {
    // Seven reading questions use every writing style once, so each word has one attitude question.
    const attitudes = wordIds.map((wordId) => {
      const assigned = assignCreationCard({
        wordId,
        contentLine,
        selectionWordIds: wordIds,
        scenes,
        questionDistribution: { ...questionDistribution, readingSingleChoice: 7 },
      }).questions.flatMap((question) => question.attitude ?? [])
      expect(assigned).toHaveLength(1)
      return assigned[0] as string
    })

    for (let index = 1; index < attitudes.length; index += 1) {
      expect(attitudes[index]).not.toBe(attitudes[index - 1])
    }
    expect(new Set(attitudes.slice(0, 5)).size).toBe(5)
    expect(new Set(attitudes.slice(5, 10)).size).toBe(5)
  })

  it('names the attitude only on attitude questions and adds the rule only with one', () => {
    const cards = wordIds.map((wordId) =>
      assignCreationCard({
        wordId,
        contentLine,
        selectionWordIds: wordIds,
        scenes,
        questionDistribution: { ...questionDistribution, readingSingleChoice: 3 },
      }),
    )
    const withAttitude = cards.filter((card) => card.questions.some((item) => item.attitude))
    expect(withAttitude.length).toBeGreaterThan(0)
    expect(withAttitude.length).toBeLessThan(cards.length)

    for (const card of cards) {
      const lines = renderCreationCard(card).split('\n')
      const styled = lines.filter((line) => line.includes('写法：态度判断'))
      expect(lines.filter((line) => line.includes('｜态度：'))).toEqual(styled)
      expect(lines.some((line) => line.startsWith('态度判断题的语境'))).toBe(styled.length > 0)
    }
  })
})
