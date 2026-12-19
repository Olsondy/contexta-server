import {
  assemblePronunciation,
  assembleQuestionContent,
} from '@/modules/client-api/content-assembler'
import type { QuestionContentV1 } from '@/modules/client-api/contracts/content'
import {
  issueShareChallengePathSchema,
  issueShareChallengeResponseV1Schema,
  shareChallengeAnswerBodySchema,
  shareChallengeAnswerResponseV1Schema,
  shareChallengePathSchema,
  shareChallengeResponseV1Schema,
} from '@/modules/client-api/contracts/share-challenges'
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
import type { ShareChallengeService } from '@/modules/share-challenges/service'

export type ClientShareChallengeRuntime = ClientCorsConfiguration & {
  learnerIdentity: Pick<LearnerIdentityService, 'authenticateAccessToken'>
  shareChallenges: ShareChallengeService
}

const noStore = { 'Cache-Control': 'private, no-store' }

function withoutSolution(content: QuestionContentV1) {
  const { solution: _solution, ...question } = content
  return question
}

async function accountId(request: Request, runtime: ClientShareChallengeRuntime) {
  const { account } = await runtime.learnerIdentity.authenticateAccessToken(
    bearerCredential(request),
  )
  return account.id
}

/** `POST /training-sessions/{sessionId}/questions/{questionId}/share-challenge` (ADR 0103). */
export async function handleIssueShareChallenge(
  request: Request,
  path: unknown,
  runtime: ClientShareChallengeRuntime,
) {
  try {
    const { sessionId, questionId } = issueShareChallengePathSchema.parse(path)
    const issued = await runtime.shareChallenges.issue({
      accountId: await accountId(request, runtime),
      sessionId,
      questionId,
      idempotencyKey: idempotencyKey(request),
    })
    return withClientCors(
      request,
      clientApiOk(
        issueShareChallengeResponseV1Schema,
        {
          challenge: {
            token: issued.token,
            createdAt: issued.createdAt,
            shareImageUrl: issued.shareImageUrl,
          },
        },
        { status: issued.created ? 201 : 200, headers: noStore },
      ),
      runtime,
    )
  } catch (error) {
    return withClientCors(request, clientApiErrorResponse(error), runtime)
  }
}

/** `GET /share-challenges/{token}`: the question without its solution, or only the Wordbook. */
export async function handleGetShareChallenge(
  request: Request,
  path: unknown,
  runtime: ClientShareChallengeRuntime,
) {
  try {
    const { token } = shareChallengePathSchema.parse(path)
    const view = await runtime.shareChallenges.read({
      accountId: await accountId(request, runtime),
      token,
    })
    const challenge =
      view.status === 'available'
        ? {
            status: view.status,
            wordbookId: view.wordbookId,
            releaseId: view.releaseId,
            releaseItemId: view.releaseItemId,
            wordId: view.wordId,
            word: view.snapshot.word.lemma,
            pronunciation: assemblePronunciation(view.snapshot),
            sharedByMe: view.sharedByMe,
            question: withoutSolution(assembleQuestionContent(view.question)),
          }
        : { status: view.status, wordbookId: view.wordbookId }
    return withClientCors(
      request,
      clientApiOk(shareChallengeResponseV1Schema, { challenge }, { headers: noStore }),
      runtime,
    )
  } catch (error) {
    return withClientCors(request, clientApiErrorResponse(error), runtime)
  }
}

/** `POST /share-challenges/{token}/answers`: correctness plus the full frozen solution. */
export async function handleAnswerShareChallenge(
  request: Request,
  path: unknown,
  runtime: ClientShareChallengeRuntime,
) {
  try {
    const { token } = shareChallengePathSchema.parse(path)
    const body = shareChallengeAnswerBodySchema.parse(await jsonBody(request))
    const result = await runtime.shareChallenges.answer({
      accountId: await accountId(request, runtime),
      token,
      answer:
        body.answer.kind === 'singleChoice'
          ? { selectedOptionId: body.answer.selectedOptionId }
          : { value: body.answer.value },
      idempotencyKey: idempotencyKey(request),
    })
    return withClientCors(
      request,
      clientApiOk(
        shareChallengeAnswerResponseV1Schema,
        {
          result: {
            correct: result.correct,
            questionAccuracy: result.questionAccuracy,
            wordbookId: result.wordbookId,
            question: assembleQuestionContent(result.question),
          },
        },
        { headers: noStore },
      ),
      runtime,
    )
  } catch (error) {
    return withClientCors(request, clientApiErrorResponse(error), runtime)
  }
}
