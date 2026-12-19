import { z } from 'zod'
import {
  schemeClarificationFieldIdSchema,
  schemeClarificationSuggestionSchema,
  schemeIntentFactsSchema,
} from './scheme-chat-contracts'

export const agentWorkModes = ['content_operations'] as const
export type AgentWorkMode = (typeof agentWorkModes)[number]

export const agentToolNames = [
  'get_content_standard',
  'list_content_capabilities',
  'get_scheme_context',
  'validate_scheme_draft',
  'create_scheme_proposal',
  'get_wordbook_summary',
  'get_content_statistics',
  'get_task_summary',
] as const
export type AgentToolName = (typeof agentToolNames)[number]

export const agentProposalKinds = ['scheme_draft', 'clarification'] as const
export type AgentProposalKind = (typeof agentProposalKinds)[number]

export const agentToolNamesByMode = {
  content_operations: [
    'get_content_standard',
    'list_content_capabilities',
    'get_scheme_context',
    'validate_scheme_draft',
    'create_scheme_proposal',
    'get_wordbook_summary',
    'get_content_statistics',
    'get_task_summary',
  ],
} as const satisfies Record<AgentWorkMode, readonly AgentToolName[]>

export const agentProposalKindsByMode = {
  content_operations: ['scheme_draft', 'clarification'],
} as const satisfies Record<AgentWorkMode, readonly AgentProposalKind[]>

const clarificationQuestionSchema = z.strictObject({
  id: z.string().trim().min(1).max(80),
  label: z.string().trim().min(1).max(120),
  prompt: z.string().trim().min(1).max(500),
  required: z.boolean(),
  input: z.enum(['text', 'number', 'choice']),
  defaultValue: z.string().max(2_000).optional(),
  options: z.array(z.string().trim().min(1).max(120)).max(12).optional(),
})

const clarificationQuestionV2Schema = clarificationQuestionSchema.extend({
  guidance: z.string().trim().min(1).max(1_000),
  suggestions: z.array(schemeClarificationSuggestionSchema).max(3).optional(),
})

export const clarificationAnswerOptionSchema = z.strictObject({
  id: z.string().trim().min(1).max(120),
  value: z.string().trim().min(1).max(2_000),
  explanation: z.string().trim().min(1).max(500),
  recommended: z.boolean().optional(),
  /** List answers keep their original entries, so confirming one never re-splits its text. */
  items: z.array(z.string().trim().min(1).max(200)).min(1).max(40).optional(),
})

const clarificationQuestionV3Schema = z.strictObject({
  id: schemeClarificationFieldIdSchema,
  label: z.string().trim().min(1).max(120),
  prompt: z.string().trim().min(1).max(500),
  guidance: z.string().trim().min(1).max(1_000),
  required: z.literal(true),
  answerOptions: z.array(clarificationAnswerOptionSchema).min(2).max(4),
  allowCustomAnswer: z.literal(true),
  customAnswerLabel: z.string().trim().min(1).max(80),
  customAnswerPlaceholder: z.string().trim().min(1).max(200).optional(),
})

/** One question of a question group; purpose-level questions name the purpose they belong to. */
const clarificationQuestionV5Schema = clarificationQuestionV3Schema.extend({
  id: z.string().trim().min(1).max(240),
  factId: z.string().trim().min(1).max(120),
  purpose: z.string().trim().min(1).max(80).optional(),
  answerOptions: z.array(clarificationAnswerOptionSchema).max(4),
  /** The answer is a list; a custom answer takes one entry per line. */
  listAnswer: z.literal(true).optional(),
})

const clarificationQuestionSetFields = {
  questionSetId: z.uuid(),
  knownFacts: schemeIntentFactsSchema.optional(),
  unsupportedRequests: z.array(z.string().trim().min(1).max(500)).max(10).optional(),
} as const

export const agentClarificationQuestionSetSchema = z
  .discriminatedUnion('schemaVersion', [
    z.strictObject({
      schemaVersion: z.literal('scheme-clarification.v1'),
      ...clarificationQuestionSetFields,
      questions: z.array(clarificationQuestionSchema).min(1).max(20),
    }),
    z.strictObject({
      schemaVersion: z.literal('scheme-clarification.v2'),
      ...clarificationQuestionSetFields,
      questions: z.array(clarificationQuestionV2Schema).min(1).max(20),
    }),
    z.strictObject({
      schemaVersion: z.literal('scheme-clarification.v3'),
      ...clarificationQuestionSetFields,
      questions: z.array(clarificationQuestionV3Schema).min(1).max(20),
    }),
    z.strictObject({
      schemaVersion: z.literal('scheme-clarification.v5'),
      questionSetId: z.uuid(),
      knownFacts: z.record(z.string(), z.unknown()).optional(),
      unsupportedRequests: z.array(z.string().trim().min(1).max(500)).max(10).optional(),
      questions: z.array(clarificationQuestionV5Schema).min(1).max(10),
    }),
  ])
  .superRefine((questionSet, context) => {
    if (
      questionSet.schemaVersion !== 'scheme-clarification.v3' &&
      questionSet.schemaVersion !== 'scheme-clarification.v5'
    )
      return
    const questionIds = new Set<string>()
    for (const [questionIndex, question] of questionSet.questions.entries()) {
      if (questionIds.has(question.id)) {
        context.addIssue({
          code: 'custom',
          message: '澄清问题不能重复',
          path: ['questions', questionIndex, 'id'],
        })
      }
      questionIds.add(question.id)

      const optionIds = new Set<string>()
      const optionValues = new Set<string>()
      let recommendedCount = 0
      for (const [optionIndex, option] of question.answerOptions.entries()) {
        const normalizedValue = option.value.normalize('NFKC').trim().toLocaleLowerCase('zh-CN')
        if (optionIds.has(option.id)) {
          context.addIssue({
            code: 'custom',
            message: '候选答案标识不能重复',
            path: ['questions', questionIndex, 'answerOptions', optionIndex, 'id'],
          })
        }
        if (optionValues.has(normalizedValue)) {
          context.addIssue({
            code: 'custom',
            message: '候选答案内容不能重复',
            path: ['questions', questionIndex, 'answerOptions', optionIndex, 'value'],
          })
        }
        optionIds.add(option.id)
        optionValues.add(normalizedValue)
        if (option.recommended) recommendedCount += 1
      }
      if (recommendedCount > 1) {
        context.addIssue({
          code: 'custom',
          message: '每个问题最多只能有一个推荐答案',
          path: ['questions', questionIndex, 'answerOptions'],
        })
      }
    }
  })

export const agentClarificationAnswerSetSchema = z.strictObject({
  schemaVersion: z.literal('scheme-clarification-answer.v1'),
  questionSetId: z.uuid(),
  /** Keyed by question id: a Fact id, or `factId@purposeScopeKey` for purpose-level questions. */
  answers: z.record(z.string().trim().min(1).max(240), z.string().trim().max(2_000)),
})
