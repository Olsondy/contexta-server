type JsonObject = Record<string, unknown>

function object(value: unknown): JsonObject | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : null
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

function compareSchema(
  previousValue: unknown,
  nextValue: unknown,
  location: string,
  changes: string[],
  direction: 'request' | 'response',
) {
  const previous = object(previousValue)
  const next = object(nextValue)
  if (!previous || !next) return
  if (typeof previous.type === 'string' && previous.type !== next.type) {
    changes.push(`${location}: type changed from ${previous.type} to ${String(next.type)}`)
  }
  if (typeof previous.format === 'string' && previous.format !== next.format) {
    changes.push(`${location}: format changed from ${previous.format} to ${String(next.format)}`)
  }
  if ('const' in previous && previous.const !== next.const) {
    changes.push(
      `${location}: const changed from ${String(previous.const)} to ${String(next.const)}`,
    )
  }
  const previousEnum = strings(previous.enum)
  const nextEnum = new Set(strings(next.enum))
  if (previousEnum.length > 0 && !Array.isArray(next.enum)) {
    if (direction === 'response') changes.push(`${location}: response enum constraint removed`)
  } else {
    for (const value of previousEnum) {
      if (!nextEnum.has(value)) changes.push(`${location}: enum value removed: ${value}`)
    }
  }
  if (direction === 'response' && previousEnum.length > 0 && Array.isArray(next.enum)) {
    for (const value of nextEnum) {
      if (!previousEnum.includes(value))
        changes.push(`${location}: response enum value added: ${value}`)
    }
  }
  for (const [minimumKey, direction] of [
    ['minimum', 'increase'],
    ['minLength', 'increase'],
    ['minItems', 'increase'],
    ['maximum', 'decrease'],
    ['maxLength', 'decrease'],
    ['maxItems', 'decrease'],
  ] as const) {
    const before = previous[minimumKey]
    const after = next[minimumKey]
    if (typeof before !== 'number' || typeof after !== 'number') continue
    if (direction === 'increase' ? after > before : after < before) {
      changes.push(`${location}: ${minimumKey} became more restrictive`)
    }
  }

  const previousProperties = object(previous.properties) ?? {}
  const nextProperties = object(next.properties) ?? {}
  const previousRequired = new Set(strings(previous.required))
  const nextRequired = new Set(strings(next.required))
  for (const property of Object.keys(previousProperties)) {
    if (!(property in nextProperties)) changes.push(`${location}.${property}: property removed`)
    else
      compareSchema(
        previousProperties[property],
        nextProperties[property],
        `${location}.${property}`,
        changes,
        direction,
      )
  }
  for (const property of nextRequired) {
    if (direction === 'request' && !previousRequired.has(property))
      changes.push(`${location}.${property}: newly required property`)
  }
  if (previous.items && next.items)
    compareSchema(previous.items, next.items, `${location}[]`, changes, direction)
  for (const unionKey of ['anyOf', 'oneOf'] as const) {
    const previousVariants = Array.isArray(previous[unionKey]) ? previous[unionKey] : []
    const nextVariants = Array.isArray(next[unionKey]) ? next[unionKey] : []
    if (nextVariants.length < previousVariants.length) {
      changes.push(`${location}: ${unionKey} variant removed`)
    }
    for (const [index, variant] of previousVariants.entries()) {
      if (nextVariants[index]) {
        compareSchema(
          variant,
          nextVariants[index],
          `${location}.${unionKey}[${index}]`,
          changes,
          direction,
        )
      }
    }
  }
}

const methods = ['get', 'post', 'put', 'patch', 'delete'] as const

export function findBreakingOpenApiChanges(previousValue: unknown, nextValue: unknown): string[] {
  const changes: string[] = []
  const previous = object(previousValue)
  const next = object(nextValue)
  const previousPaths = object(previous?.paths) ?? {}
  const nextPaths = object(next?.paths) ?? {}
  for (const [path, previousPathValue] of Object.entries(previousPaths)) {
    const previousPath = object(previousPathValue) ?? {}
    const nextPath = object(nextPaths[path])
    if (!nextPath) {
      changes.push(`${path}: endpoint path removed`)
      continue
    }
    for (const method of methods) {
      const previousOperation = object(previousPath[method])
      if (!previousOperation) continue
      const nextOperation = object(nextPath[method])
      const operation = `${method.toUpperCase()} ${path}`
      if (!nextOperation) {
        changes.push(`${operation}: operation removed`)
        continue
      }
      const previousRequestBody = object(previousOperation.requestBody)
      const nextRequestBody = object(nextOperation.requestBody)
      const previousBody = object(object(previousRequestBody?.content)?.['application/json'])
      const nextBody = object(object(nextRequestBody?.content)?.['application/json'])
      if (previousRequestBody && !nextRequestBody)
        changes.push(`${operation}: request body removed`)
      if (previousRequestBody?.required !== true && nextRequestBody?.required === true) {
        changes.push(`${operation}: request body became required`)
      }
      if (previousBody?.schema && !nextBody?.schema)
        changes.push(`${operation}: request body schema removed`)
      else if (previousBody?.schema && nextBody?.schema) {
        compareSchema(
          previousBody.schema,
          nextBody.schema,
          `${operation} request`,
          changes,
          'request',
        )
      }
      const previousResponses = object(previousOperation.responses) ?? {}
      const nextResponses = object(nextOperation.responses) ?? {}
      for (const [status, previousResponseValue] of Object.entries(previousResponses)) {
        const previousResponse = object(previousResponseValue)
        const nextResponse = object(nextResponses[status])
        if (!nextResponse) {
          changes.push(`${operation}: response ${status} removed`)
          continue
        }
        const previousMedia = object(object(previousResponse?.content)?.['application/json'])
        const nextMedia = object(object(nextResponse.content)?.['application/json'])
        if (previousMedia?.schema && nextMedia?.schema) {
          compareSchema(
            previousMedia.schema,
            nextMedia.schema,
            `${operation} response ${status}`,
            changes,
            'response',
          )
        }
      }
    }
  }
  return changes
}
