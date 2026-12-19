import { describe, expect, it, vi } from 'vitest'
import {
  createQqProviderClient,
  createWechatProviderAdapters,
} from '@/modules/learner-identity/production-provider-adapters'

function jsonResponse(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('production learner Provider adapters', () => {
  it('resolves a WeChat mini-program subject without exposing session_key', async () => {
    const providerFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse({ openid: 'wx-open-id', session_key: 'provider-secret' }),
    )
    const adapters = createWechatProviderAdapters(
      { appId: 'wx-app', appSecret: 'wx-secret' },
      { fetch: providerFetch as typeof fetch },
    )

    await expect(adapters.identityAdapter.resolveIdentity('wx-code')).resolves.toEqual({
      provider: 'wechat',
      providerAppId: 'wx-app',
      providerSubject: 'wx-open-id',
    })
    const endpoint = new URL(String(providerFetch.mock.calls[0]?.[0]))
    expect(endpoint.origin + endpoint.pathname).toBe('https://api.weixin.qq.com/sns/jscode2session')
    expect(endpoint.searchParams.get('js_code')).toBe('wx-code')
    expect(JSON.stringify(await adapters.identityAdapter.resolveIdentity('wx-code'))).not.toContain(
      'provider-secret',
    )
  })

  it('uses one cached WeChat access token to resolve E.164 phone numbers', async () => {
    const providerFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'provider-access', expires_in: 7200 }))
      .mockResolvedValueOnce(
        jsonResponse({
          errcode: 0,
          phone_info: {
            phoneNumber: '+8613800138000',
            purePhoneNumber: '13800138000',
            countryCode: '86',
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          errcode: 0,
          phone_info: {
            phoneNumber: '+8613900139000',
            purePhoneNumber: '13900139000',
            countryCode: '86',
          },
        }),
      )
    const adapters = createWechatProviderAdapters(
      { appId: 'wx-app', appSecret: 'wx-secret' },
      { fetch: providerFetch },
    )

    await expect(adapters.phoneAdapter.resolvePhoneNumber('phone-code-1')).resolves.toEqual({
      e164PhoneNumber: '+8613800138000',
    })
    await expect(adapters.phoneAdapter.resolvePhoneNumber('phone-code-2')).resolves.toEqual({
      e164PhoneNumber: '+8613900139000',
    })
    expect(providerFetch).toHaveBeenCalledTimes(3)
    expect(String(providerFetch.mock.calls[1]?.[0])).toContain('getuserphonenumber')
    expect(String(providerFetch.mock.calls[1]?.[0])).toContain('access_token=provider-access')
  })

  it('builds fixed QQ URLs using the query parameters required by QQ Connect', async () => {
    const providerFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'qq-provider-access' }))
      .mockResolvedValueOnce(jsonResponse({ client_id: 'qq-app', openid: 'qq-open-id' }))
    const provider = createQqProviderClient(
      {
        appId: 'qq-app',
        appKey: 'qq-secret',
        callbackUrl: 'https://api.example.com/api/v1/auth/qq/callback',
      },
      { fetch: providerFetch },
    )

    const authorizationUrl = new URL(provider.buildAuthorizationUrl('contexta-state'))
    expect(authorizationUrl.origin + authorizationUrl.pathname).toBe(
      'https://graph.qq.com/oauth2.0/authorize',
    )
    expect(authorizationUrl.searchParams.get('redirect_uri')).toBe(
      'https://api.example.com/api/v1/auth/qq/callback',
    )
    expect(authorizationUrl.searchParams.get('state')).toBe('contexta-state')
    expect(authorizationUrl.toString()).not.toContain('qq-secret')

    await expect(
      provider.identityAdapter.resolveIdentity({
        authorizationCode: 'qq-code',
        callbackContext: 'https://api.example.com/api/v1/auth/qq/callback',
      }),
    ).resolves.toEqual({
      provider: 'qq',
      providerAppId: 'qq-app',
      providerSubject: 'qq-open-id',
    })
    const tokenUrl = new URL(String(providerFetch.mock.calls[0]?.[0]))
    expect(tokenUrl.origin + tokenUrl.pathname).toBe('https://graph.qq.com/oauth2.0/token')
    expect(tokenUrl.searchParams.get('client_secret')).toBe('qq-secret')
    expect(tokenUrl.searchParams.get('code')).toBe('qq-code')
    expect(providerFetch.mock.calls[0]?.[1]?.method).toBeUndefined()
    const openIdUrl = new URL(String(providerFetch.mock.calls[1]?.[0]))
    expect(openIdUrl.origin + openIdUrl.pathname).toBe('https://graph.qq.com/oauth2.0/me')
    expect(openIdUrl.searchParams.get('access_token')).toBe('qq-provider-access')
    expect(providerFetch.mock.calls[1]?.[1]?.method).toBeUndefined()
  })

  it('rejects a QQ callback context that differs from the frozen Server configuration', async () => {
    const provider = createQqProviderClient({
      appId: 'qq-app',
      appKey: 'qq-secret',
      callbackUrl: 'https://api.example.com/api/v1/auth/qq/callback',
    })

    await expect(
      provider.identityAdapter.resolveIdentity({
        authorizationCode: 'qq-code',
        callbackContext: 'https://attacker.example/callback',
      }),
    ).rejects.toMatchObject({ code: 'REJECTED' })
  })
})
