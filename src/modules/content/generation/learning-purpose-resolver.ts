import { createHash } from 'node:crypto'
import { learningPurposeNameSchema, normalizeLearningPurposeName } from './learning-purpose'

export function resolveLearningPurpose(
  rawName: string,
  occupiedCodes: ReadonlySet<string> = new Set(),
) {
  const input = learningPurposeNameSchema.parse(rawName.normalize('NFKC'))
  const normalized = normalizeLearningPurposeName(input)
  let attempt = 0
  let code: string
  do {
    const key = attempt === 0 ? normalized : `${normalized}:${attempt}`
    code = `purpose-${createHash('sha256').update(key).digest('hex').slice(0, 24)}`
    attempt += 1
  } while (occupiedCodes.has(code))
  return {
    code,
    name: input,
    normalizedName: normalized,
  }
}
