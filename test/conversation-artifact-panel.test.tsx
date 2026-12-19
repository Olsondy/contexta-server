import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { AgentProposalCard } from '@/components/agent/agent-proposal-card'
import { ConversationArtifactPanel } from '@/components/agent/conversation-artifact-panel'
import { agentConfigurationRef } from '@/modules/content/generation/agent-configuration-resolver'
import type {
  SchemeWorkbenchApprovedSchemeDto,
  SchemeWorkbenchProposalDto,
} from '@/modules/content/generation/workbench-service'
import { defaultResolvedAgentConfiguration } from './fixtures/agent-configuration'

vi.mock('@/app/dashboard/(protected)/content-plans/actions', () => ({
  getConversationArtifactBatchAction: vi.fn(),
}))

const { configuration, configurationHash } = defaultResolvedAgentConfiguration()
const scheme: SchemeWorkbenchApprovedSchemeDto = {
  id: '4f6a4e69-c138-4f38-9320-b35a0da14e92',
  title: '高频词巩固练习',
  intentKey: 'content.generate',
  schemeHash: 'fixture-scheme-hash',
  conversationId: 'fixture-conversation',
  objectiveId: 'fixture-objective',
  proposalId: 'fixture-proposal',
  approvedAt: '2026-09-24T09:42:00.000Z',
  configuration: {
    schemaVersion: 'approved-generation-scheme.v2',
    id: '4f6a4e69-c138-4f38-9320-b35a0da14e92',
    intentKey: 'content.generate',
    title: '高频词巩固练习',
    provenance: {
      agentConfiguration: agentConfigurationRef(configuration, configurationHash),
      conversationId: 'fixture-conversation',
      proposalId: 'fixture-proposal',
      approvalId: 'fixture-approval',
    },
    confirmedFactsSnapshot: {
      strategySchemaVersion: 'agent-clarification-strategy.v1',
      values: {},
      factsHash: 'a'.repeat(64),
    },
    promptArtifacts: [],
    outputContract: { schemaVersion: 'content-package.v2', moduleVersions: ['lexical.v1'] },
    validationPolicy: { rulesVersion: 'generation-scheme-rules.v5', requiredChecks: ['schema'] },
    evaluationPolicy: { suiteVersion: 'content-scheme-evaluation.v2', minimumPassRate: 1 },
    executionPolicy: { maxRepairAttemptsPerStage: 1, maxCalls: 2, maxTotalTokens: 50_000 },
    compilation: {
      compilerVersion: 'approved-scheme-compiler.v1',
      compilerInputHash: 'a'.repeat(64),
      schemeHash: 'b'.repeat(64),
    },
    approvedAt: '2026-09-24T09:42:00.000Z',
    approvedByAdminUserId: 'fixture-admin',
    contentSpec: {
      contentStandardRef: 'short-training.v2',
      workflowRef: 'short-training-workflow.v2',
      enabledOptionalModules: [],
      compiledPromptConstraints: [],
      purposes: [
        {
          code: 'purpose-0123456789abcdef01234567',
          name: '雅思语境',
          guidance: '面向学术阅读常见话题。',
          goal: '能在会议讨论中准确辨析这些词。',
          difficulty: 'B1',
          scenes: ['学术讨论'],
          theme: {
            themeId: 'theme-id',
            themeScopeRevisionId: 'scope-id',
            name: '综合语境',
            scenes: ['学术讨论'],
          },
          targetScope: {
            mode: 'select_by_criteria',
            requestedItemCount: 3,
            selectionCriteria: '学术高频词',
          },
        },
        {
          code: 'purpose-89abcdef0123456789abcdef',
          name: '日常英语',
          guidance: '日常对话场景。',
          goal: '在日常对话里自然使用这些词。',
          difficulty: 'C1',
          scenes: ['购物'],
          targetScope: {
            mode: 'select_by_criteria',
            requestedItemCount: 5,
            selectionCriteria: '日常高频词',
          },
        },
      ],
      rules: {
        readingLength: { minWords: 120, maxWords: 160 },
        questionsPerItem: 4,
        questionDistribution: {
          readingSingleChoice: 1,
          vocabularySingleChoice: 1,
          readingTrueFalse: 1,
          vocabularyTrueFalse: 1,
        },
        analysisDepth: 'standard',
      },
    },
  },
  // Renamed since approval; the purpose without an entry keeps its frozen name.
  currentNames: {
    purposes: { 'purpose-0123456789abcdef01234567': '雅思' },
    themes: { 'theme-id': '综合' },
  },
}

describe('conversation artifact panel', () => {
  it('renders no panel when collapsed', () => {
    expect(
      renderToStaticMarkup(
        <ConversationArtifactPanel scheme={scheme} open={false} onClose={() => {}} />,
      ),
    ).toBe('')
  })

  it('shows only the selected scheme and a single batch section', () => {
    const html = renderToStaticMarkup(
      <ConversationArtifactPanel scheme={scheme} title="高频词巩固练习" open onClose={() => {}} />,
    )
    expect(html).toContain('高频词巩固练习')
    expect(html).toContain('学习用途：雅思')
    expect(html).not.toContain('雅思语境')
    expect(html).toContain('学习用途：日常英语')
    expect(html).toContain('学习目标')
    expect(html).toContain('内容主题')
    expect(html).toContain('综合')
    expect(html).not.toContain('综合语境')
    // ADR 0113: the theme carries no source; even historical schemes do not show one.
    expect(html).not.toContain('内容来源')
    expect(html).toContain('能在会议讨论中准确辨析这些词。')
    expect(html).not.toContain('学习方向')
    expect(html).toContain('120–160 词')
    expect(html).toContain('全部词条')
    expect(html).toContain('后台任务')
    expect(html).toContain('aria-label="打开任务中心"')
    expect(html).not.toContain('在任务中心查看')
    expect(html).not.toContain('会话任务')
  })

  it('shows the purpose name, guidance and contexts instead of the generated code', () => {
    const html = renderToStaticMarkup(
      <ConversationArtifactPanel scheme={scheme} open onClose={() => {}} />,
    )
    expect(html).toContain('用途说明')
    expect(html).toContain('面向学术阅读常见话题。')
    expect(html).toContain('内容场景')
    expect(html).toContain('学术讨论')
    // Each purpose keeps its own difficulty, contexts and word count.
    expect(html).toContain('C1')
    expect(html).toContain('购物')
    expect(html).toContain('5 个词')
    expect(html).not.toContain('purpose-0123456789abcdef01234567')
  })

  it('shows an empty state when no scheme has been approved', () => {
    const html = renderToStaticMarkup(
      <ConversationArtifactPanel scheme={null} open onClose={() => {}} />,
    )
    expect(html).toContain('当前会话没有已确认的方案')
  })
})

describe('confirmed proposal receipt', () => {
  it('condenses an approved proposal to a quiet record', () => {
    const base = {
      proposal: {
        id: '4f6a4e69-c138-4f38-9320-b35a0da14e92',
        objectiveId: '4f6a4e69-c138-4f38-9320-b35a0da14e93',
        kind: 'scheme_draft',
        status: 'applied',
        contentHash: 'a'.repeat(64),
        expectedTargetVersion: null,
        inputSummary: { title: '高频词巩固练习' },
        body: {},
        createdAt: '2026-09-24T09:42:00.000Z',
        resolvedAt: '2026-09-24T09:43:00.000Z',
      } as SchemeWorkbenchProposalDto,
      canWrite: true,
      canApprove: true,
      executionModels: [],
      sourceModelVersionId: null,
      audioOptions: null,
      productionCandidates: [],
      pending: false,
      approvedTitle: '高频词巩固练习',
      approvedSchemeId: scheme.id,
      onOpenArtifact: () => {},
      onApply: () => {},
      onReject: () => {},
    }
    const html = renderToStaticMarkup(<AgentProposalCard {...base} />)
    expect(html).toContain('方案已确认')
    expect(html).toContain('查看产物')
    expect(html).not.toContain('确认生成范围')
  })
})
