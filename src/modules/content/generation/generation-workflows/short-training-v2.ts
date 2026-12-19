import type { GenerationWorkflowDefinition } from './contracts'
import { shortTrainingWorkflowNodes } from './short-training-nodes'

export const shortTrainingWorkflowV2 = {
  workflowVersion: 'short-training-workflow.v2',
  contentStandardVersion: 'short-training.v2',
  nodes: shortTrainingWorkflowNodes,
} as const satisfies GenerationWorkflowDefinition
