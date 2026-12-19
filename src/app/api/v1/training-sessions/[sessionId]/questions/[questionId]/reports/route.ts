import { handleClientCorsPreflight } from '@/modules/client-api/identity-handlers'
import { getProductionClientQuestionReportRuntime } from '@/modules/client-api/production'
import { handleReportQuestionProblem } from '@/modules/client-api/question-report-handlers'
import { withClientApiLogging } from '@/modules/client-api/request-logging'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type RouteParameters = { params: Promise<{ sessionId: string; questionId: string }> }

export const POST = withClientApiLogging(async function POST(
  request: Request,
  context: RouteParameters,
) {
  return handleReportQuestionProblem(
    request,
    await context.params,
    getProductionClientQuestionReportRuntime(),
  )
})

export async function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientQuestionReportRuntime())
}
