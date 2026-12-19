import type { AgentTurnStage } from '@/modules/content/generation/agent-turn-presentation'

export type AssistantAvatarState =
  | 'idle'
  | 'understanding'
  | 'acting'
  | 'composing'
  | 'input'
  | 'confirmation'
  | 'completed'
  | 'failed'
  | 'interrupted'

export type AssistantAvatarPresentation = {
  state: AssistantAvatarState
  animated: boolean
  followPointer?: boolean
}

/** A visual projection of the public turn, never an additional business state. */
export function assistantAvatarForTurn({
  stage,
  current = false,
  busy = false,
  stopping = false,
  failed = false,
}: {
  stage?: AgentTurnStage
  current?: boolean
  busy?: boolean
  stopping?: boolean
  failed?: boolean
}): AssistantAvatarPresentation {
  if (!current) {
    return {
      state: stage?.phase === 'failed' || stage?.phase === 'interrupted' ? stage.phase : 'idle',
      animated: false,
    }
  }
  // Abort is not settlement: retain a working pose until the existing recovery finishes.
  if (stopping) return { state: 'acting', animated: true }
  if (failed || stage?.phase === 'failed') return { state: 'failed', animated: true }
  if (stage?.phase === 'interrupted') return { state: 'interrupted', animated: false }
  if (stage?.phase === 'completed') {
    return {
      state:
        stage.intervention === 'input_required'
          ? 'input'
          : stage.intervention === 'confirmation_required'
            ? 'confirmation'
            : 'completed',
      animated: true,
    }
  }
  return { state: stage?.phase ?? (busy ? 'understanding' : 'idle'), animated: true }
}
