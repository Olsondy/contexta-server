import { assembleReleaseWordSummary } from '@/modules/client-api/content-assembler'
import {
  activeWordbookResponseV1Schema,
  bookmarkPathSchema,
  bookmarkResponseV1Schema,
  bookmarksResponseV1Schema,
  createTrainingSessionBodySchema,
  createTrainingSessionResponseV1Schema,
  learningStateResponseV1Schema,
  removeBookmarkResponseV1Schema,
  setActiveWordbookBodySchema,
  setBookmarkBodySchema,
  statisticsQuerySchema,
  statisticsResponseV1Schema,
  trainingEventBodySchema,
  trainingEventResponseV1Schema,
  trainingSessionPathSchema,
  trainingSessionResponseV1Schema,
  wordLearningStatePathSchema,
  wordLearningStateResponseV1Schema,
} from '@/modules/client-api/contracts/learning'
import { clientApiErrors } from '@/modules/client-api/error-catalog'
import {
  bearerCredential,
  ClientApiTransportError,
  type ClientCorsConfiguration,
  clientApiErrorResponse,
  clientApiOk,
  idempotencyKey,
  jsonBody,
  withClientCors,
} from '@/modules/client-api/http'
import {
  assembleLearningState,
  assembleTrainingSession,
  assembleTrainingSessionSummary,
} from '@/modules/client-api/learning-assembler'
import type { ClientReleaseReader } from '@/modules/content/release/client-reader'
import type { LearnerIdentityService } from '@/modules/learner-identity/contracts'
import type { Bookmark, LearningFactsService } from '@/modules/learning-facts/contracts'
import type { readSessionXpPreviews } from '@/modules/learning-rewards/xp-preview'

export type ClientLearningRuntime = ClientCorsConfiguration & {
  questionXpPreviews: typeof readSessionXpPreviews
  learningFacts: LearningFactsService
  learnerIdentity: Pick<LearnerIdentityService, 'authenticateAccessToken'>
  releaseReader: ClientReleaseReader
}

async function accountId(request: Request, runtime: ClientLearningRuntime) {
  return (await runtime.learnerIdentity.authenticateAccessToken(bearerCredential(request))).account
    .id
}

async function learningResponse(
  request: Request,
  runtime: ClientLearningRuntime,
  work: () => Promise<Response>,
) {
  try {
    return withClientCors(request, await work(), runtime)
  } catch (error) {
    return withClientCors(request, clientApiErrorResponse(error), runtime)
  }
}

export async function handleGetLearningState(request: Request, runtime: ClientLearningRuntime) {
  return learningResponse(request, runtime, async () => {
    const state = await runtime.learningFacts.getLearningState({
      accountId: await accountId(request, runtime),
    })
    return clientApiOk(learningStateResponseV1Schema, assembleLearningState(state), {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  })
}

export async function handleGetWordLearningState(
  request: Request,
  path: unknown,
  runtime: ClientLearningRuntime,
) {
  return learningResponse(request, runtime, async () => {
    const parameters = wordLearningStatePathSchema.parse(path)
    const state = await runtime.learningFacts.getWordLearningState({
      accountId: await accountId(request, runtime),
      ...parameters,
    })
    return clientApiOk(
      wordLearningStateResponseV1Schema,
      {
        ...parameters,
        wordId: state.wordId,
        inProgressSession: state.inProgressSession
          ? assembleTrainingSessionSummary(state.inProgressSession)
          : null,
        completed: state.completed,
        needsReviewCount: state.needsReviewCount,
        nextPurpose: state.nextPurpose,
        contentUpdated: state.contentUpdated,
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  })
}

export async function handleCreateTrainingSession(
  request: Request,
  runtime: ClientLearningRuntime,
) {
  return learningResponse(request, runtime, async () => {
    const learnerAccountId = await accountId(request, runtime)
    const body = createTrainingSessionBodySchema.parse(await jsonBody(request))
    const result = await runtime.learningFacts.createOrResumeTrainingSession({
      accountId: learnerAccountId,
      ...body,
      idempotencyKey: idempotencyKey(request),
    })
    return clientApiOk(
      createTrainingSessionResponseV1Schema,
      {
        created: result.created,
        session: assembleTrainingSession(
          result.frozenSession,
          await runtime.questionXpPreviews(result.frozenSession),
        ),
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  })
}

export async function handleGetTrainingSession(
  request: Request,
  path: unknown,
  runtime: ClientLearningRuntime,
) {
  return learningResponse(request, runtime, async () => {
    const { sessionId } = trainingSessionPathSchema.parse(path)
    const session = await runtime.learningFacts.getTrainingSession({
      accountId: await accountId(request, runtime),
      sessionId,
    })
    return clientApiOk(
      trainingSessionResponseV1Schema,
      { session: assembleTrainingSession(session, await runtime.questionXpPreviews(session)) },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  })
}

export async function handleAppendTrainingEvent(
  request: Request,
  path: unknown,
  runtime: ClientLearningRuntime,
) {
  return learningResponse(request, runtime, async () => {
    const { sessionId } = trainingSessionPathSchema.parse(path)
    const body = trainingEventBodySchema.parse(await jsonBody(request))
    const result = await runtime.learningFacts.appendTrainingEvent({
      accountId: await accountId(request, runtime),
      sessionId,
      ...body,
      idempotencyKey: idempotencyKey(request),
    })
    return clientApiOk(
      trainingEventResponseV1Schema,
      {
        acceptedEvent: result.acceptedEvent,
        completed: result.completed,
        idempotent: result.idempotent,
        session: assembleTrainingSession(
          result.frozenSession,
          await runtime.questionXpPreviews(result.frozenSession),
        ),
        reward: result.reward,
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  })
}

async function assembleBookmark(bookmark: Bookmark, releaseReader: ClientReleaseReader) {
  const selectedContext =
    bookmark.availableContexts.find(
      (context) => context.wordbookId === bookmark.contextWordbookId,
    ) ?? bookmark.availableContexts[0]
  const releaseItem = selectedContext
    ? await releaseReader.getReleaseItem(selectedContext.releaseItemId)
    : null
  const content =
    // A bookmark only shows the word itself, so the trial range does not matter here.
    releaseItem?.status === 'available' ? assembleReleaseWordSummary(releaseItem.item, 0) : null
  if (content && content.wordId !== bookmark.wordId) {
    throw new TypeError('Bookmark context resolved a different Word')
  }
  return {
    wordId: bookmark.wordId,
    word: content?.word ?? bookmark.lemma,
    pronunciation: content?.pronunciation ?? null,
    senses: content?.senses ?? [],
    contextWordbookId: bookmark.contextWordbookId,
    contextAvailable: bookmark.contextAvailable,
    availableContexts: bookmark.availableContexts,
    createdAt: bookmark.createdAt,
    updatedAt: bookmark.updatedAt,
  }
}

export async function handleListBookmarks(request: Request, runtime: ClientLearningRuntime) {
  return learningResponse(request, runtime, async () => {
    const bookmarks = await runtime.learningFacts.listBookmarks({
      accountId: await accountId(request, runtime),
    })
    return clientApiOk(
      bookmarksResponseV1Schema,
      {
        items: await Promise.all(
          bookmarks.map((item) => assembleBookmark(item, runtime.releaseReader)),
        ),
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  })
}

export async function handleSetBookmark(
  request: Request,
  path: unknown,
  runtime: ClientLearningRuntime,
) {
  return learningResponse(request, runtime, async () => {
    const { wordId } = bookmarkPathSchema.parse(path)
    const body = setBookmarkBodySchema.parse(await jsonBody(request))
    const bookmark = await runtime.learningFacts.setBookmark({
      accountId: await accountId(request, runtime),
      wordId,
      contextWordbookId: body.contextWordbookId,
      idempotencyKey: idempotencyKey(request),
    })
    return clientApiOk(
      bookmarkResponseV1Schema,
      { bookmark: await assembleBookmark(bookmark, runtime.releaseReader) },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  })
}

export async function handleRemoveBookmark(
  request: Request,
  path: unknown,
  runtime: ClientLearningRuntime,
) {
  return learningResponse(request, runtime, async () => {
    const { wordId } = bookmarkPathSchema.parse(path)
    const result = await runtime.learningFacts.removeBookmark({
      accountId: await accountId(request, runtime),
      wordId,
      idempotencyKey: idempotencyKey(request),
    })
    return clientApiOk(removeBookmarkResponseV1Schema, result, {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  })
}

export async function handleSetActiveWordbook(request: Request, runtime: ClientLearningRuntime) {
  return learningResponse(request, runtime, async () => {
    const body = setActiveWordbookBodySchema.parse(await jsonBody(request))
    const result = await runtime.learningFacts.setCurrentWordbook({
      accountId: await accountId(request, runtime),
      wordbookId: body.wordbookId,
      idempotencyKey: idempotencyKey(request),
    })
    return clientApiOk(
      activeWordbookResponseV1Schema,
      {
        activeWordbookId: result.wordbookId,
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  })
}

export async function handleGetStatistics(request: Request, runtime: ClientLearningRuntime) {
  return learningResponse(request, runtime, async () => {
    const url = new URL(request.url)
    statisticsQuerySchema.parse(Object.fromEntries(url.searchParams))
    const result = await runtime.learningFacts.getSevenDayNewWordStatistics({
      accountId: await accountId(request, runtime),
    })
    if (
      result.days.reduce((total, day) => total + day.newWordCount, 0) !==
        result.totalNewWordCount ||
      result.days.reduce((total, day) => total + day.handledQuestionCount, 0) !==
        result.totalHandledQuestionCount ||
      result.days.filter((day) => day.goalReached === true).length !== result.goalReachedDayCount
    ) {
      throw new ClientApiTransportError(clientApiErrors.internalError)
    }
    return clientApiOk(
      statisticsResponseV1Schema,
      { window: '7d', ...result },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  })
}
