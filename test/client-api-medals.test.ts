import { describe, expect, it, vi } from 'vitest'
import { resolveBadgeAssets } from '@/modules/badge-assets/registry'
import { clientApiVersion } from '@/modules/client-api/contracts/common'
import {
  badgeAssetV1Schema,
  rewardBadgeIdSchema,
  trainingRewardV1Schema,
} from '@/modules/client-api/contracts/rewards'
import { generateClientApiFixtureDocument } from '@/modules/client-api/fixtures'
import { zodToOpenApiSchema } from '@/modules/client-api/openapi'
import { type ClientRewardsRuntime, handleGetRewards } from '@/modules/client-api/reward-handlers'
import { defaultBadgeDefinitions } from '@/modules/learning-rewards/badge-definition'

describe('operator-defined medal Client contract', () => {
  it('delivers the authenticated snapshot catalog including added medals without exposing conditions', async () => {
    const baseline = defaultBadgeDefinitions[0]
    if (!baseline) throw new Error('Missing default medal')
    const added = {
      ...baseline,
      id: 'badge_f4bdad72-0a13-4159-a22b-c89a01f0aac1',
      name: '词海拾光',
      description: '累计学完十个不同单词',
      threshold: 10,
      builtin: false,
    }
    const overview = generateClientApiFixtureDocument().fixtures.find(
      (entry) => entry.operationId === 'getMyRewards' && entry.kind === 'success',
    )
    const { badgeAssets: _assets, requestId: _requestId, ...snapshot } = overview?.body ?? {}
    const getRewards = vi.fn(async () => ({
      ...snapshot,
      badges: [{ badgeId: added.id, grantedAt: new Date('2026-10-15T08:00:00Z') }],
      badgeDefinitions: [
        { ...baseline, name: '首词星光', description: '运营维护后的当前说明' },
        ...defaultBadgeDefinitions.slice(1),
        added,
      ],
    }))
    const runtime = {
      publicAssetOrigin: 'https://api.example.com',
      allowedH5Origin: 'https://h5.example.com',
      learnerIdentity: {
        async authenticateAccessToken() {
          return { account: { id: 'authenticated-account' } }
        },
      },
      rewards: { getRewards },
    } as unknown as ClientRewardsRuntime
    const response = await handleGetRewards(
      new Request('https://api.example.com/api/v1/me/rewards', {
        headers: { authorization: 'Bearer test' },
      }),
      runtime,
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(getRewards).toHaveBeenCalledExactlyOnceWith('authenticated-account')
    const body = await response.json()
    expect(body.badgeAssets).toHaveLength(13)
    expect(body.badgeAssets[0]).toMatchObject({
      badgeId: baseline.id,
      name: '首词星光',
      description: '运营维护后的当前说明',
    })
    expect(body.badgeAssets.at(-1)).toMatchObject({
      badgeId: added.id,
      name: added.name,
      description: added.description,
      material: 'silver',
      colorUrl: `https://api.example.com/badge-assets/${added.id}/${added.assetVersion}/color.png`,
    })
    expect(body.badges).toEqual([{ badgeId: added.id, grantedAt: '2026-10-15T08:00:00.000Z' }])
    expect(body).not.toHaveProperty('badgeDefinitions')
    for (const asset of body.badgeAssets) {
      expect(asset).not.toHaveProperty('action')
      expect(asset).not.toHaveProperty('threshold')
      expect(asset).not.toHaveProperty('builtin')
    }
    expect(body.badgeAssets.at(-1)).not.toHaveProperty('action')
    expect(body.badgeAssets.at(-1)).not.toHaveProperty('threshold')
    expect(body.badgeAssets.at(-1)).not.toHaveProperty('enabled')
    expect(body.badgeAssets.at(-1)).not.toHaveProperty('canDelete')
  })

  it('accepts stable identifiers beyond the builtin catalog and rejects unsafe paths', () => {
    expect(rewardBadgeIdSchema.parse('badge_f4bdad72-0a13-4159-a22b-c89a01f0aac1')).toBe(
      'badge_f4bdad72-0a13-4159-a22b-c89a01f0aac1',
    )
    for (const id of ['', '../color.png', 'badge/id', ' badge_1', 'x'.repeat(101)]) {
      expect(rewardBadgeIdSchema.safeParse(id).success).toBe(false)
    }
    const schema = zodToOpenApiSchema(rewardBadgeIdSchema)
    expect(schema).not.toHaveProperty('enum')
    expect(schema.type).toBe('string')
  })

  it('carries complete display metadata while keeping award rules private', () => {
    const source = resolveBadgeAssets('https://api.example.com')[0]
    expect(source).toBeDefined()
    const added = {
      ...source,
      badgeId: 'badge_f4bdad72-0a13-4159-a22b-c89a01f0aac1',
      name: '词海拾光',
      description: '累计学完十个不同单词',
      material: 'gold',
    }
    expect(badgeAssetV1Schema.parse(added)).toEqual(added)
    expect(badgeAssetV1Schema.safeParse({ ...added, action: 'wordCompletion' }).success).toBe(false)
    expect(badgeAssetV1Schema.safeParse({ ...added, name: undefined }).success).toBe(false)
    expect(badgeAssetV1Schema.safeParse({ ...added, description: undefined }).success).toBe(false)
  })

  it('preserves the event outcome shape with dynamically registered medal IDs', () => {
    const fixture = generateClientApiFixtureDocument().fixtures.find(
      (entry) => entry.operationId === 'appendTrainingEvent' && entry.kind === 'success',
    )
    expect(fixture).toBeDefined()
    const reward = fixture?.body.reward as Record<string, unknown>
    const badgesGranted = ['badge_f4bdad72-0a13-4159-a22b-c89a01f0aac1']
    expect(trainingRewardV1Schema.parse({ ...reward, badgesGranted })).toEqual({
      ...reward,
      badgesGranted,
    })
  })

  it('ships the twelve default image pairs with names and descriptions in offline fixtures', () => {
    const fixtures = generateClientApiFixtureDocument()
    expect(fixtures.clientApiVersion).toBe(clientApiVersion)
    const overview = fixtures.fixtures.find(
      (entry) => entry.name === 'account-medals-eight-silver-four-gold',
    )
    const assets = overview?.body.badgeAssets as Array<Record<string, unknown>>
    expect(assets).toHaveLength(12)
    expect(assets.filter((asset) => asset.material === 'silver')).toHaveLength(8)
    expect(assets.filter((asset) => asset.material === 'gold')).toHaveLength(4)
    for (const asset of assets) {
      expect(asset.name).toEqual(expect.any(String))
      expect(asset.description).toEqual(expect.any(String))
      expect(badgeAssetV1Schema.safeParse(asset).success).toBe(true)
    }
  })
})
