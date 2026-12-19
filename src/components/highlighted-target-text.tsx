import { highlightTargets } from '@/modules/content/reading-highlight'

/** English content text with its target word occurrences marked as learners see them. */
export function HighlightedTargetText({
  text,
  targets,
  className,
}: {
  text: string
  targets: readonly string[]
  className?: string
}) {
  const segments = highlightTargets(text, targets)
  return (
    <p lang="en" className={className}>
      {segments
        ? segments.map((segment, index) =>
            segment.type === 'target' ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: segments are a fixed split of text
              <mark key={index} className="ctxa-text-highlight">
                {segment.text}
              </mark>
            ) : (
              segment.text
            ),
          )
        : text}
    </p>
  )
}

/** The target texts of one 1-based paragraph position. */
export function paragraphTargets(
  occurrences: readonly { paragraph: number; text: string }[],
  position: number,
): string[] {
  return occurrences
    .filter((occurrence) => occurrence.paragraph === position)
    .map((occurrence) => occurrence.text)
}
