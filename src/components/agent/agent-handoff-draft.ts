/** Tab-local, account- and conversation-scoped. This is never an Agent message or confirmed Fact. */
function draftKey(ownerId: string, conversationId: string) {
  return `contexta:agent-handoff:${ownerId}:${conversationId}`
}

type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export function saveAgentHandoffDraft(
  storage: DraftStorage,
  ownerId: string,
  conversationId: string,
  text: string,
) {
  storage.setItem(draftKey(ownerId, conversationId), text)
}

export function readAgentHandoffDraft(
  storage: DraftStorage,
  ownerId: string,
  conversationId: string,
): string | null {
  return storage.getItem(draftKey(ownerId, conversationId))
}

export function clearAgentHandoffDraft(
  storage: DraftStorage,
  ownerId: string,
  conversationId: string,
) {
  storage.removeItem(draftKey(ownerId, conversationId))
}
