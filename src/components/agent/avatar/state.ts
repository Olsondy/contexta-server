export type AssistantAvatarState =
  | 'idle'
  | 'understanding'
  | 'acting'
  | 'composing'
  | 'input'
  | 'confirmation'
  | 'created'
  | 'completed'
  | 'failed'
  | 'interrupted'

export type AssistantAvatarPresentation = {
  state: AssistantAvatarState
  animated: boolean
  followPointer?: boolean
}
