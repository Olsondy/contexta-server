import type { ContentModuleSchemaVersion } from '@/modules/content/generation/content-modules/registry'
import type { ContentStandardVersion } from '@/modules/content/generation/content-standards/registry'

export type GenerationWorkflowNode = {
  nodeKey: string
  dependsOn: readonly string[]
  produces: readonly ContentModuleSchemaVersion[]
  optional: boolean
}

export type GenerationWorkflowDefinition = {
  workflowVersion: string
  contentStandardVersion: ContentStandardVersion
  nodes: readonly GenerationWorkflowNode[]
}

export type GenerationWorkflowIssue = {
  code: string
  path: string
  messageZh: string
}
