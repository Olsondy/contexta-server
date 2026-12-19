/**
 * Aggregator model ids such as `codex/gpt-6-astra` read as `Codex · gpt-6-astra` in the
 * conversation; names without a route prefix stay as configured.
 */
export function conversationModelLabel(modelName: string): string {
  const segments = modelName
    .split('/')
    .map((segment) => segment.trim())
    .filter(Boolean)
  const [route, ...rest] = segments
  if (!route || rest.length === 0) return modelName
  return [`${route.charAt(0).toUpperCase()}${route.slice(1)}`, ...rest].join(' · ')
}
