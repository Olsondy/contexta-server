export type ClosureParticipantInput = {
  closureRequestId: string
  accountId: string
}

/** Implementations must be idempotent for the same closureRequestId. */
export interface ClosureParticipant {
  readonly key: string
  finalize(input: ClosureParticipantInput): Promise<void>
}
