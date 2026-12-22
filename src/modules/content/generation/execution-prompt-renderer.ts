import { z } from 'zod'
import {
  CONTENT_DOMAIN_POLICY,
  CONTENT_EXECUTION_POLICY,
  contentExecutionPolicyRef,
  currentAgentPolicyRefs,
} from './agent-policy'
import { approvedGenerationSchemeSchema } from './approved-scheme'
import { assignCreationCard, renderCreationCard } from './creation-card'
import { renderDifficultyGuide } from './difficulty-guide'
import { explicitContentModelSelectionSchema } from './execution-model-contracts'
import { sourceFreePromptArtifact } from './source-free-prompt'
import { stableGenerationHash } from './stable-hash'

const nonEmptyTextSchema = z.string().trim().min(1)
const identifierSchema = nonEmptyTextSchema.max(160)
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/i)

const executionWordV1Schema = z.strictObject({
  wordId: z.uuid(),
  lemma: nonEmptyTextSchema.max(240),
  normalizedLemma: nonEmptyTextSchema.max(240),
  selectedSenseHints: z.array(z.record(z.string(), z.unknown())).max(20),
  source: z.strictObject({
    sourceId: z.uuid(),
    kind: z.enum(['manual', 'licensed', 'public_domain']),
    name: nonEmptyTextSchema.max(240),
    licenseNote: nonEmptyTextSchema.max(2_000),
    usageBasis: nonEmptyTextSchema.max(2_000),
  }),
  reviewedContexts: z
    .array(
      z.strictObject({
        contextId: identifierSchema,
        type: identifierSchema,
        body: nonEmptyTextSchema.max(40_000),
        licenseBasis: nonEmptyTextSchema.max(2_000),
        contentHash: sha256Schema,
      }),
    )
    .max(50),
})

export const contentGenerationExecutionSnapshotV1Schema = z.strictObject({
  schemaVersion: z.literal('content-generation-execution.v1'),
  executionId: z.uuid(),
  approvedSchemeId: z.uuid(),
  approvedSchemeHash: sha256Schema,
  selection: z.strictObject({
    snapshotId: z.uuid(),
    selectionHash: sha256Schema,
    wordIds: z.array(z.uuid()).min(1).max(500),
  }),
  word: executionWordV1Schema,
  operatorNote: z
    .strictObject({ text: nonEmptyTextSchema.max(500), hash: sha256Schema })
    .optional(),
  modelSelection: explicitContentModelSelectionSchema,
  policy: z.strictObject({
    platformVersion: identifierSchema,
    platformHash: sha256Schema,
    domainVersion: identifierSchema,
    domainHash: sha256Schema,
  }),
  stages: z
    .array(
      z.strictObject({
        stage: identifierSchema,
        taskPromptVersionId: identifierSchema,
        taskPromptTemplateHash: sha256Schema,
        renderedSystem: nonEmptyTextSchema.max(120_000),
        renderedUser: nonEmptyTextSchema.max(120_000),
        renderedPromptHash: sha256Schema,
        outputSchemaVersion: identifierSchema,
      }),
    )
    .min(1)
    .max(20),
  inputHash: sha256Schema,
  snapshotHash: sha256Schema,
  createdAt: z.iso.datetime({ offset: true }),
})

const executionWordSchema = executionWordV1Schema.omit({ source: true })
export const contentGenerationExecutionSnapshotV2Schema =
  contentGenerationExecutionSnapshotV1Schema.extend({
    schemaVersion: z.literal('content-generation-execution.v2'),
    word: executionWordSchema,
  })
export const contentGenerationExecutionSnapshotSchema = z.discriminatedUnion('schemaVersion', [
  contentGenerationExecutionSnapshotV1Schema,
  contentGenerationExecutionSnapshotV2Schema,
])

export type ContentGenerationExecutionSnapshot = z.infer<
  typeof contentGenerationExecutionSnapshotV2Schema
>

export type RenderExecutionPromptInput = {
  executionId: string
  approvedScheme: unknown
  purposeCode: string
  selection: {
    snapshotId: string
    selectionHash: string
    wordIds: string[]
  }
  word: z.infer<typeof executionWordSchema>
  operatorNote?: string
  modelSelection: z.infer<typeof explicitContentModelSelectionSchema>
  createdAt: string
}

function assertApprovedSchemeHash(scheme: z.infer<typeof approvedGenerationSchemeSchema>): void {
  const { compilation: _compilation, ...withoutHash } = scheme
  if (stableGenerationHash(withoutHash) !== scheme.compilation.schemeHash) {
    throw new Error('Approved Scheme hash 校验失败')
  }
}

/**
 * The operator note section is code-owned: it disappears without a note and always carries
 * the rule that it may only refine the frozen scheme.
 */
export function operatorNoteBlock(note: unknown): string {
  if (typeof note !== 'string' || !note.trim()) return ''
  return `运营补充说明（只能在冻结方案范围内细化；与方案冲突时以方案为准）：${JSON.stringify(note)}`
}

function renderTemplate(template: string, values: Record<string, unknown>): string {
  const allowed = new Set([
    'scheme',
    'word',
    'reviewedContexts',
    'purpose',
    'operatorNote',
    'creationCard',
    'difficultyGuide',
  ])
  return template.replace(/\{\{\s*([a-zA-Z][a-zA-Z0-9.]*)\s*\}\}/gu, (_match, key: string) => {
    if (!allowed.has(key)) throw new Error(`Content Prompt 使用了未注册变量：${key}`)
    if (key === 'operatorNote') return operatorNoteBlock(values.operatorNote)
    if (key === 'creationCard' || key === 'difficultyGuide') return String(values[key])
    return JSON.stringify(values[key] ?? null)
  })
}

export function renderContentGenerationExecution(
  rawInput: RenderExecutionPromptInput,
): ContentGenerationExecutionSnapshot {
  const scheme = approvedGenerationSchemeSchema.parse(rawInput.approvedScheme)
  assertApprovedSchemeHash(scheme)
  const selection = contentGenerationExecutionSnapshotV2Schema.shape.selection.parse(
    rawInput.selection,
  )
  const word = executionWordSchema.parse(rawInput.word)
  const operatorNoteText = rawInput.operatorNote?.trim()
  const operatorNote = operatorNoteText
    ? { text: operatorNoteText, hash: stableGenerationHash(operatorNoteText) }
    : undefined
  const modelSelection = explicitContentModelSelectionSchema.parse(rawInput.modelSelection)
  if (!selection.wordIds.includes(word.wordId)) {
    throw new Error('当前词条不属于冻结 Selection Snapshot')
  }
  const purpose = scheme.contentSpec.purposes.find(
    (candidate) => candidate.code === rawInput.purposeCode,
  )
  if (!purpose) throw new Error('学习用途不属于冻结 Approved Scheme')
  const currentPolicies = currentAgentPolicyRefs()
  if (
    scheme.provenance.agentConfiguration.platformPolicy.version !==
      currentPolicies.platformPolicy.version ||
    (scheme.provenance.agentConfiguration.domainPolicy.version !==
      currentPolicies.domainPolicy.version &&
      scheme.provenance.agentConfiguration.domainPolicy.version !== 'content-domain-policy.v1')
  ) {
    throw new Error('Approved Scheme 使用的安全 Policy 已过期，不能创建新执行')
  }
  // The scheme's freshness check stays on the conversation policies above; the call itself
  // carries the narrower execution policy because it has no tools.
  const executionPolicy = contentExecutionPolicyRef()
  const system = [
    `Content Execution Policy：\n${CONTENT_EXECUTION_POLICY}`,
    `Content Domain Policy：\n${CONTENT_DOMAIN_POLICY}`,
  ].join('\n\n')
  // Only this purpose's requirements reach the Worker: its rules join the shared ones, its name
  // and guidance render once through {{purpose}}, and the opaque purpose code stays out.
  const { purposes: _purposes, ...schemeContent } = scheme.contentSpec
  const commonValues = {
    scheme: {
      ...schemeContent,
      rules: {
        ...schemeContent.rules,
        goal: purpose.goal,
        difficulty: purpose.difficulty,
        scenes: purpose.scenes,
      },
    },
    reviewedContexts: word.reviewedContexts,
    // Goal, difficulty and contexts render once through the frozen scheme rules.
    purpose: { name: purpose.name, guidance: purpose.guidance },
    operatorNote: operatorNote?.text ?? null,
    difficultyGuide: renderDifficultyGuide(purpose.difficulty),
    creationCard: renderCreationCard(
      assignCreationCard({
        wordId: word.wordId,
        contentLine: `${purpose.code}:${purpose.theme?.themeId ?? ''}`,
        selectionWordIds: selection.wordIds,
        scenes: purpose.scenes,
        questionDistribution: schemeContent.rules.questionDistribution,
      }),
    ),
  }
  const stages = scheme.promptArtifacts.map((frozenArtifact) => {
    if (stableGenerationHash(frozenArtifact.taskPromptTemplate) !== frozenArtifact.taskPromptHash) {
      throw new Error(`Content Prompt ${frozenArtifact.taskPromptVersionId} hash 校验失败`)
    }
    // Every execution path renders through here, so no path can send a source to the model
    // (ADR 0113). The persisted scheme and its hash stay as frozen.
    const artifact = sourceFreePromptArtifact(frozenArtifact)
    const renderedUser = [
      renderTemplate(artifact.taskPromptTemplate, {
        ...commonValues,
        word,
      }),
      // Schemes frozen before these blocks existed carry no placeholder; they are appended there.
      ...(/\{\{\s*difficultyGuide\s*\}\}/u.test(artifact.taskPromptTemplate)
        ? []
        : [commonValues.difficultyGuide]),
      ...(/\{\{\s*creationCard\s*\}\}/u.test(artifact.taskPromptTemplate)
        ? []
        : [commonValues.creationCard]),
      ...(operatorNote && !/\{\{\s*operatorNote\s*\}\}/u.test(artifact.taskPromptTemplate)
        ? [operatorNoteBlock(operatorNote.text)]
        : []),
    ].join('\n\n')
    return {
      stage: artifact.stage,
      taskPromptVersionId: artifact.taskPromptVersionId,
      taskPromptTemplateHash: artifact.taskPromptHash,
      renderedSystem: system,
      renderedUser,
      renderedPromptHash: stableGenerationHash({ system, renderedUser }),
      outputSchemaVersion: scheme.outputContract.schemaVersion,
    }
  })
  const inputHash = stableGenerationHash({
    schemeHash: scheme.compilation.schemeHash,
    purposeCode: rawInput.purposeCode,
    selection,
    word,
    ...(operatorNote ? { operatorNote } : {}),
    modelSelection,
  })
  const withoutSnapshotHash = {
    schemaVersion: 'content-generation-execution.v2' as const,
    executionId: rawInput.executionId,
    approvedSchemeId: scheme.id,
    approvedSchemeHash: scheme.compilation.schemeHash,
    selection,
    word,
    ...(operatorNote ? { operatorNote } : {}),
    modelSelection,
    policy: {
      platformVersion: executionPolicy.version,
      platformHash: executionPolicy.hash,
      domainVersion: currentPolicies.domainPolicy.version,
      domainHash: currentPolicies.domainPolicy.hash,
    },
    stages,
    inputHash,
    createdAt: rawInput.createdAt,
  }
  return contentGenerationExecutionSnapshotV2Schema.parse({
    ...withoutSnapshotHash,
    snapshotHash: stableGenerationHash(withoutSnapshotHash),
  })
}
