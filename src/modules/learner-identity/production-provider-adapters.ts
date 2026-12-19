import { z } from 'zod'
import type {
  QqIdentityAdapter,
  WechatIdentityAdapter,
  WechatPhoneAdapter,
} from '@/modules/learner-identity/provider-adapters'
import { LearnerProviderError } from '@/modules/learner-identity/provider-adapters'

const wechatCodeSessionResponseSchema = z.object({
  openid: z.string().min(1).optional(),
  errcode: z.number().optional(),
})
const wechatAccessTokenResponseSchema = z.object({
  access_token: z.string().min(1).optional(),
  expires_in: z.number().int().positive().optional(),
  errcode: z.number().optional(),
})
const wechatPhoneResponseSchema = z.object({
  errcode: z.number(),
  phone_info: z
    .object({
      phoneNumber: z.string().min(1),
      purePhoneNumber: z.string().min(1),
      countryCode: z.string().min(1),
    })
    .optional(),
})
const qqTokenResponseSchema = z.object({
  access_token: z.string().min(1).optional(),
  error: z.union([z.string(), z.number()]).optional(),
})
const qqOpenIdResponseSchema = z.object({
  client_id: z.string().min(1).optional(),
  openid: z.string().min(1).optional(),
  error: z.union([z.string(), z.number()]).optional(),
})

export type WechatProviderConfiguration = {
  appId: string
  appSecret: string
}

export type QqProviderConfiguration = {
  appId: string
  appKey: string
  callbackUrl: string
}

export type QqProviderClient = {
  identityAdapter: QqIdentityAdapter
  buildAuthorizationUrl(state: string): string
}

type ProviderAdapterOptions = {
  fetch?: typeof fetch
  now?: () => Date
}

async function providerJson(
  response: Response,
  schema: z.ZodType,
): Promise<Record<string, unknown>> {
  if (!response.ok) throw new LearnerProviderError('UNAVAILABLE')
  const parsed = schema.safeParse(await response.json().catch(() => null))
  if (!parsed.success) throw new LearnerProviderError('INVALID_RESPONSE')
  return parsed.data as Record<string, unknown>
}

function providerFetch(options: ProviderAdapterOptions): typeof fetch {
  return options.fetch ?? fetch
}

function requestInit(init?: RequestInit): RequestInit {
  return { ...init, signal: AbortSignal.timeout(10_000) }
}

export function createWechatProviderAdapters(
  configuration: WechatProviderConfiguration,
  options: ProviderAdapterOptions = {},
): { identityAdapter: WechatIdentityAdapter; phoneAdapter: WechatPhoneAdapter } {
  const fetchProvider = providerFetch(options)
  const now = options.now ?? (() => new Date())
  let cachedAccessToken: { value: string; refreshAt: number } | null = null
  let tokenRequest: Promise<string> | null = null

  async function getAccessToken(): Promise<string> {
    if (cachedAccessToken && cachedAccessToken.refreshAt > now().getTime()) {
      return cachedAccessToken.value
    }
    if (tokenRequest) return tokenRequest
    tokenRequest = (async () => {
      const response = await fetchProvider(
        'https://api.weixin.qq.com/cgi-bin/stable_token',
        requestInit({
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            grant_type: 'client_credential',
            appid: configuration.appId,
            secret: configuration.appSecret,
            force_refresh: false,
          }),
        }),
      ).catch(() => {
        throw new LearnerProviderError('UNAVAILABLE')
      })
      const payload = await providerJson(response, wechatAccessTokenResponseSchema)
      if (payload.errcode || typeof payload.access_token !== 'string') {
        throw new LearnerProviderError('REJECTED')
      }
      const lifetime =
        typeof payload.expires_in === 'number' ? Math.max(60, payload.expires_in - 300) : 6_900
      cachedAccessToken = {
        value: payload.access_token,
        refreshAt: now().getTime() + lifetime * 1_000,
      }
      return payload.access_token
    })().finally(() => {
      tokenRequest = null
    })
    return tokenRequest
  }

  return {
    identityAdapter: {
      async resolveIdentity(authorizationCode) {
        const endpoint = new URL('https://api.weixin.qq.com/sns/jscode2session')
        endpoint.searchParams.set('appid', configuration.appId)
        endpoint.searchParams.set('secret', configuration.appSecret)
        endpoint.searchParams.set('js_code', authorizationCode)
        endpoint.searchParams.set('grant_type', 'authorization_code')
        const response = await fetchProvider(endpoint, requestInit()).catch(() => {
          throw new LearnerProviderError('UNAVAILABLE')
        })
        const payload = await providerJson(response, wechatCodeSessionResponseSchema)
        if (payload.errcode || typeof payload.openid !== 'string') {
          throw new LearnerProviderError('REJECTED')
        }
        return {
          provider: 'wechat',
          providerAppId: configuration.appId,
          providerSubject: payload.openid,
        }
      },
    },
    phoneAdapter: {
      async resolvePhoneNumber(authorizationCode) {
        const accessToken = await getAccessToken()
        const endpoint = new URL('https://api.weixin.qq.com/wxa/business/getuserphonenumber')
        endpoint.searchParams.set('access_token', accessToken)
        const response = await fetchProvider(
          endpoint,
          requestInit({
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ code: authorizationCode }),
          }),
        ).catch(() => {
          throw new LearnerProviderError('UNAVAILABLE')
        })
        const payload = await providerJson(response, wechatPhoneResponseSchema)
        const phoneInfo = payload.phone_info as
          | { phoneNumber: string; purePhoneNumber: string; countryCode: string }
          | undefined
        if (payload.errcode !== 0 || !phoneInfo) throw new LearnerProviderError('REJECTED')
        return { e164PhoneNumber: `+${phoneInfo.countryCode}${phoneInfo.purePhoneNumber}` }
      },
    },
  }
}

async function qqJson(response: Response, schema: z.ZodType): Promise<Record<string, unknown>> {
  if (!response.ok) throw new LearnerProviderError('UNAVAILABLE')
  const text = await response.text()
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    value = Object.fromEntries(new URLSearchParams(text))
  }
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new LearnerProviderError('INVALID_RESPONSE')
  return parsed.data as Record<string, unknown>
}

export function createQqProviderClient(
  configuration: QqProviderConfiguration,
  options: ProviderAdapterOptions = {},
): QqProviderClient {
  const fetchProvider = providerFetch(options)
  return {
    buildAuthorizationUrl(state) {
      const endpoint = new URL('https://graph.qq.com/oauth2.0/authorize')
      endpoint.searchParams.set('response_type', 'code')
      endpoint.searchParams.set('client_id', configuration.appId)
      endpoint.searchParams.set('redirect_uri', configuration.callbackUrl)
      endpoint.searchParams.set('state', state)
      endpoint.searchParams.set('display', 'mobile')
      return endpoint.toString()
    },
    identityAdapter: {
      async resolveIdentity(input) {
        if (input.callbackContext !== configuration.callbackUrl) {
          throw new LearnerProviderError('REJECTED')
        }
        const tokenEndpoint = new URL('https://graph.qq.com/oauth2.0/token')
        tokenEndpoint.searchParams.set('grant_type', 'authorization_code')
        tokenEndpoint.searchParams.set('client_id', configuration.appId)
        tokenEndpoint.searchParams.set('client_secret', configuration.appKey)
        tokenEndpoint.searchParams.set('code', input.authorizationCode)
        tokenEndpoint.searchParams.set('redirect_uri', configuration.callbackUrl)
        tokenEndpoint.searchParams.set('fmt', 'json')
        const tokenResponse = await fetchProvider(tokenEndpoint, requestInit()).catch(() => {
          throw new LearnerProviderError('UNAVAILABLE')
        })
        const tokenPayload = await qqJson(tokenResponse, qqTokenResponseSchema)
        if (tokenPayload.error || typeof tokenPayload.access_token !== 'string') {
          throw new LearnerProviderError('REJECTED')
        }
        const openIdEndpoint = new URL('https://graph.qq.com/oauth2.0/me')
        openIdEndpoint.searchParams.set('access_token', tokenPayload.access_token)
        openIdEndpoint.searchParams.set('fmt', 'json')
        const openIdResponse = await fetchProvider(openIdEndpoint, requestInit()).catch(() => {
          throw new LearnerProviderError('UNAVAILABLE')
        })
        const openIdPayload = await qqJson(openIdResponse, qqOpenIdResponseSchema)
        if (
          openIdPayload.error ||
          openIdPayload.client_id !== configuration.appId ||
          typeof openIdPayload.openid !== 'string'
        ) {
          throw new LearnerProviderError('REJECTED')
        }
        return {
          provider: 'qq',
          providerAppId: configuration.appId,
          providerSubject: openIdPayload.openid,
        }
      },
    },
  }
}
