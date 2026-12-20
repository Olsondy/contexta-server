/** Title earlier conversations were created with; it names nothing, so it counts as untitled. */
const LEGACY_PLACEHOLDER_TITLE = '内容运营会话'

export const CONVERSATION_TITLE_MAX_LENGTH = 60
const DERIVED_TITLE_MAX_LENGTH = 40

export const UNTITLED_CONVERSATION_TITLE = '新会话'

/** A stored title the operator chose, or null when the conversation has not been named. */
export function chosenConversationTitle(stored: string | null): string | null {
  const title = stored?.trim()
  return title && title !== LEGACY_PLACEHOLDER_TITLE ? title : null
}

/** Names a conversation after the first line of its first operator message. */
export function titleFromFirstMessage(content: string | null | undefined): string | null {
  const line = content
    ?.split(/\r?\n/u)
    .map((candidate) => candidate.replace(/\s+/gu, ' ').trim())
    .find(Boolean)
  if (!line) return null
  const characters = Array.from(line)
  return characters.length > DERIVED_TITLE_MAX_LENGTH
    ? `${characters.slice(0, DERIVED_TITLE_MAX_LENGTH).join('')}…`
    : line
}

export function conversationDisplayTitle(
  stored: string | null,
  firstMessage: string | null | undefined,
): string {
  return (
    chosenConversationTitle(stored) ??
    titleFromFirstMessage(firstMessage) ??
    UNTITLED_CONVERSATION_TITLE
  )
}
