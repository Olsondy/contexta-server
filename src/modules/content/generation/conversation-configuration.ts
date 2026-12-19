import { inArray } from 'drizzle-orm'
import { db } from '@/db/client'
import { agentCopyScopes, agentCopyVersions } from '@/db/schema'
import type { DbHandle } from '@/modules/audit/service'
import { ContentServiceError } from '@/modules/content/service-contracts'
import {
  type AgentConfigurationResolution,
  type AgentResolvedConfiguration,
  agentResolvedConfigurationSchema,
  type CopyVersionInput,
  resolveAgentConfiguration,
} from './agent-configuration-resolver'
import { stableGenerationHash } from './stable-hash'

type ResolvedRecipe = AgentResolvedConfiguration['recipes'][number]

/** Resolves the code definitions with every scope's current operator copy. */
export async function resolveCurrentAgentConfiguration(
  handle: DbHandle = db,
): Promise<AgentConfigurationResolution> {
  const scopes = await handle.select().from(agentCopyScopes)
  const versionIds = scopes.map((scope) => scope.currentVersionId)
  const versions = versionIds.length
    ? await handle.select().from(agentCopyVersions).where(inArray(agentCopyVersions.id, versionIds))
    : []
  const versionById = new Map(versions.map((version) => [version.id, version]))
  const copies: Record<string, CopyVersionInput> = {}
  for (const scope of scopes) {
    const version = versionById.get(scope.currentVersionId)
    if (!version || version.scope !== scope.scope) {
      throw new ContentServiceError('Agent 文案当前版本记录不一致', 'INVALID_STATE')
    }
    if (stableGenerationHash(version.content) !== version.contentHash) {
      throw new ContentServiceError('Agent 文案版本 hash 校验失败', 'INVALID_STATE')
    }
    copies[scope.scope] = {
      versionId: version.id,
      version: version.version,
      content: version.content,
    }
  }
  return resolveAgentConfiguration({ copies })
}

/**
 * Reads a frozen configuration snapshot. A snapshot written by an older code definition that
 * the current release cannot parse leaves its Objective or Conversation read-only.
 */
export function readConversationConfiguration(conversation: {
  agentConfiguration: unknown
  agentConfigurationHash: string
}): AgentResolvedConfiguration {
  const parsed = agentResolvedConfigurationSchema.safeParse(conversation.agentConfiguration)
  if (!parsed.success) {
    throw new ContentServiceError(
      '该会话使用的助手配置版本已不再支持，只能查看历史记录',
      'INVALID_STATE',
    )
  }
  if (stableGenerationHash(parsed.data) !== conversation.agentConfigurationHash) {
    throw new ContentServiceError('会话冻结的助手配置 hash 校验失败', 'INVALID_STATE')
  }
  return parsed.data
}

type FrozenConfigurationSource = {
  agentConfiguration: unknown
  agentConfigurationHash: string | null
}

/**
 * The configuration an Objective works under (ADR 0066): its own snapshot, or the Conversation's
 * for an Objective begun before Objectives carried one.
 */
export function readObjectiveConfiguration(
  objective: FrozenConfigurationSource | null | undefined,
  conversation: { agentConfiguration: unknown; agentConfigurationHash: string },
): { configuration: AgentResolvedConfiguration; configurationHash: string } {
  const source =
    objective?.agentConfigurationHash && objective.agentConfiguration
      ? {
          agentConfiguration: objective.agentConfiguration,
          agentConfigurationHash: objective.agentConfigurationHash,
        }
      : conversation
  return {
    configuration: readConversationConfiguration(source),
    configurationHash: source.agentConfigurationHash,
  }
}

export function conversationRecipe(
  configuration: AgentResolvedConfiguration,
  recipeKey?: string | null,
): ResolvedRecipe {
  const recipe = recipeKey
    ? configuration.recipes.find((candidate) => candidate.recipeKey === recipeKey)
    : configuration.recipes[0]
  if (!recipe) {
    throw new ContentServiceError('会话冻结的配置没有开放该内容类型', 'INVALID_STATE')
  }
  return recipe
}
