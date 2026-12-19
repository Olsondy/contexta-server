import { resolveBadgeAssets } from '@/modules/badge-assets/registry'
import {
  buddyCatalogResponseV1Schema,
  buddyFormsPathSchema,
  buddyFormsResponseV1Schema,
  buddyRedemptionResponseV1Schema,
  buddyStateResponseV1Schema,
  claimFreeBuddyBodySchema,
  redeemBuddyBodySchema,
  selectBuddyBodySchema,
  selectBuddyFormBodySchema,
} from '@/modules/client-api/contracts/buddies'
import {
  dailyGoalResponseV1Schema,
  rewardsResponseV1Schema,
  rewardTransactionsQuerySchema,
  rewardTransactionsResponseV1Schema,
  setDailyGoalBodySchema,
  todayResponseV1Schema,
} from '@/modules/client-api/contracts/rewards'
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
import type { LearnerIdentityService } from '@/modules/learner-identity/contracts'
import {
  submitGoalAnswersSchema,
  updateGoalPlanSchema,
} from '@/modules/learning-rewards/goal-plan-definition'
import { practiceHeartbeatSchema } from '@/modules/learning-rewards/practice-clock-definition'
import type { createLearningRewardsService } from '@/modules/learning-rewards/service'
import {
  goalPlanMutationResponseSchema,
  goalPlanReadResponseSchema,
  practiceHeartbeatResponseSchema,
} from './contracts/goal-plans'

export type ClientRewardsRuntime = ClientCorsConfiguration & {
  publicAssetOrigin: string
  learnerIdentity: Pick<LearnerIdentityService, 'authenticateAccessToken'>
  rewards: ReturnType<typeof createLearningRewardsService>
}

async function respond(
  request: Request,
  runtime: ClientRewardsRuntime,
  action: (accountId: string) => Promise<Response>,
) {
  try {
    const principal = await runtime.learnerIdentity.authenticateAccessToken(
      bearerCredential(request),
    )
    return withClientCors(request, await action(principal.account.id), runtime)
  } catch (error) {
    return withClientCors(request, clientApiErrorResponse(error), runtime)
  }
}
const privateHeaders = { 'Cache-Control': 'private, no-store' }

export function handleGetRewards(request: Request, runtime: ClientRewardsRuntime) {
  return respond(request, runtime, async (id) => {
    const { badgeDefinitions, ...rewards } = await runtime.rewards.getRewards(id)
    return clientApiOk(
      rewardsResponseV1Schema,
      {
        ...rewards,
        badgeAssets: resolveBadgeAssets(runtime.publicAssetOrigin, badgeDefinitions),
      },
      { headers: privateHeaders },
    )
  })
}
export function handleGetToday(request: Request, runtime: ClientRewardsRuntime) {
  return respond(request, runtime, async (id) =>
    clientApiOk(todayResponseV1Schema, await runtime.rewards.getToday(id), {
      headers: privateHeaders,
    }),
  )
}
export function handleSetDailyGoal(request: Request, runtime: ClientRewardsRuntime) {
  return respond(request, runtime, async (id) => {
    const body = setDailyGoalBodySchema.parse(await jsonBody(request))
    return clientApiOk(
      dailyGoalResponseV1Schema,
      await runtime.rewards.setDailyGoal(id, body.goalQuestionCount, idempotencyKey(request)),
      { headers: privateHeaders },
    )
  })
}
export function handleListRewardTransactions(request: Request, runtime: ClientRewardsRuntime) {
  return respond(request, runtime, async (id) => {
    const url = new URL(request.url)
    const query = rewardTransactionsQuerySchema.parse(Object.fromEntries(url.searchParams))
    return clientApiOk(
      rewardTransactionsResponseV1Schema,
      await runtime.rewards.listTransactions(id, query.limit, query.cursor),
      { headers: privateHeaders },
    )
  })
}
export function handleListBuddies(request: Request, runtime: ClientRewardsRuntime) {
  return respond(request, runtime, async (id) => {
    const buddies = await runtime.rewards.listBuddies(id)
    const items = buddies.flatMap((buddy) => {
      const forms = buddy.forms.flatMap((form) => {
        const reference = resolveBuddyAssetReference(
          buddy.id,
          form.formId,
          runtime.publicAssetOrigin,
        )
        return reference
          ? [{ ...reference, name: form.name, requiredLevel: form.requiredLevel }]
          : []
      })
      return forms.some((form) => form.formId === 'base') ? [{ ...buddy, forms }] : []
    })
    return clientApiOk(buddyCatalogResponseV1Schema, { items }, { headers: privateHeaders })
  })
}
export function handleGetBuddies(request: Request, runtime: ClientRewardsRuntime) {
  return respond(request, runtime, async (id) =>
    clientApiOk(
      buddyStateResponseV1Schema,
      { buddies: await runtime.rewards.getBuddies(id) },
      { headers: privateHeaders },
    ),
  )
}
export function handleClaimFreeBuddy(request: Request, runtime: ClientRewardsRuntime) {
  return respond(request, runtime, async (id) => {
    const body = claimFreeBuddyBodySchema.parse(await jsonBody(request))
    return clientApiOk(
      buddyStateResponseV1Schema,
      await runtime.rewards.claimFreeBuddy(id, body.buddyId, idempotencyKey(request)),
      { headers: privateHeaders },
    )
  })
}
export function handleSelectBuddy(request: Request, runtime: ClientRewardsRuntime) {
  return respond(request, runtime, async (id) => {
    const body = selectBuddyBodySchema.parse(await jsonBody(request))
    return clientApiOk(
      buddyStateResponseV1Schema,
      await runtime.rewards.selectBuddy(id, body.buddyId, idempotencyKey(request)),
      { headers: privateHeaders },
    )
  })
}
export function handleRedeemBuddy(request: Request, runtime: ClientRewardsRuntime) {
  return respond(request, runtime, async (id) => {
    const body = redeemBuddyBodySchema.parse(await jsonBody(request))
    return clientApiOk(
      buddyRedemptionResponseV1Schema,
      await runtime.rewards.redeemBuddy(id, body.buddyId, idempotencyKey(request)),
      { headers: privateHeaders },
    )
  })
}

import { resolveBuddyAssetReference } from '@/modules/buddy-assets/registry'

function formsResponse(
  state: Awaited<ReturnType<ClientRewardsRuntime['rewards']['getBuddyForms']>>,
  runtime: ClientRewardsRuntime,
) {
  return clientApiOk(
    buddyFormsResponseV1Schema,
    {
      ...state,
      forms: state.forms.map((form) => {
        const reference = resolveBuddyAssetReference(
          state.buddyId,
          form.formId,
          runtime.publicAssetOrigin,
        )
        return {
          ...form,
          available: reference !== null,
          bundleVersion: reference?.bundleVersion ?? null,
          assetBundleUrl: reference?.assetBundleUrl ?? null,
        }
      }),
    },
    { headers: privateHeaders },
  )
}
export function handleGetBuddyForms(
  request: Request,
  path: { buddyId: string },
  runtime: ClientRewardsRuntime,
) {
  return respond(request, runtime, async (id) => {
    const { buddyId } = buddyFormsPathSchema.parse(path)
    return formsResponse(await runtime.rewards.getBuddyForms(id, buddyId), runtime)
  })
}
export function handleSelectBuddyForm(
  request: Request,
  path: { buddyId: string },
  runtime: ClientRewardsRuntime,
) {
  return respond(request, runtime, async (id) => {
    const { buddyId } = buddyFormsPathSchema.parse(path)
    const body = selectBuddyFormBodySchema.parse(await jsonBody(request))
    return formsResponse(
      await runtime.rewards.selectBuddyForm(id, buddyId, body.formId, idempotencyKey(request)),
      runtime,
    )
  })
}

export function handleGetGoalPlan(request: Request, runtime: ClientRewardsRuntime) {
  return respond(request, runtime, async (id) =>
    clientApiOk(goalPlanReadResponseSchema, await runtime.rewards.getGoalPlan(id), {
      headers: privateHeaders,
    }),
  )
}
export function handleSubmitGoalAnswers(request: Request, runtime: ClientRewardsRuntime) {
  return respond(request, runtime, async (id) =>
    clientApiOk(
      goalPlanMutationResponseSchema,
      await runtime.rewards.submitGoalAnswers(
        id,
        submitGoalAnswersSchema.parse(await jsonBody(request)),
        idempotencyKey(request),
      ),
      { headers: privateHeaders },
    ),
  )
}
export function handleUpdateGoalPlan(request: Request, runtime: ClientRewardsRuntime) {
  return respond(request, runtime, async (id) =>
    clientApiOk(
      goalPlanMutationResponseSchema,
      await runtime.rewards.updateGoalPlan(
        id,
        updateGoalPlanSchema.parse(await jsonBody(request)),
        idempotencyKey(request),
      ),
      { headers: privateHeaders },
    ),
  )
}
export function handleReportPracticeInterval(request: Request, runtime: ClientRewardsRuntime) {
  return respond(request, runtime, async () => {
    throw new ClientApiTransportError(clientApiErrors.practiceIntervalsRetired)
  })
}
export async function handleReportPracticeHeartbeat(
  request: Request,
  runtime: ClientRewardsRuntime,
) {
  try {
    const principal = await runtime.learnerIdentity.authenticateAccessToken(
      bearerCredential(request),
    )
    return withClientCors(
      request,
      clientApiOk(
        practiceHeartbeatResponseSchema,
        await runtime.rewards.reportPracticeHeartbeat(
          principal.account.id,
          principal.session.id,
          practiceHeartbeatSchema.parse(await jsonBody(request)),
          idempotencyKey(request),
        ),
        { headers: privateHeaders },
      ),
      runtime,
    )
  } catch (error) {
    return withClientCors(request, clientApiErrorResponse(error), runtime)
  }
}
