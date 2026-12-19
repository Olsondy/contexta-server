import { createHash } from 'node:crypto'
import { z } from 'zod'
import { createRequestId } from '@/lib/request-id'
import {
  assembleReleaseItemContent,
  assembleReleaseWordSummary,
  assembleWordbook,
} from '@/modules/client-api/content-assembler'
import { clientContentSchemaVersion } from '@/modules/client-api/contracts/common'
import {
  activeReleaseItemsResponseV1Schema,
  publicWordbookCatalogResponseV1Schema,
  releaseItemContentResponseV1Schema,
  wordbookMetadataResponseV1Schema,
} from '@/modules/client-api/contracts/content'
import { learnerWordbookCatalogResponseV1Schema } from '@/modules/client-api/contracts/learning'
import { clientApiErrors } from '@/modules/client-api/error-catalog'
import {
  bearerCredential,
  ClientApiTransportError,
  type ClientCorsConfiguration,
  clientApiErrorResponse,
  clientApiOk,
  withClientCors,
} from '@/modules/client-api/http'
import type { ClientReleaseReader } from '@/modules/content/release/client-reader'
import type { LearnerIdentityService } from '@/modules/learner-identity/contracts'
import type { LearningFactsService, WordbookProgress } from '@/modules/learning-facts/contracts'
import type { WordbookEntitlementService } from '@/modules/wordbook-entitlements/service'

export type ClientContentRuntime = ClientCorsConfiguration & {
  releaseReader: ClientReleaseReader
  learnerIdentity: Pick<LearnerIdentityService, 'authenticateAccessToken'>
  learningFacts: LearningFactsService
  wordbookAccess: Pick<
    WordbookEntitlementService,
    'trialWordCount' | 'getWordbookAccess' | 'assertWordLearnable'
  >
  publicAssetOrigin: string
}

const wordbookPathSchema = z.strictObject({ wordbookId: z.string().trim().min(1).max(200) })
const releaseItemPathSchema = z.strictObject({ releaseItemId: z.string().trim().min(1).max(200) })
const releaseItemsQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).max(1_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
})
const cursorSchema = z.tuple([
  z.literal('v1'),
  z.string().trim().min(1).max(200),
  z.number().int().positive(),
])

function encodeCursor(cursor: { releaseId: string; position: number } | null) {
  return cursor
    ? Buffer.from(JSON.stringify(['v1', cursor.releaseId, cursor.position])).toString('base64url')
    : null
}

function decodeCursor(cursor: string | undefined) {
  if (!cursor) return undefined
  try {
    const [, releaseId, position] = cursorSchema.parse(
      JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')),
    )
    return { releaseId, position }
  } catch {
    throw new ClientApiTransportError(clientApiErrors.invalidRequest)
  }
}

function cacheTag(data: Record<string, unknown>) {
  return `"${createHash('sha256').update(JSON.stringify(data)).digest('base64url')}"`
}

/** A public JSON response revalidated by ETag; a matching `If-None-Match` returns 304. */
export function cacheableResponse(
  request: Request,
  schema: { parse(value: unknown): unknown },
  data: Record<string, unknown>,
) {
  const etag = cacheTag(data)
  if (
    request.headers
      .get('if-none-match')
      ?.split(',')
      .some((value) => value.trim() === etag)
  ) {
    const requestId = createRequestId()
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        'Cache-Control': 'public, max-age=0, must-revalidate',
        'x-request-id': requestId,
      },
    })
  }
  return clientApiOk(schema, data, {
    headers: { ETag: etag, 'Cache-Control': 'public, max-age=0, must-revalidate' },
  })
}

/** Full content of a paid word needs the requester's entitlement; anonymous reads get only trial words. */
async function optionalAccountId(request: Request, runtime: ClientContentRuntime) {
  if (!request.headers.get('authorization')) return null
  return (await runtime.learnerIdentity.authenticateAccessToken(bearerCredential(request))).account
    .id
}

async function contentResponse(
  request: Request,
  runtime: ClientContentRuntime,
  work: () => Promise<Response>,
) {
  try {
    return withClientCors(request, await work(), runtime)
  } catch (error) {
    return withClientCors(request, clientApiErrorResponse(error), runtime)
  }
}

export async function handleListPublicWordbooks(request: Request, runtime: ClientContentRuntime) {
  return contentResponse(request, runtime, async () => {
    const [wordbooks, trialWordCount] = await Promise.all([
      runtime.releaseReader.listAvailableWordbooks(),
      runtime.wordbookAccess.trialWordCount(),
    ])
    const data = {
      items: wordbooks.map((wordbook) =>
        assembleWordbook(wordbook, runtime.publicAssetOrigin, trialWordCount),
      ),
    }
    return cacheableResponse(request, publicWordbookCatalogResponseV1Schema, data)
  })
}

export async function handleGetWordbook(
  request: Request,
  path: unknown,
  runtime: ClientContentRuntime,
) {
  return contentResponse(request, runtime, async () => {
    const { wordbookId } = wordbookPathSchema.parse(path)
    const [wordbook, trialWordCount] = await Promise.all([
      runtime.releaseReader.getWordbook(wordbookId),
      runtime.wordbookAccess.trialWordCount(),
    ])
    if (!wordbook) throw new ClientApiTransportError(clientApiErrors.wordbookNotFound)
    return cacheableResponse(request, wordbookMetadataResponseV1Schema, {
      wordbook: assembleWordbook(wordbook, runtime.publicAssetOrigin, trialWordCount),
    })
  })
}

export async function handleListActiveReleaseItems(
  request: Request,
  path: unknown,
  runtime: ClientContentRuntime,
) {
  return contentResponse(request, runtime, async () => {
    const { wordbookId } = wordbookPathSchema.parse(path)
    const url = new URL(request.url)
    const query = releaseItemsQuerySchema.parse(Object.fromEntries(url.searchParams))
    const result = await runtime.releaseReader.listActiveReleaseItems({
      wordbookId,
      cursor: decodeCursor(query.cursor),
      limit: query.limit,
    })
    if (result.status === 'revoked') {
      throw new ClientApiTransportError(clientApiErrors.releaseRevoked)
    }
    if (result.status === 'unavailable') {
      throw new ClientApiTransportError(clientApiErrors.wordbookNotFound)
    }
    if (result.status === 'releaseChanged') {
      throw new ClientApiTransportError(clientApiErrors.releaseChanged, {
        currentReleaseId: result.currentReleaseId,
      })
    }
    const trialWordCount = await runtime.wordbookAccess.trialWordCount()
    return cacheableResponse(request, activeReleaseItemsResponseV1Schema, {
      clientSchemaVersion: clientContentSchemaVersion,
      wordbookId: result.wordbookId,
      releaseId: result.releaseId,
      totalWordCount: result.totalWordCount,
      items: result.items.map((item) => assembleReleaseWordSummary(item, trialWordCount)),
      nextCursor: encodeCursor(result.nextCursor),
    })
  })
}

export async function handleGetReleaseItem(
  request: Request,
  path: unknown,
  runtime: ClientContentRuntime,
) {
  return contentResponse(request, runtime, async () => {
    const { releaseItemId } = releaseItemPathSchema.parse(path)
    const result = await runtime.releaseReader.getReleaseItem(releaseItemId)
    if (result.status === 'revoked') {
      throw new ClientApiTransportError(clientApiErrors.releaseRevoked)
    }
    if (result.status === 'unavailable') {
      throw new ClientApiTransportError(clientApiErrors.releaseItemNotFound)
    }
    if (result.status === 'releaseChanged') {
      throw new ClientApiTransportError(clientApiErrors.releaseChanged, {
        currentReleaseId: result.currentReleaseId,
      })
    }
    await runtime.wordbookAccess.assertWordLearnable({
      accountId: await optionalAccountId(request, runtime),
      wordbookId: result.item.wordbookId,
      releaseItemId: result.item.releaseItemId,
    })
    return clientApiOk(
      releaseItemContentResponseV1Schema,
      assembleReleaseItemContent(result.item),
      {
        headers: { 'Cache-Control': 'no-store' },
      },
    )
  })
}

function hasLearningHistory(
  wordbookId: string,
  progress: Omit<WordbookProgress, 'wordbookId' | 'availability'>,
  currentWordbook: Awaited<ReturnType<LearningFactsService['getLearningState']>>['currentWordbook'],
) {
  if (currentWordbook?.wordbookId === wordbookId) return currentWordbook.hasLearningHistory
  return (
    progress.completedWordCount > 0 ||
    progress.inProgressWordCount > 0 ||
    progress.needsReviewCount > 0 ||
    progress.lastLearnedAt !== null
  )
}

export async function handleListMyWordbooks(request: Request, runtime: ClientContentRuntime) {
  return contentResponse(request, runtime, async () => {
    const principal = await runtime.learnerIdentity.authenticateAccessToken(
      bearerCredential(request),
    )
    const [availableWordbooks, state, learningTotals, trialWordCount] = await Promise.all([
      runtime.releaseReader.listAvailableWordbooks(),
      runtime.learningFacts.getLearningState({ accountId: principal.account.id }),
      runtime.learningFacts.getWordbookLearningTotals({ accountId: principal.account.id }),
      runtime.wordbookAccess.trialWordCount(),
    ])
    const accessByWordbook = await runtime.wordbookAccess.getWordbookAccess(principal.account.id, [
      ...availableWordbooks.map((wordbook) => wordbook.wordbookId),
      ...state.wordbooks
        .filter((item) => item.availability === 'revoked')
        .map((item) => item.wordbookId),
    ])
    const accessFor = (wordbookId: string) => {
      const access = accessByWordbook.get(wordbookId)
      return {
        learnable: access?.learnable ?? 'all',
        expiresAt: access?.expiresAt?.toISOString() ?? null,
      }
    }
    const totalsFor = (wordbookId: string) =>
      learningTotals.get(wordbookId) ?? { firstLearnedAt: null, totalHandledQuestionCount: 0 }
    const progressByWordbook = new Map(
      state.wordbooks.map((item) => [item.wordbookId, item.progress]),
    )
    const availableItems = await Promise.all(
      availableWordbooks.map(async (wordbook) => {
        const progress =
          progressByWordbook.get(wordbook.wordbookId) ??
          (await runtime.learningFacts.getWordbookProgress({
            accountId: principal.account.id,
            wordbookId: wordbook.wordbookId,
          }))
        return {
          ...assembleWordbook(wordbook, runtime.publicAssetOrigin, trialWordCount),
          access: accessFor(wordbook.wordbookId),
          learning: {
            hasLearningHistory: hasLearningHistory(
              wordbook.wordbookId,
              progress,
              state.currentWordbook,
            ),
            completedWordCount: progress.completedWordCount,
            lastLearnedAt: progress.lastLearnedAt,
            ...totalsFor(wordbook.wordbookId),
          },
        }
      }),
    )
    const revokedItems = await Promise.all(
      state.wordbooks
        .filter((item) => item.availability === 'revoked')
        .map(async (item) => {
          const wordbook = await runtime.releaseReader.getWordbook(item.wordbookId)
          if (wordbook?.availability !== 'revoked') {
            throw new TypeError('Revoked learning history has no matching Wordbook metadata')
          }
          return {
            ...assembleWordbook(wordbook, runtime.publicAssetOrigin, trialWordCount),
            access: accessFor(item.wordbookId),
            learning: {
              hasLearningHistory: true,
              completedWordCount: item.progress.completedWordCount,
              lastLearnedAt: item.progress.lastLearnedAt,
              ...totalsFor(item.wordbookId),
            },
          }
        }),
    )
    return clientApiOk(
      learnerWordbookCatalogResponseV1Schema,
      {
        activeWordbookId: state.currentWordbook?.wordbookId ?? null,
        // Counted from the same per-Wordbook progress returned below, so the two cannot disagree.
        completedWordbookCount: availableItems.filter(
          (item) =>
            item.totalWordCount > 0 && item.learning.completedWordCount >= item.totalWordCount,
        ).length,
        items: [...availableItems, ...revokedItems],
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  })
}
