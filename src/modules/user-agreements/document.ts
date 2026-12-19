import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The User Agreement version learners must currently accept (ADR 0102). Publishing a revision
 * means adding `resources/legal/user-agreement/<version>.md` and changing this constant; existing
 * files are never edited.
 */
export const currentUserAgreementVersion = '2026-11-27'

export type UserAgreementSection = { title: string; paragraphs: string[] }

export type UserAgreementDocument = {
  version: string
  effectiveDate: string
  title: string
  preamble: string[]
  sections: UserAgreementSection[]
}

export class UserAgreementDocumentError extends Error {
  constructor(message: string) {
    super(`User agreement document is invalid: ${message}`)
    this.name = 'UserAgreementDocumentError'
  }
}

const versionPattern = /^(\d{4}-\d{2}-\d{2})(?:-([2-9]|[1-9]\d))?$/

/** A version is its effective date, with `-2`, `-3`… for later revisions on the same day. */
export function effectiveDateOfVersion(version: string): string {
  const match = versionPattern.exec(version)
  const date = match?.[1]
  if (!date || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    throw new UserAgreementDocumentError(`version "${version}" is not YYYY-MM-DD[-n]`)
  }
  return date
}

// Block syntax outside the allowed subset: deeper headings, lists, quotes, tables, code, HTML.
const forbiddenBlock = /^(#{3,}\s|[-*+]\s|\d+[.)]\s|>|\||```|~~~|<|\s{4})/
// Inline syntax outside the allowed subset: emphasis, links, images, code spans, HTML tags.
const forbiddenInline = /(\*\*|__|(^|\s)[*_]\S|\S[*_](\s|$)|!?\[[^\]]*\]\(|`|<\/?[a-z][^>]*>)/i

/**
 * Parses the restricted Markdown of a User Agreement: one `#` title, optional preamble
 * paragraphs, then `##` sections of plain paragraphs separated by blank lines.
 */
export function parseUserAgreementDocument(
  version: string,
  markdown: string,
): UserAgreementDocument {
  const effectiveDate = effectiveDateOfVersion(version)
  const blocks = markdown
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean)

  let title: string | null = null
  const preamble: string[] = []
  const sections: UserAgreementSection[] = []

  for (const block of blocks) {
    const lines = block.split('\n')
    const heading = /^(#{1,2})\s+(.+)$/.exec(lines[0] ?? '')
    if (heading) {
      if (lines.length > 1) throw new UserAgreementDocumentError('a heading must stand alone')
      const text = (heading[2] ?? '').trim()
      if (forbiddenInline.test(text)) {
        throw new UserAgreementDocumentError(`unsupported inline syntax in "${text}"`)
      }
      if (heading[1] === '#') {
        if (title !== null || preamble.length > 0 || sections.length > 0) {
          throw new UserAgreementDocumentError('the title must be the first and only "#" heading')
        }
        title = text
      } else {
        if (title === null) throw new UserAgreementDocumentError('a section precedes the title')
        sections.push({ title: text, paragraphs: [] })
      }
      continue
    }
    if (title === null) throw new UserAgreementDocumentError('text precedes the title')
    for (const line of lines) {
      if (forbiddenBlock.test(line)) {
        throw new UserAgreementDocumentError(`unsupported block syntax in "${line.trim()}"`)
      }
    }
    // Soft line breaks inside a paragraph join without spaces, as Chinese text expects.
    const paragraph = lines.map((line) => line.trim()).join('')
    if (forbiddenInline.test(paragraph)) {
      throw new UserAgreementDocumentError(`unsupported inline syntax in "${paragraph}"`)
    }
    const section = sections.at(-1)
    if (section) section.paragraphs.push(paragraph)
    else preamble.push(paragraph)
  }

  if (title === null) throw new UserAgreementDocumentError('the "#" title is missing')
  if (sections.length === 0) throw new UserAgreementDocumentError('there are no sections')
  const empty = sections.find((section) => section.paragraphs.length === 0)
  if (empty) throw new UserAgreementDocumentError(`section "${empty.title}" has no paragraphs`)

  return { version, effectiveDate, title, preamble, sections }
}

const directory = join(process.cwd(), 'resources', 'legal', 'user-agreement')

let current: UserAgreementDocument | null = null

/** Reads and validates the current version once; a malformed file fails at first use (startup). */
export function loadCurrentUserAgreement(): UserAgreementDocument {
  if (current) return current
  const markdown = readFileSync(join(directory, `${currentUserAgreementVersion}.md`), 'utf8')
  current = parseUserAgreementDocument(currentUserAgreementVersion, markdown)
  return current
}
