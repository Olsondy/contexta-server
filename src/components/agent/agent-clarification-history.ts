import {
  agentClarificationAnswerSetSchema,
  agentClarificationQuestionSetSchema,
} from '@/modules/content/generation/agent-contracts'
import {
  contentOperationsFactLabel,
  presentContentOperationsFact,
} from '@/modules/content/generation/operator-presentation'

type ClarificationMessage = {
  id: string
  role: 'user' | 'assistant' | 'tool'
  kind: 'text' | 'activity' | 'clarification' | 'proposal_reference'
  structuredContent: Record<string, unknown> | null
}

export type ClarificationAnswerEntry = { questionId: string; question: string; value: string }

/** Answered questions per user answer message, in the order the card asked them. */
export function clarificationAnswerRecords(messages: readonly ClarificationMessage[]) {
  const questions = new Map<string, Map<string, { question: string; factId: string }>>()
  for (const message of messages) {
    if (message.role !== 'assistant' || message.kind !== 'clarification') continue
    const parsed = agentClarificationQuestionSetSchema.safeParse(message.structuredContent)
    if (!parsed.success) continue
    questions.set(
      parsed.data.questionSetId,
      new Map(
        parsed.data.questions.map((question) => [
          question.id,
          {
            question: question.prompt,
            factId: 'factId' in question ? question.factId : question.id,
          },
        ]),
      ),
    )
  }

  const records = new Map<string, ClarificationAnswerEntry[]>()
  for (const message of messages) {
    if (message.role !== 'user' || message.kind !== 'clarification') continue
    const parsed = agentClarificationAnswerSetSchema.safeParse(message.structuredContent)
    if (!parsed.success) continue
    const labels = questions.get(parsed.data.questionSetId)
    // jsonb does not keep key order, so follow the question set when it is still available.
    const askedIds = [...(labels?.keys() ?? [])]
    const questionIds = [
      ...askedIds.filter((questionId) => questionId in parsed.data.answers),
      ...Object.keys(parsed.data.answers).filter((questionId) => !askedIds.includes(questionId)),
    ]
    const entries = questionIds.flatMap((questionId) => {
      const rawValue = parsed.data.answers[questionId] ?? ''
      const asked = labels?.get(questionId)
      const factId = asked?.factId ?? questionId
      const value = presentContentOperationsFact(factId, rawValue) ?? rawValue.trim()
      if (!value) return []
      const question = asked?.question ?? contentOperationsFactLabel(factId) ?? '澄清回答'
      return [{ questionId, question, value }]
    })
    if (entries.length) records.set(message.id, entries)
  }
  return records
}
