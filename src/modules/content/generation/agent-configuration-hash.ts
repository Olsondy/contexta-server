import { stableGenerationHash } from './stable-hash'

export function agentInteractionPromptConfigurationHash(input: {
  taskPromptTemplate: string
  repairPromptTemplate: string
  variableAllowlist: readonly string[]
  repairVariableAllowlist: readonly string[]
  inputSchemaVersion: string
  outputSchemaVersion: string
}) {
  return stableGenerationHash({
    task: input.taskPromptTemplate,
    repair: input.repairPromptTemplate,
    taskVariables: input.variableAllowlist,
    repairVariables: input.repairVariableAllowlist,
    inputSchemaVersion: input.inputSchemaVersion,
    outputSchemaVersion: input.outputSchemaVersion,
  })
}

export function agentPromptPackConfigurationHash(
  input: Parameters<typeof agentInteractionPromptConfigurationHash>[0] & {
    operationPrompts: unknown
  },
) {
  return stableGenerationHash({
    interaction: agentInteractionPromptConfigurationHash(input),
    operationPrompts: input.operationPrompts,
  })
}
