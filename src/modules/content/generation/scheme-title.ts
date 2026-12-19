const GENERIC_SCHEME_TITLE = '内容生成方案'

export function defaultSchemeTitle(objectiveSequence: number): string {
  if (!Number.isSafeInteger(objectiveSequence) || objectiveSequence < 1) {
    throw new TypeError('Objective sequence must be a positive integer')
  }
  return `${GENERIC_SCHEME_TITLE} · ${String(objectiveSequence).padStart(2, '0')}`
}

export function resolveSchemeProposalTitle(
  requestedTitle: string,
  objectiveSequence: number,
): string {
  const normalized = requestedTitle.trim()
  return normalized && normalized !== GENERIC_SCHEME_TITLE
    ? normalized
    : defaultSchemeTitle(objectiveSequence)
}
