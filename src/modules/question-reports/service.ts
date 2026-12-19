import { createHash } from 'node:crypto'
import { z } from 'zod'
import { businessDate } from '@/lib/business-calendar'
import type { LearnerIdentityService } from '@/modules/learner-identity'
import {
  normalizeReportNote,
  QuestionReportError,
  questionReportCategories,
  questionReportNoteMaxLength,
} from '@/modules/question-reports/domain'
import type {
  QuestionReportRepository,
  SubmittedQuestionReport,
} from '@/modules/question-reports/repository'

const submitSchema = z.strictObject({
  accountId: z.uuid(),
  sessionId: z.uuid(),
  questionId: z.uuid(),
  category: z.enum(questionReportCategories),
  note: z
    .string()
    .nullish()
    .transform(normalizeReportNote)
    .refine((note) => note === null || [...note].length <= questionReportNoteMaxLength),
  idempotencyKey: z.string().trim().min(8).max(160),
})

export type SubmitQuestionReportInput = z.input<typeof submitSchema>

export type QuestionReportServiceDependencies = {
  repository: QuestionReportRepository
  learnerIdentity: Pick<LearnerIdentityService, 'requireCapability'>
  now?: () => Date
}

export type QuestionReportService = {
  /** Reports one question of the learner's own Training Session (ADR 0094). */
  submit(input: SubmitQuestionReportInput): Promise<SubmittedQuestionReport>
}

function requestHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function createQuestionReportService(
  dependencies: QuestionReportServiceDependencies,
): QuestionReportService {
  const now = dependencies.now ?? (() => new Date())
  return {
    async submit(rawInput) {
      const parsed = submitSchema.safeParse(rawInput)
      if (!parsed.success) {
        throw new QuestionReportError('请检查反馈内容', 'INVALID_INPUT', {
          fields: parsed.error.issues.map((issue) => issue.path.join('.')),
        })
      }
      const input = parsed.data
      await dependencies.learnerIdentity.requireCapability(input.accountId, 'ordinaryAccess')
      const at = now()
      return dependencies.repository.submit({
        ...input,
        requestHash: requestHash(input),
        businessDate: businessDate(at),
        at,
      })
    },
  }
}
