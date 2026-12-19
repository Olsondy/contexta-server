import { describe, expect, it } from 'vitest'
import { resolveAgentConfiguration } from '@/modules/content/generation/agent-configuration-resolver'
import {
  contentOperationsIntentKeys,
  contentOperationsPromptOperationKeys,
} from '@/modules/content/generation/content-operations-agent'
import { createDefaultContentPromptOperations } from '@/modules/content/generation/default-content-agent'
import { MockSchemeAgentProvider } from '@/modules/content/generation/scheme-chat-provider'

describe('content operations domain package', () => {
  it('registers four bounded intents whose prompt operations are all defined', () => {
    const { configuration } = resolveAgentConfiguration()
    const prompts = createDefaultContentPromptOperations()

    expect(configuration.intents.map((intent) => intent.intentKey)).toEqual(
      contentOperationsIntentKeys,
    )
    expect(Object.keys(prompts)).toEqual(contentOperationsPromptOperationKeys)
    const required = [
      ...configuration.intents.flatMap((intent) => intent.promptOperationKeys),
      ...configuration.recipes.flatMap((recipe) => recipe.promptOperationKeys),
    ]
    expect(required.every((operationKey) => Boolean(prompts[operationKey]))).toBe(true)
    expect(configuration.recipes.map((recipe) => recipe.recipeKey)).toEqual([
      'vocabulary-training.v1',
    ])
  })

  it.each([
    ['查询当前词本的信息', 'get_wordbook_summary', 'wordbook_inspect'],
    ['统计一下当前词条有多少记录', 'get_content_statistics', 'content_stats'],
    ['查看最近生成任务的进度', 'get_task_summary', 'task_inspect'],
  ])('routes %s through the bounded read tool', async (message, expectedTool, intent) => {
    const calls: string[] = []
    const result = await new MockSchemeAgentProvider().analyze(
      { message, conversation: [] },
      {
        async execute(name) {
          calls.push(name)
          return { status: 'found' }
        },
      },
    )

    expect(calls).toEqual([expectedTool])
    expect(result.analysis.intent).toBe(intent)
  })
})
