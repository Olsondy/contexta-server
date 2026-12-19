import type {
  AgentProfileVersionBody,
  AgentPromptPackOperations,
  ClarificationStrategyVersionBody,
} from './agent-configuration-contracts'
import {
  contentOperationsAgentTools,
  defaultAgentIdentityCopy,
  defaultContentOperationsPromptOperations,
} from './content-operations-definition'
import { vocabularyTrainingRecipeDefinition } from './vocabulary-training-recipe'

export function createDefaultContentPromptOperations(): AgentPromptPackOperations {
  return structuredClone(defaultContentOperationsPromptOperations)
}

export function createDefaultContentAgentProfile(): AgentProfileVersionBody {
  return {
    schemaVersion: 'agent-profile.v1',
    ...structuredClone(defaultAgentIdentityCopy),
    allowedTools: contentOperationsAgentTools(),
  }
}

export function createDefaultContentClarificationStrategy(): ClarificationStrategyVersionBody {
  return structuredClone(vocabularyTrainingRecipeDefinition.defaultStrategy)
}
