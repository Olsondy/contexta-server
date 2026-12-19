import {
  questionReportBodySchema,
  questionReportPathSchema,
  questionReportResponseV1Schema,
} from '@/modules/client-api/contracts/learning'
import {
  bearerCredential,
  type ClientCorsConfiguration,
  clientApiErrorResponse,
  clientApiOk,
  idempotencyKey,
  jsonBody,
  withClientCors,
} from '@/modules/client-api/http'
import type { LearnerIdentityService } from '@/modules/learner-identity/contracts'
import type { QuestionReportService } from '@/modules/question-reports/service'

export type ClientQuestionReportRuntime = ClientCorsConfiguration & {
  learnerIdentity: Pick<LearnerIdentityService, 'authenticateAccessToken'>
  questionReports: Pick<QuestionReportService, 'submit'>
}

/** `POST /training-sessions/{sessionId}/questions/{questionId}/reports` (ADR 0094). */
export async function handleReportQuestionProblem(
  request: Request,
  path: unknown,
  runtime: ClientQuestionReportRuntime,
) {
  try {
    const { sessionId, questionId } = questionReportPathSchema.parse(path)
    const body = questionReportBodySchema.parse(await jsonBody(request))
    const { account } = await runtime.learnerIdentity.authenticateAccessToken(
      bearerCredential(request),
    )
    const result = await runtime.questionReports.submit({
      accountId: account.id,
      sessionId,
      questionId,
      category: body.category,
      note: body.note,
      idempotencyKey: idempotencyKey(request),
    })
    return withClientCors(
      request,
      clientApiOk(
        questionReportResponseV1Schema,
        {
          report: {
            reportId: result.reportId,
            category: result.category,
            createdAt: result.createdAt,
          },
        },
        { status: result.created ? 201 : 200, headers: { 'Cache-Control': 'private, no-store' } },
      ),
      runtime,
    )
  } catch (error) {
    return withClientCors(request, clientApiErrorResponse(error), runtime)
  }
}
