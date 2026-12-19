// Pure template helpers shared by the copy resolver checks and the configuration page preview.

const variablePattern = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/gu

export type PromptTemplateSegment =
  | { kind: 'text'; text: string }
  | { kind: 'variable'; name: string; allowed: boolean }

export function promptTemplateSegments(
  template: string,
  allowlist: readonly string[],
): PromptTemplateSegment[] {
  const segments: PromptTemplateSegment[] = []
  let cursor = 0
  for (const match of template.matchAll(variablePattern)) {
    const index = match.index ?? 0
    if (index > cursor) segments.push({ kind: 'text', text: template.slice(cursor, index) })
    const name = match[1] ?? ''
    segments.push({ kind: 'variable', name, allowed: allowlist.includes(name) })
    cursor = index + match[0].length
  }
  if (cursor < template.length) segments.push({ kind: 'text', text: template.slice(cursor) })
  return segments
}

export function undeclaredTemplateVariables(
  template: string,
  allowlist: readonly string[],
): string[] {
  return [
    ...new Set(
      promptTemplateSegments(template, allowlist).flatMap((segment) =>
        segment.kind === 'variable' && !segment.allowed ? [segment.name] : [],
      ),
    ),
  ]
}
