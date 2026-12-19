import { getContentStandard } from '@/modules/content/generation/content-standards/registry'
import type { GenerationWorkflowDefinition, GenerationWorkflowIssue } from './contracts'
import { shortTrainingWorkflowV2 } from './short-training-v2'

export const generationWorkflowRegistry = {
  'short-training-workflow.v2': shortTrainingWorkflowV2,
} as const satisfies Record<string, GenerationWorkflowDefinition>

export type GenerationWorkflowVersion = keyof typeof generationWorkflowRegistry

export function getGenerationWorkflow(version: string): GenerationWorkflowDefinition {
  const workflow = generationWorkflowRegistry[version as GenerationWorkflowVersion]
  if (!workflow) throw new TypeError(`生成流程未注册：${version}`)
  return workflow
}

export function generationWorkflowIssues(
  workflow: GenerationWorkflowDefinition,
): GenerationWorkflowIssue[] {
  const issues: GenerationWorkflowIssue[] = []
  const nodeKeys = new Set(workflow.nodes.map((node) => node.nodeKey))
  if (nodeKeys.size !== workflow.nodes.length) {
    issues.push({ code: 'DUPLICATE_NODE', path: 'nodes', messageZh: '生成流程节点键必须唯一' })
  }

  const producedVersions = new Set<string>()
  for (const [index, node] of workflow.nodes.entries()) {
    for (const dependency of node.dependsOn) {
      if (!nodeKeys.has(dependency)) {
        issues.push({
          code: 'DEPENDENCY_NOT_FOUND',
          path: `nodes[${index}].dependsOn`,
          messageZh: `生成流程依赖的节点不存在：${dependency}`,
        })
      }
      const dependencyIndex = workflow.nodes.findIndex((item) => item.nodeKey === dependency)
      if (dependencyIndex >= index) {
        issues.push({
          code: 'DEPENDENCY_ORDER_INVALID',
          path: `nodes[${index}].dependsOn`,
          messageZh: `节点依赖必须指向已经完成的前置节点：${dependency}`,
        })
      }
    }
    for (const schemaVersion of node.produces) {
      if (producedVersions.has(schemaVersion)) {
        issues.push({
          code: 'MODULE_PRODUCED_TWICE',
          path: `nodes[${index}].produces`,
          messageZh: `同一流程不能由多个节点生产相同模块版本：${schemaVersion}`,
        })
      }
      producedVersions.add(schemaVersion)
    }
  }

  const standard = getContentStandard(workflow.contentStandardVersion)
  for (const requirement of standard.manifest.modules) {
    if (requirement.required && !producedVersions.has(requirement.schemaVersion)) {
      issues.push({
        code: 'STANDARD_MODULE_NOT_PRODUCED',
        path: 'nodes.produces',
        messageZh: `生成流程没有生产内容标准允许的模块：${requirement.schemaVersion}`,
      })
    }
  }
  return issues
}
