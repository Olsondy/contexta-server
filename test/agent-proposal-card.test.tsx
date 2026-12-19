import { Children, cloneElement, isValidElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { AgentProposalAudioFields } from '@/components/agent/agent-proposal-audio-fields'
import { AgentProposalCard } from '@/components/agent/agent-proposal-card'
import {
  initialPurposePlanDraft,
  purposePlanApproval,
} from '@/components/agent/agent-proposal-purpose-plan'
import { Select } from '@/components/ui/select'
import {
  acceptsWordbookDescriptionEdit,
  WordbookDescriptionField,
} from '@/components/wordbook-description-field'
import { WordbookForm } from '@/components/wordbook-form'
import {
  batchAudioSelectionSchema,
  defaultBatchAudioSelection,
} from '@/modules/content/tts/batch-audio-selection'
import { wordbookDescriptionSchema } from '@/modules/content/wordbook-description'

const word = (lemma: string) => ({
  entityType: 'content_word',
  displayValue: lemma,
  normalizedValue: lemma,
})

const plan = (purposeCode: string, purposeName: string) => ({
  purposeCode,
  purposeName,
  purposeIsNew: false,
  theme: {
    mode: 'new' as const,
    name: '留学生活',
    scenes: ['校园'],
  },
  suggestedName: `${purposeName}词本`,
  suggestedTitleEn: `${purposeName} Words`,
  suggestedDescription: '通过校园场景理解与运用常见词汇。',
  reusableWordIds: [],
  wordRegistration: { newLemmas: [], archivedLemmas: [], provenance: 'operator_list' as const },
})

describe('multi-purpose proposal card', () => {
  it('shows shared requirements once and each purpose with its own words and overlaps', () => {
    const card = (
      <AgentProposalCard
        proposal={{
          id: '11111111-1111-4111-8111-111111111111',
          objectiveId: '22222222-2222-4222-8222-222222222222',
          kind: 'scheme_draft',
          status: 'pending',
          contentHash: 'a'.repeat(64),
          expectedTargetVersion: null,
          inputSummary: { title: '双用途方案' },
          body: {
            schemaVersion: 'approved-scheme-proposal.v2',
            title: '双用途方案',
            confirmedFacts: {
              learningPurposes: ['雅思', '日常英语'],
              questionsPerWord: 4,
              purposes: {
                雅思: { difficulty: 'C1', targetWords: [word('abandon'), word('hypothesis')] },
                日常英语: { difficulty: 'B1', targetWords: [word('abandon'), word('grocery')] },
              },
            },
            purposePlans: [
              plan('purpose-0123456789abcdef01234567', '雅思'),
              plan('purpose-89abcdef0123456789abcdef', '日常英语'),
            ],
            contentStandardRef: 'short-training.v2',
            workflowRef: 'short-training-workflow.v2',
            promptArtifacts: [
              {
                stage: 'content',
                taskPromptVersionId: 'content.v1',
                taskPromptTemplate: 'Generate content.',
                taskPromptHash: 'b'.repeat(64),
              },
            ],
            outputContract: { schemaVersion: 'content-package.v2', moduleVersions: ['lexical.v1'] },
            validationPolicy: { rulesVersion: 'rules.v1', requiredChecks: ['schema'] },
            evaluationPolicy: { suiteVersion: 'suite.v1', minimumPassRate: 1 },
            executionPolicy: { maxRepairAttemptsPerStage: 1, maxCalls: 2, maxTotalTokens: 5_000 },
          },
          createdAt: '2026-10-03T00:00:00.000Z',
          resolvedAt: null,
        }}
        canWrite
        canApprove
        executionModels={[
          {
            modelVersionId: '44444444-4444-4444-8444-444444444444',
            providerVersionId: '55555555-5555-4555-8555-555555555555',
            providerDisplayName: 'Mock Provider',
            modelDisplayName: 'Mock Model',
            providerCode: 'mock-provider',
            supplierModelId: 'mock-model',
            protocol: 'mock',
            modelVersion: 1,
          },
        ]}
        sourceModelVersionId="66666666-6666-4666-8666-666666666666"
        audioOptions={null}
        productionCandidates={[]}
        pending={false}
        onOpenArtifact={vi.fn()}
        onApply={vi.fn()}
        onReject={vi.fn()}
      />
    )
    const html = renderToStaticMarkup(card)
    const preset = renderToStaticMarkup(
      cloneElement(card, { sourceModelVersionId: '44444444-4444-4444-8444-444444444444' }),
    )
    const confirmButton = /<button([^>]*)>(?:(?!<\/button>).)*确认并创建任务<\/button>/
    expect(html).toContain('选择模型')
    expect(html.match(confirmButton)?.[1]).toContain('disabled=""')
    expect(preset).toContain('Mock Provider · Mock Model')
    expect(preset.match(confirmButton)?.[1]).not.toContain('disabled=""')

    expect(html.split('每词题目数').length - 1).toBe(1)
    expect(html).toContain('雅思词本')
    expect(html).toContain('日常英语词本')
    expect(html).toContain('通过校园场景理解与运用常见词汇。')
    expect(html).toContain('/40 字')
    expect(html).toContain('C1')
    expect(html).toContain('B1')
    expect(html).toContain('与“日常英语”重叠 1 个')
    expect(html).toContain('与“雅思”重叠 1 个')
    expect(html.replace(/<[^>]+>/g, '')).not.toContain('purpose-0123456789abcdef01234567')
  })
})

describe('named existing wordbook on the proposal card', () => {
  const joinedPlan = {
    ...plan('purpose-0123456789abcdef01234567', '雅思'),
    suggestedName: '雅思核心词',
    suggestedTitleEn: 'IELTS Core Words',
    existingWordbook: {
      wordbookId: '33333333-3333-4333-8333-333333333333',
      name: '雅思核心词',
      addedWordCount: 1,
    },
  }
  const purposeFacts = {
    targetWords: [word('abandon'), word('hypothesis')],
    targetWordbook: {
      entityType: 'wordbook',
      entityId: '33333333-3333-4333-8333-333333333333',
      displayValue: '雅思核心词',
    },
  }

  it('joins the named wordbook by default and seeds the new-wordbook form when cancelled', () => {
    const draft = initialPurposePlanDraft(joinedPlan)
    const joined = purposePlanApproval(joinedPlan, purposeFacts, draft)
    const created = purposePlanApproval(joinedPlan, purposeFacts, {
      ...draft,
      joinExistingWordbook: false,
    })

    expect(joined).toMatchObject({ existingWordbookId: '33333333-3333-4333-8333-333333333333' })
    expect(created).not.toHaveProperty('existingWordbookId')
    expect(joined).not.toHaveProperty('declineExistingWordbook')
    expect(created).toMatchObject({ declineExistingWordbook: true })
    expect(created).toMatchObject({ name: '雅思核心词', titleEn: 'IELTS Core Words' })
  })

  it('shows the wordbook to join instead of repeating it as a requirement', () => {
    const html = renderToStaticMarkup(
      <AgentProposalCard
        proposal={{
          id: '11111111-1111-4111-8111-111111111111',
          objectiveId: '22222222-2222-4222-8222-222222222222',
          kind: 'scheme_draft',
          status: 'pending',
          contentHash: 'a'.repeat(64),
          expectedTargetVersion: null,
          inputSummary: { title: '加入已有词本' },
          body: {
            schemaVersion: 'approved-scheme-proposal.v2',
            title: '加入已有词本',
            confirmedFacts: {
              learningPurposes: ['雅思'],
              questionsPerWord: 4,
              purposes: { 雅思: purposeFacts },
            },
            purposePlans: [joinedPlan],
            contentStandardRef: 'short-training.v2',
            workflowRef: 'short-training-workflow.v2',
            promptArtifacts: [
              {
                stage: 'content',
                taskPromptVersionId: 'content.v1',
                taskPromptTemplate: 'Generate content.',
                taskPromptHash: 'b'.repeat(64),
              },
            ],
            outputContract: { schemaVersion: 'content-package.v2', moduleVersions: ['lexical.v1'] },
            validationPolicy: { rulesVersion: 'rules.v1', requiredChecks: ['schema'] },
            evaluationPolicy: { suiteVersion: 'suite.v1', minimumPassRate: 1 },
            executionPolicy: { maxRepairAttemptsPerStage: 1, maxCalls: 2, maxTotalTokens: 5_000 },
          },
          createdAt: '2026-10-20T00:00:00.000Z',
          resolvedAt: null,
        }}
        canWrite
        canApprove
        executionModels={[]}
        sourceModelVersionId={null}
        audioOptions={null}
        productionCandidates={[]}
        pending={false}
        onOpenArtifact={vi.fn()}
        onApply={vi.fn()}
        onReject={vi.fn()}
      />,
    )
    const text = html.replace(/<[^>]+>/g, '')

    expect(text).toContain('加入已有词本“雅思核心词”')
    expect(text).toContain('将新增 1 个成员。')
    expect(text).not.toContain('目标词本')
  })
})

describe('new word source on the proposal card', () => {
  const purposeFacts = { targetWords: [word('abandon'), word('hypothesis')] }
  const newWordPlan = (defaultSource?: { sourceId: string; name: string }) => ({
    ...plan('purpose-0123456789abcdef01234567', '雅思'),
    wordRegistration: {
      newLemmas: ['hypothesis'],
      archivedLemmas: [],
      provenance: 'third_party_list' as const,
      ...(defaultSource ? { defaultSource } : {}),
    },
  })
  const renderCard = (purposePlan: ReturnType<typeof newWordPlan> | ReturnType<typeof plan>) =>
    renderToStaticMarkup(
      <AgentProposalCard
        proposal={{
          id: '11111111-1111-4111-8111-111111111111',
          objectiveId: '22222222-2222-4222-8222-222222222222',
          kind: 'scheme_draft',
          status: 'pending',
          contentHash: 'a'.repeat(64),
          expectedTargetVersion: null,
          inputSummary: { title: '雅思方案' },
          body: {
            schemaVersion: 'approved-scheme-proposal.v2',
            title: '雅思方案',
            confirmedFacts: {
              learningPurposes: ['雅思'],
              questionsPerWord: 4,
              purposes: { 雅思: purposeFacts },
            },
            purposePlans: [purposePlan],
            contentStandardRef: 'short-training.v2',
            workflowRef: 'short-training-workflow.v2',
            promptArtifacts: [
              {
                stage: 'content',
                taskPromptVersionId: 'content.v1',
                taskPromptTemplate: 'Generate content.',
                taskPromptHash: 'b'.repeat(64),
              },
            ],
            outputContract: { schemaVersion: 'content-package.v2', moduleVersions: ['lexical.v1'] },
            validationPolicy: { rulesVersion: 'rules.v1', requiredChecks: ['schema'] },
            evaluationPolicy: { suiteVersion: 'suite.v1', minimumPassRate: 1 },
            executionPolicy: { maxRepairAttemptsPerStage: 1, maxCalls: 2, maxTotalTokens: 5_000 },
          },
          createdAt: '2026-10-21T00:00:00.000Z',
          resolvedAt: null,
        }}
        canWrite
        canApprove
        executionModels={[]}
        sourceModelVersionId={null}
        audioOptions={null}
        productionCandidates={[]}
        pending={false}
        onOpenArtifact={vi.fn()}
        onApply={vi.fn()}
        onReject={vi.fn()}
      />,
    ).replace(/<[^>]+>/g, ' ')

  it('confirms content theme without assigning a source to new Words', () => {
    const purposePlan = newWordPlan()
    const draft = initialPurposePlanDraft(purposePlan)
    expect(renderCard(purposePlan)).not.toContain('新词来源')
    expect(renderCard(purposePlan)).not.toContain('内容来源')
    expect(purposePlanApproval(purposePlan, purposeFacts, draft)).toMatchObject({
      theme: { mode: 'new', name: '留学生活' },
    })
    expect(purposePlanApproval(purposePlan, purposeFacts, draft)).not.toHaveProperty(
      'newWordSourceId',
    )
  })
  it('requires a theme on old proposals before approval', () => {
    const purposePlan = { ...newWordPlan(), theme: undefined }
    expect(
      purposePlanApproval(purposePlan, purposeFacts, initialPurposePlanDraft(purposePlan)),
    ).toBeNull()
  })
})

describe('wordbook description confirmation', () => {
  const purpose = plan('purpose-0123456789abcdef01234567', '雅思')
  const facts = { targetWords: [word('abandon')] }
  it('submits edited or cleared descriptions and omits metadata when joining', () => {
    const draft = initialPurposePlanDraft(purpose)
    expect(draft.wordbookDescription).toBe(purpose.suggestedDescription)
    expect(
      purposePlanApproval(purpose, facts, { ...draft, wordbookDescription: ' 人工修改。 ' }),
    ).toMatchObject({ description: '人工修改。' })
    expect(
      purposePlanApproval(purpose, facts, { ...draft, wordbookDescription: '' }),
    ).toMatchObject({ description: '' })
    expect(
      purposePlanApproval(purpose, facts, { ...draft, wordbookDescription: '词'.repeat(41) }),
    ).toBeNull()
    const joined = {
      ...purpose,
      existingWordbook: {
        wordbookId: '11111111-1111-4111-8111-111111111111',
        name: '已有词本',
        addedWordCount: 1,
      },
    }
    const joinedDraft = initialPurposePlanDraft(joined)
    expect(purposePlanApproval(joined, facts, joinedDraft)).not.toHaveProperty('description')
    expect(
      purposePlanApproval(joined, facts, { ...joinedDraft, joinExistingWordbook: false }),
    ).toMatchObject({ description: purpose.suggestedDescription })
    const { suggestedDescription: _description, ...legacy } = purpose
    expect(initialPurposePlanDraft(legacy).wordbookDescription).toBe('')
  })
  it('uses the same description field on manual create and edit forms', () => {
    for (const mode of ['create', 'edit'] as const) {
      const html = renderToStaticMarkup(
        <WordbookForm
          mode={mode}
          state={{}}
          pending={false}
          formAction={vi.fn()}
          defaultValues={{
            name: '词本',
            titleEn: 'Words',
            coverPresetKey: 'arch-book',
            purposeName: '雅思',
            description: '词'.repeat(41),
          }}
        />,
      )
      expect(html).toContain('41/40 字')
      expect(html).toContain('描述不能超过 40 个字')
      expect(html).not.toContain('maxlength="500"')
      expect(html).toContain('词'.repeat(41))
    }
  })
  it('counts Unicode code points and rejects 41 characters without truncation', () => {
    const boundary = `${'𠮷'.repeat(37)}A，1`
    expect(wordbookDescriptionSchema.parse(` ${boundary} `)).toBe(boundary)
    expect(wordbookDescriptionSchema.safeParse(`${boundary}字`).success).toBe(false)
    expect(acceptsWordbookDescriptionEdit(boundary, `${boundary}字`)).toBe(false)
    expect(acceptsWordbookDescriptionEdit('词'.repeat(80), '词'.repeat(79))).toBe(true)
    expect(acceptsWordbookDescriptionEdit('词'.repeat(80), '词'.repeat(81))).toBe(false)
    const html = renderToStaticMarkup(
      <WordbookDescriptionField id="description" value={'词'.repeat(41)} onValueChange={vi.fn()} />,
    )
    expect(html).toContain('41/40 字')
    expect(html).toContain('描述不能超过 40 个字')
    expect(html).toContain('aria-invalid="true"')
  })
})

describe('batch audio on the confirmation card', () => {
  const options = {
    providerName: 'Fish Audio 官方云端语音合成（s1 克隆音色 · 生产主服务）',
    accents: { american: { voiceName: '美音朗读' }, british: { voiceName: '英音朗读' } },
  }

  function findControl<T>(
    element: ReactNode,
    matches: (props: Record<string, unknown>, type: unknown) => boolean,
  ): T {
    let found: T | undefined
    function search(node: ReactNode) {
      Children.forEach(node, (child) => {
        if (found || !isValidElement<Record<string, unknown>>(child)) return
        if (matches(child.props, child.type)) found = child.props as T
        else search(child.props.children as ReactNode)
      })
    }
    search(element)
    if (!found) throw new Error('Expected confirmation card control')
    return found
  }

  it('keeps selections when turning audio off and resets kinds when adding an accent back', () => {
    let selection = defaultBatchAudioSelection(options)
    const fields = () =>
      AgentProposalAudioFields({
        options,
        selection,
        disabled: false,
        onChange: (value) => {
          selection = value
        },
      })
    expect(renderToStaticMarkup(fields())).toContain(options.providerName)
    expect(renderToStaticMarkup(fields())).toContain('美音 · 美音朗读')
    expect(renderToStaticMarkup(fields())).toContain('英音 · 英音朗读')
    expect(selection.accents).toEqual({
      american: { word: true, reading: true, question: false },
      british: { word: true },
    })
    findControl<{ onCheckedChange: (checked: boolean) => void }>(
      fields(),
      (props) => props['aria-label'] === '题目',
    ).onCheckedChange(true)
    const toggle = (value: boolean) =>
      findControl<{ onCheckedChange: (checked: boolean) => void }>(
        fields(),
        (props) => props['aria-label'] === '音频',
      ).onCheckedChange(value)
    toggle(false)
    expect(renderToStaticMarkup(fields())).not.toContain('英音 · 英音朗读')
    expect(selection.enabled).toBe(false)
    toggle(true)
    expect(selection.accents.american?.question).toBe(true)
    findControl<{ onClick: () => void }>(
      fields(),
      (props) => props['aria-label'] === '移除美音',
    ).onClick()
    expect(selection.accents.american).toBeUndefined()
    expect(renderToStaticMarkup(fields())).toContain('+ 添加口音')
    findControl<{ onValueChange: (value: string) => void }>(
      fields(),
      (_props, type) => type === Select,
    ).onValueChange('american')
    expect(batchAudioSelectionSchema.parse(selection)).toEqual({
      enabled: true,
      accents: {
        american: { word: true, reading: true, question: false },
        british: { word: true },
      },
    })
  })

  it('shows the service without blocks after a switch, and disables audio without a service', () => {
    const render = (
      current: typeof options | { providerName: string; accents: Record<string, never> } | null,
    ) =>
      renderToStaticMarkup(
        <AgentProposalAudioFields
          options={current}
          selection={defaultBatchAudioSelection(current)}
          disabled={false}
          onChange={vi.fn()}
        />,
      )
    expect(render({ providerName: '本地语音', accents: {} })).toContain('本地语音')
    expect(render({ providerName: '本地语音', accents: {} })).not.toContain('添加口音')
    expect(render(null)).toContain('本批只生成文本')
    expect(render(null)).toMatch(
      /<span[^>]*role="switch"[^>]*aria-disabled="true"[^>]*aria-checked="false"[^>]*aria-label="音频"/u,
    )
  })

  it('rejects unknown accents and kinds outside the per-accent registry', () => {
    for (const accents of [
      { other: { word: true } },
      { british: { word: true, reading: false } },
    ]) {
      expect(batchAudioSelectionSchema.safeParse({ enabled: true, accents }).success).toBe(false)
    }
  })
})
