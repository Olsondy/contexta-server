import {
  generationInputV1Schema,
  generationInputV2Schema,
  upgradeGenerationInputToV2,
} from '@/modules/content/generation/contracts'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'

export function validGenerationInputV1() {
  const taskPrompt = 'Generate one complete generated-content.v1 candidate.'
  const repairPrompt = 'Repair only {{candidate}} using {{errors}}.'
  return generationInputV1Schema.parse({
    schemaVersion: 'generation-input.v1',
    word: {
      wordId: '00000000-0000-4000-8000-000000000001',
      lemma: 'ubiquitous',
      normalizedLemma: 'ubiquitous',
      selectedSenseHints: [],
    },
    source: {
      sourceId: '00000000-0000-4000-8000-000000000002',
      kind: 'manual',
      name: 'Editorial seed list',
      licenseNote: 'Contexta editorial source.',
      usageBasis: 'Internal editorial production is permitted.',
    },
    scheme: {
      approvedGenerationSchemeId: '00000000-0000-4000-8000-000000000004',
      theme: {
        themeId: '00000000-0000-4000-8000-000000000010',
        themeScopeRevisionId: '00000000-0000-4000-8000-000000000011',
        name: 'Everyday life',
        sourceId: '00000000-0000-4000-8000-000000000002',
        sourceName: 'Editorial seed list',
        scenes: ['study', 'work'],
      },
      schemeHash: 'a'.repeat(64),
      goal: 'Create original contextual vocabulary practice for human review.',
      contentStandard: {
        standardKey: 'short-training',
        standardVersion: 'short-training.v2',
      },
      workflowVersion: 'short-training-workflow.v2',
      targetPurposes: ['purpose-f63e4eb21b5509133c38c93b'],
      enabledOptionalModules: [],
      contentRules: {
        examplesPerSense: 2,
        anchorReading: { minWords: 120, maxWords: 180, minParagraphs: 2, maxParagraphs: 3 },
        questionBlueprint: {
          readingSingleChoice: 4,
          vocabularySingleChoice: 4,
          readingTrueFalse: 1,
          vocabularyTrueFalse: 1,
        },
        contentLanguage: 'en',
        translationLanguage: 'zh-CN',
        difficulty: 'B2',
        anchorReadingCount: 1,
        transferContextsPerSense: 1,
        scenes: ['study', 'work'],
        analysis: { keyPoints: true, sense: true, usage: true },
      },
    },
    promptTemplates: {
      systemPolicy: 'Generate original structured content for human review.',
      task: taskPrompt,
      repair: repairPrompt,
    },
    promptSnapshot: {
      systemPolicyVersion: 'content-generation-system.v1',
      promptBundleVersionId: 'prompt-bundle-default-v2',
      content: {
        taskPromptVersionId: 'content-task-v1',
        repairPromptVersionId: 'content-repair-v1',
        renderedPromptHash: stableGenerationHash(taskPrompt),
        repairPromptTemplateHash: stableGenerationHash(repairPrompt),
      },
    },
    routingSnapshot: {
      routingPolicyVersionId: 'routing-mock-v2',
      content: {
        provider: 'mock',
        model: 'contexta-mock-agent-v1',
        temperature: 0,
        timeoutMs: 5_000,
        maxOutputTokens: 8_000,
      },
      maxCalls: 2,
      maxTotalTokens: 24_000,
      executionPolicy: {
        maxRepairAttemptsPerStage: 1,
        maxJobAttempts: 3,
        retryBackoffBaseMs: 1_000,
        retryBackoffMaxMs: 60_000,
        maxConcurrentProviderCalls: 2,
        maxProviderTokens: 1_000_000,
        maxConcurrentSchemeCalls: 2,
        maxSchemeTokens: 100_000,
      },
    },
    execution: {
      snapshotHash: 'b'.repeat(64),
      selectionSnapshotId: '00000000-0000-4000-8000-000000000005',
      selectionHash: 'd'.repeat(64),
      selectionWordIds: ['00000000-0000-4000-8000-000000000001'],
      providerVersionId: '00000000-0000-4000-8000-000000000006',
      modelVersionId: '00000000-0000-4000-8000-000000000007',
      providerProtocol: 'mock',
      platformPolicyVersion: 'content-generation-system.v1',
      platformPolicyHash: 'e'.repeat(64),
      domainPolicyVersion: 'content-domain-policy.v1',
      domainPolicyHash: 'f'.repeat(64),
    },
    batch: {
      generationBatchId: '00000000-0000-4000-8000-000000000008',
      purposeGroupId: '00000000-0000-4000-8000-000000000009',
      selectionSnapshotId: '00000000-0000-4000-8000-000000000005',
    },
    approvedContexts: [],
    requestedBy: {
      adminUserId: 'admin-test',
      trigger: 'initial',
      regenerationKey: 'initial-import-1',
    },
    createdAt: '2026-08-22T00:00:00.000Z',
    inputHash: 'c'.repeat(64),
  })
}

export function validGenerationInputV2() {
  const upgraded = upgradeGenerationInputToV2(validGenerationInputV1())
  const { createdAt, inputHash: _inputHash, ...body } = upgraded
  return generationInputV2Schema.parse({
    ...body,
    createdAt,
    inputHash: stableGenerationHash(body),
  })
}

// Existing recovery fixtures intentionally exercise historical v1 inputs.
export const validGenerationInput = validGenerationInputV1
