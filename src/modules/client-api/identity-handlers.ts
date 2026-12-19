import { createRequestId } from '@/lib/request-id'
import {
  bindWechatPhoneBodySchema,
  bindWechatPhoneResponseV1Schema,
  cancelClosureResponseV1Schema,
  closureRequestPathSchema,
  closureRequestResponseV1Schema,
  createClosureRequestBodySchema,
  learnerAvatarPathSchema,
  logoutResponseV1Schema,
  meResponseV1Schema,
  qqHandoffExchangeBodySchema,
  qqHandoffExchangeResponseV1Schema,
  qqOAuthCallbackQuerySchema,
  qqOAuthTransactionBodySchema,
  qqOAuthTransactionResponseV1Schema,
  refreshResponseV1Schema,
  updateProfileBodySchema,
  updateProfileResponseV1Schema,
  uploadAvatarResponseV1Schema,
  wechatLoginBodySchema,
  wechatLoginResponseV1Schema,
} from '@/modules/client-api/contracts/auth'
import { clientApiErrors } from '@/modules/client-api/error-catalog'
import {
  assertTrustedH5Origin,
  bearerCredential,
  ClientApiTransportError,
  type ClientCorsConfiguration,
  clientApiErrorDefinition,
  clientApiErrorResponse,
  clientApiOk,
  clientCorsPreflight,
  clientIpAddress,
  clientRefreshCookieName,
  cookieValue,
  idempotencyKey,
  jsonBody,
  withClientCors,
} from '@/modules/client-api/http'
import { normalizeAcquisitionSource } from '@/modules/learner-identity/acquisition'
import type { LearnerAvatarService } from '@/modules/learner-identity/avatar-service'
import type {
  LearnerAccessPrincipal,
  LearnerAccount,
  LearnerIdentityService,
  LearnerProfile,
} from '@/modules/learner-identity/contracts'
import type { QqProviderClient } from '@/modules/learner-identity/production-provider-adapters'
import {
  learnerAvatarMaxUploadBytes,
  learnerAvatarPresetPath,
  learnerCustomAvatarPath,
} from '@/modules/learner-identity/profile'
import type { UserAgreementService } from '@/modules/user-agreements/service'

export type ClientIdentityRuntime = ClientCorsConfiguration & {
  service: LearnerIdentityService
  qqProvider: QqProviderClient | null
  qqProviderCallbackUrl: string | null
  h5QqCallbackUrl: string | null
  publicAssetOrigin: string
  secureCookies: boolean
  avatars: LearnerAvatarService
  userAgreements: Pick<UserAgreementService, 'state' | 'accept'>
}

function parse<T>(schema: { parse(value: unknown): T }, value: unknown): T {
  return schema.parse(value)
}

function publicUrl(runtime: ClientIdentityRuntime, path: string) {
  return new URL(path, `${runtime.publicAssetOrigin.replace(/\/$/, '')}/`).toString()
}

function avatar(
  runtime: ClientIdentityRuntime,
  avatarPresetId: string,
  customAvatarId: string | null,
) {
  return customAvatarId
    ? {
        type: 'custom' as const,
        avatarId: customAvatarId,
        url: publicUrl(runtime, learnerCustomAvatarPath(customAvatarId)),
      }
    : {
        type: 'preset' as const,
        presetId: avatarPresetId,
        url: publicUrl(runtime, learnerAvatarPresetPath(avatarPresetId)),
      }
}

function accountSummary(
  runtime: ClientIdentityRuntime,
  account: LearnerAccount,
  profile?: Pick<LearnerProfile, 'nickname' | 'avatarPresetId' | 'customAvatarId'>,
) {
  const nickname = profile?.nickname ?? account.nickname
  const avatarPresetId = profile?.avatarPresetId ?? account.avatarPresetId
  if (!nickname || !avatarPresetId || account.status === 'closed') {
    throw new TypeError('Learner account has no public profile')
  }
  return {
    accountId: account.id,
    status: account.status,
    nickname,
    avatar: avatar(
      runtime,
      avatarPresetId,
      profile ? profile.customAvatarId : account.customAvatarId,
    ),
  }
}

function profileResponse(
  runtime: ClientIdentityRuntime,
  principal: LearnerAccessPrincipal,
  profile: LearnerProfile,
) {
  return {
    account: {
      ...accountSummary(runtime, principal.account, profile),
      loginProviders: profile.loginProviders,
      maskedPhone: profile.maskedPhone,
    },
  }
}

function setRefreshCookie(
  response: ReturnType<typeof clientApiOk>,
  runtime: ClientIdentityRuntime,
  value: string,
  expires: Date,
) {
  response.cookies.set(clientRefreshCookieName, value, {
    httpOnly: true,
    secure: runtime.secureCookies,
    sameSite: 'lax',
    path: '/api/v1/auth',
    expires,
    priority: 'high',
  })
}

function clearRefreshCookie(
  response: ReturnType<typeof clientApiOk>,
  runtime: ClientIdentityRuntime,
) {
  response.cookies.set(clientRefreshCookieName, '', {
    httpOnly: true,
    secure: runtime.secureCookies,
    sameSite: 'lax',
    path: '/api/v1/auth',
    maxAge: 0,
    priority: 'high',
  })
}

async function principal(request: Request, runtime: ClientIdentityRuntime) {
  return runtime.service.authenticateAccessToken(bearerCredential(request))
}

async function identityResponse(
  request: Request,
  runtime: ClientIdentityRuntime,
  work: () => Promise<Response>,
) {
  try {
    const response = await work()
    response.headers.set('Cache-Control', 'no-store')
    return withClientCors(request, response, runtime)
  } catch (error) {
    return withClientCors(request, clientApiErrorResponse(error), runtime)
  }
}

export function handleClientCorsPreflight(
  request: Request,
  configuration: ClientCorsConfiguration,
) {
  return clientCorsPreflight(request, configuration)
}

/**
 * Records the agreement ticked in the login sheet (ADR 0102). Sign-in never depends on it: an
 * outdated version or a failed write leaves the acceptance pending and the Client prompts again.
 */
async function recordLoginAcceptance(
  runtime: ClientIdentityRuntime,
  accountId: string,
  version: string,
) {
  try {
    await runtime.userAgreements.accept({ accountId, version, source: 'login' })
  } catch {
    // Deliberately ignored; see above.
  }
}

export async function handleWechatLogin(request: Request, runtime: ClientIdentityRuntime) {
  return identityResponse(request, runtime, async () => {
    const body = parse(wechatLoginBodySchema, await jsonBody(request))
    const result = await runtime.service.loginWithWechat(
      body.code,
      body.purpose === 'account-closure' ? 'accountClosure' : 'login',
      body.client,
      clientIpAddress(request),
      normalizeAcquisitionSource(body.acquisition),
    )
    if (result.purpose === 'closureAction') {
      return clientApiOk(wechatLoginResponseV1Schema, {
        purpose: result.purpose,
        account: accountSummary(runtime, result.account),
        closureRequestId: result.closureRequestId,
        scheduledCloseAt: result.scheduledCloseAt,
        closureActionToken: result.closureActionToken,
        expiresAt: result.expiresAt,
      })
    }
    if (result.purpose === 'accountClosure') {
      return clientApiOk(wechatLoginResponseV1Schema, {
        purpose: result.purpose,
        account: accountSummary(runtime, result.account),
        closureReauthToken: result.closureReauthToken,
        expiresAt: result.expiresAt,
      })
    }
    if (body.acceptedUserAgreementVersion) {
      await recordLoginAcceptance(runtime, result.account.id, body.acceptedUserAgreementVersion)
    }
    return clientApiOk(wechatLoginResponseV1Schema, {
      purpose: result.purpose,
      account: accountSummary(runtime, result.account),
      accessToken: result.accessToken,
      accessTokenExpiresAt: result.accessTokenExpiresAt,
      sessionId: result.sessionId,
    })
  })
}

export async function handleCreateQqOAuthTransaction(
  request: Request,
  runtime: ClientIdentityRuntime,
) {
  return identityResponse(request, runtime, async () => {
    assertTrustedH5Origin(request, runtime)
    const body = parse(qqOAuthTransactionBodySchema, await jsonBody(request))
    if (!runtime.qqProvider || !runtime.qqProviderCallbackUrl) {
      throw new ClientApiTransportError(clientApiErrors.providerUnavailable)
    }
    const transaction = await runtime.service.beginQqOAuth({
      purpose: body.purpose === 'account-closure' ? 'accountClosure' : 'login',
      codeChallenge: body.codeChallenge,
      callbackContext: runtime.qqProviderCallbackUrl,
    })
    return clientApiOk(
      qqOAuthTransactionResponseV1Schema,
      {
        authorizationUrl: runtime.qqProvider.buildAuthorizationUrl(transaction.state),
        expiresAt: transaction.expiresAt,
      },
      { status: 201 },
    )
  })
}

export async function handleQqOAuthCallback(request: Request, runtime: ClientIdentityRuntime) {
  function redirect(code: 'handoffCode' | 'error', value: string) {
    if (!runtime.h5QqCallbackUrl) return clientApiErrorResponse(new TypeError('Missing callback'))
    const location = new URL(runtime.h5QqCallbackUrl)
    location.search = ''
    location.hash = ''
    location.searchParams.set(code, value)
    return new Response(null, {
      status: 302,
      headers: {
        Location: location.toString(),
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'x-request-id': createRequestId(),
      },
    })
  }

  try {
    const url = new URL(request.url)
    const query = parse(qqOAuthCallbackQuerySchema, Object.fromEntries(url.searchParams))
    if (query.error || !query.code) return redirect('error', 'OAUTH_PROVIDER_DENIED')
    if (!runtime.qqProviderCallbackUrl) throw new TypeError('QQ callback is not configured')
    const result = await runtime.service.completeQqOAuthCallback({
      state: query.state,
      authorizationCode: query.code,
      callbackContext: runtime.qqProviderCallbackUrl,
    })
    return redirect('handoffCode', result.handoffCode)
  } catch (error) {
    return redirect('error', clientApiErrorDefinition(error).code)
  }
}

export async function handleExchangeQqHandoff(request: Request, runtime: ClientIdentityRuntime) {
  return identityResponse(request, runtime, async () => {
    assertTrustedH5Origin(request, runtime)
    const body = parse(qqHandoffExchangeBodySchema, await jsonBody(request))
    const result = await runtime.service.exchangeQqHandoff(
      body.handoffCode,
      body.codeVerifier,
      clientIpAddress(request),
    )
    if (result.purpose === 'login') {
      const response = clientApiOk(qqHandoffExchangeResponseV1Schema, {
        purpose: result.purpose,
        account: accountSummary(runtime, result.account),
        accessToken: result.accessToken,
        accessTokenExpiresAt: result.accessTokenExpiresAt,
        sessionId: result.sessionId,
      })
      setRefreshCookie(response, runtime, result.refreshToken, result.refreshIdleExpiresAt)
      return response
    }
    if (result.purpose === 'closureAction') {
      return clientApiOk(qqHandoffExchangeResponseV1Schema, {
        purpose: result.purpose,
        account: accountSummary(runtime, result.account),
        closureRequestId: result.closureRequestId,
        scheduledCloseAt: result.scheduledCloseAt,
        closureActionToken: result.closureActionToken,
        expiresAt: result.expiresAt,
      })
    }
    return clientApiOk(qqHandoffExchangeResponseV1Schema, {
      purpose: result.purpose,
      account: accountSummary(runtime, result.account),
      closureReauthToken: result.closureReauthToken,
      expiresAt: result.expiresAt,
    })
  })
}

export async function handleRefreshQqSession(request: Request, runtime: ClientIdentityRuntime) {
  return identityResponse(request, runtime, async () => {
    assertTrustedH5Origin(request, runtime)
    const refreshToken = cookieValue(request, clientRefreshCookieName)
    if (!refreshToken) {
      throw new ClientApiTransportError(clientApiErrors.authenticationRequired)
    }
    const result = await runtime.service.refreshQqSession(refreshToken, clientIpAddress(request))
    const response = clientApiOk(refreshResponseV1Schema, {
      account: accountSummary(runtime, result.account),
      accessToken: result.accessToken,
      accessTokenExpiresAt: result.accessTokenExpiresAt,
      sessionId: result.sessionId,
    })
    setRefreshCookie(response, runtime, result.refreshToken, result.refreshIdleExpiresAt)
    return response
  })
}

export async function handleLogout(request: Request, runtime: ClientIdentityRuntime) {
  return identityResponse(request, runtime, async () => {
    const authorization = request.headers.get('authorization')
    if (authorization) {
      await runtime.service.revokeCurrentSession(await principal(request, runtime))
    } else {
      assertTrustedH5Origin(request, runtime)
      const refreshToken = cookieValue(request, clientRefreshCookieName)
      if (!refreshToken) {
        throw new ClientApiTransportError(clientApiErrors.authenticationRequired)
      }
      await runtime.service.revokeSessionByRefreshToken(refreshToken)
    }
    const response = clientApiOk(logoutResponseV1Schema, { loggedOut: true as const })
    clearRefreshCookie(response, runtime)
    return response
  })
}

export async function handleGetMe(request: Request, runtime: ClientIdentityRuntime) {
  return identityResponse(request, runtime, async () => {
    const accessPrincipal = await principal(request, runtime)
    const [profile, userAgreement] = await Promise.all([
      runtime.service.getProfile(accessPrincipal),
      runtime.userAgreements.state(accessPrincipal.account.id),
    ])
    return clientApiOk(meResponseV1Schema, {
      ...profileResponse(runtime, accessPrincipal, profile),
      userAgreement,
    })
  })
}

export async function handleUpdateProfile(request: Request, runtime: ClientIdentityRuntime) {
  return identityResponse(request, runtime, async () => {
    const accessPrincipal = await principal(request, runtime)
    const body = parse(updateProfileBodySchema, await jsonBody(request))
    const profile = await runtime.service.updateNickname({
      principal: accessPrincipal,
      nickname: body.nickname,
      idempotencyKey: idempotencyKey(request),
    })
    return clientApiOk(
      updateProfileResponseV1Schema,
      profileResponse(runtime, accessPrincipal, profile),
    )
  })
}

export async function handleBindWechatPhone(request: Request, runtime: ClientIdentityRuntime) {
  return identityResponse(request, runtime, async () => {
    const accessPrincipal = await principal(request, runtime)
    const body = parse(bindWechatPhoneBodySchema, await jsonBody(request))
    const profile = await runtime.service.bindWechatPhone({
      principal: accessPrincipal,
      phoneCode: body.phoneCode,
      loginCode: body.loginCode,
      idempotencyKey: idempotencyKey(request),
    })
    return clientApiOk(
      bindWechatPhoneResponseV1Schema,
      profileResponse(runtime, accessPrincipal, profile),
    )
  })
}

export async function handleCreateClosureRequest(request: Request, runtime: ClientIdentityRuntime) {
  return identityResponse(request, runtime, async () => {
    const body = parse(createClosureRequestBodySchema, await jsonBody(request))
    const result = await runtime.service.initiateClosure({
      closureReauthToken: body.closureReauthToken,
      confirmed: body.confirmed,
      idempotencyKey: idempotencyKey(request),
    })
    return clientApiOk(
      closureRequestResponseV1Schema,
      {
        closureRequestId: result.id,
        status: result.status,
        scheduledCloseAt: result.scheduledFor,
      },
      { status: 201 },
    )
  })
}

export async function handleCancelClosureRequest(
  request: Request,
  path: unknown,
  runtime: ClientIdentityRuntime,
) {
  return identityResponse(request, runtime, async () => {
    const parameters = parse(closureRequestPathSchema, path)
    const result = await runtime.service.cancelClosure({
      closureRequestId: parameters.closureRequestId,
      closureActionToken: bearerCredential(request),
      idempotencyKey: idempotencyKey(request),
    })
    return clientApiOk(cancelClosureResponseV1Schema, {
      closureRequestId: result.closureRequestId,
      status: 'cancelled' as const,
      accountStatus: result.priorStatus,
    })
  })
}

// Multipart framing around a 2 MB file stays well below this; larger bodies are refused unread.
const maxAvatarRequestBytes = learnerAvatarMaxUploadBytes + 64 * 1024

async function avatarUploadBytes(request: Request): Promise<Uint8Array> {
  const contentLength = Number(request.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > maxAvatarRequestBytes) {
    throw new ClientApiTransportError(clientApiErrors.avatarImageInvalid)
  }
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('multipart/form-data')) {
    throw new ClientApiTransportError(clientApiErrors.invalidRequest)
  }
  let file: FormDataEntryValue | null
  try {
    file = (await request.formData()).get('file')
  } catch {
    throw new ClientApiTransportError(clientApiErrors.invalidRequest)
  }
  if (!(file instanceof Blob)) throw new ClientApiTransportError(clientApiErrors.invalidRequest)
  if (file.size === 0 || file.size > learnerAvatarMaxUploadBytes) {
    throw new ClientApiTransportError(clientApiErrors.avatarImageInvalid)
  }
  return new Uint8Array(await file.arrayBuffer())
}

export async function handleUploadAvatar(request: Request, runtime: ClientIdentityRuntime) {
  return identityResponse(request, runtime, async () => {
    const accessPrincipal = await principal(request, runtime)
    const key = idempotencyKey(request)
    const bytes = await avatarUploadBytes(request)
    const profile = await runtime.avatars.uploadAvatar({
      principal: accessPrincipal,
      bytes,
      idempotencyKey: key,
    })
    return clientApiOk(
      uploadAvatarResponseV1Schema,
      profileResponse(runtime, accessPrincipal, profile),
    )
  })
}

export async function handleGetLearnerAvatar(
  request: Request,
  path: unknown,
  runtime: ClientIdentityRuntime,
) {
  try {
    const parameters = parse(learnerAvatarPathSchema, path)
    const image = await runtime.avatars.readAvatar(parameters.avatarId)
    return new Response(Buffer.from(image.bytes), {
      status: 200,
      headers: {
        'Content-Type': image.mimeType,
        'Content-Length': String(image.bytes.byteLength),
        // Each upload gets a new ID, so a served avatar never changes.
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Access-Control-Allow-Origin': '*',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (error) {
    return withClientCors(request, clientApiErrorResponse(error), runtime)
  }
}
