import { randomInt } from 'node:crypto'

/**
 * Random order for words joining a wordbook. Supplied lists are usually alphabetical, which would
 * put look-alike words next to each other for learners.
 */
export function shuffleMemberWordIds(
  wordIds: readonly string[],
  random: (max: number) => number = randomInt,
): string[] {
  const shuffled = [...wordIds]
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swap = random(index + 1)
    const current = shuffled[index] as string
    shuffled[index] = shuffled[swap] as string
    shuffled[swap] = current
  }
  return shuffled
}
