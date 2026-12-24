import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for provider governance integration tests`)
  return value
}

const host = required('CONTEXTA_DATABASE_HOST')
const port = required('CONTEXTA_DATABASE_PORT')
const database = required('CONTEXTA_DATABASE_NAME')
const appRole = required('CONTEXTA_APP_ROLE')
const appPassword = required('CONTEXTA_APP_PASSWORD')

function connectionUrl(role: string, password: string) {
  const url = new URL('postgres://localhost')
  url.username = role
  url.password = password
  url.hostname = host
  url.port = port
  url.pathname = database
  url.searchParams.set('search_path', process.env.CONTEXTA_TEST_SCHEMA ?? 'public')
  return url.toString()
}

process.env.DATABASE_URL = connectionUrl(appRole, appPassword)
process.env.BETTER_AUTH_SECRET ??= 'provider-governance-integration-secret-32-chars'
process.env.PROVIDER_SECRET_ENCRYPTION_KEY ??= Buffer.alloc(32, 11).toString('base64')

const sql = postgres(connectionUrl(appRole, appPassword), { max: 4 })
let governance: typeof import('@/modules/content/generation/governance-service')
let schemeAgent: typeof import('@/modules/content/generation/scheme-agent-service')
let adminUserId = ''
const ids = {
  providers: [] as string[],
  models: [] as string[],
  prompts: [] as string[],
  routes: [] as string[],
  prices: [] as string[],
  providerCalls: [] as string[],
  conversations: [] as string[],
}
let previousTestRouteId: string | null = null
const integrationApiKey = 'provider-governance-integration-api-key'

function actor(role: 'admin' | 'publisher' | 'editor' = 'admin') {
  return { adminUserId, role, requestId: `req_provider_governance_${role}` }
}

beforeAll(async () => {
  ;[governance, schemeAgent] = await Promise.all([
    import('@/modules/content/generation/governance-service'),
    import('@/modules/content/generation/scheme-agent-service'),
  ])
  const [admin] = await sql<Array<{ id: string }>>`
    select id from admin_users where role = 'admin' order by created_at limit 1
  `
  if (!admin) throw new Error('The integration database requires an administrator')
  adminUserId = admin.id
})

afterAll(async () => {
  if (ids.conversations.length)
    await sql`delete from agent_conversation_turn_traces where conversation_id in ${sql(ids.conversations)}`
  if (ids.providerCalls.length)
    await sql`delete from generation_provider_calls where id in ${sql(ids.providerCalls)}`
  if (ids.routes.length)
    await sql`delete from generation_routing_policy_versions where id in ${sql(ids.routes)}`
  if (ids.prices.length)
    await sql`delete from generation_price_catalog_versions where id in ${sql(ids.prices)}`
  if (ids.prompts.length)
    await sql`delete from generation_prompt_bundle_versions where id in ${sql(ids.prompts)}`
  await sql`delete from generation_connection_checks where provider_version_id in ${sql(ids.providers)}`
  if (previousTestRouteId)
    await sql`update generation_routing_policy_versions set status = 'active' where id = ${previousTestRouteId}`
  if (ids.models.length)
    await sql`delete from generation_model_versions where id in ${sql(ids.models)}`
  if (ids.providers.length)
    await sql`delete from generation_provider_versions where id in ${sql(ids.providers)}`
  if (ids.conversations.length) {
    await sql`delete from agent_conversation_facts where conversation_id in ${sql(ids.conversations)}`
    await sql`delete from agent_messages where conversation_id in ${sql(ids.conversations)}`
    await sql`delete from agent_conversation_objectives where conversation_id in ${sql(ids.conversations)}`
    await sql`delete from agent_conversations where id in ${sql(ids.conversations)}`
  }
  await sql.end()
})

describe('provider governance PostgreSQL facts', () => {
  it('checks unsaved API and subscription connections without writing checks or audits', async () => {
    const countRecords = async () => {
      const [counts] = await sql`
        select (select count(*) from generation_provider_versions) as providers,
          (select count(*) from generation_connection_checks) as checks,
          (select count(*) from audit_logs) as audits
      `
      return counts
    }
    const before = await countRecords()
    const requests: Array<{ path: string; model?: string }> = []
    const api = await governance.checkDraftProviderConnection(
      {
        protocol: 'openai-responses',
        baseUrl: 'https://draft-model-service.invalid/v1/',
        apiKey: integrationApiKey,
        supplierModelIds: [],
      },
      actor(),
      {
        fetcher: async (input, init) => {
          const path = new URL(String(input)).pathname
          if (path.endsWith('/models')) {
            requests.push({ path })
            return Response.json({ data: [{ id: 'available-model' }] })
          }
          requests.push({ path, model: JSON.parse(String(init?.body)).model })
          return Response.json(
            { error: { message: `Only official clients ${integrationApiKey}` } },
            { status: 403 },
          )
        },
      },
    )
    expect(requests).toEqual([
      { path: '/v1/models' },
      { path: '/v1/responses', model: 'available-model' },
    ])
    expect(api).toMatchObject({ status: 'failed', errorCode: 'OFFICIAL_CLIENT_ONLY' })
    expect(JSON.stringify(api)).not.toContain(integrationApiKey)

    const subscription = {
      protocol: 'cli-bridge',
      subscriptionVendor: 'agy',
      baseUrl: 'http://127.0.0.1:3104',
      apiKey: integrationApiKey,
      supplierModelIds: [],
    }
    const bridgeRequests: string[] = []
    const fetcher: typeof fetch = async (input) => {
      const path = new URL(String(input)).pathname
      bridgeRequests.push(path)
      return path === '/health'
        ? Response.json({
            engine: 'agy',
            cliVersion: '1.5.31',
            authMode: 'cli-login',
            upstreamIdentity: 'test-account',
            readiness: 'ready',
          })
        : Response.json({ models: ['available-subscription-model'] })
    }
    await expect(
      governance.checkDraftProviderConnection(subscription, actor(), { fetcher }),
    ).resolves.toMatchObject({ status: 'passed', modelIds: ['available-subscription-model'] })
    await expect(
      governance.checkDraftProviderConnection(
        { ...subscription, subscriptionVendor: 'codex' },
        actor(),
        { fetcher },
      ),
    ).resolves.toMatchObject({ status: 'failed', errorCode: 'CLI_BRIDGE_VENDOR_MISMATCH' })
    expect(bridgeRequests).toEqual(['/health', '/v1/models', '/health'])
    expect(await countRecords()).toEqual(before)
  })

  it('creates one model service with multiple supplier model IDs', async () => {
    const suffix = Date.now().toString(36)
    const supplierModelIds = [`model-a-${suffix}`, `model-b-${suffix}`]
    const created = await governance.createModelService(
      {
        displayName: `Integration model service ${suffix}`,
        protocol: 'openai-compatible',
        baseUrl: 'https://model-service.invalid/v1/',
        apiKey: integrationApiKey,
        allowedEnvironments: ['test', 'staging'],
        supplierModelIds,
      },
      actor(),
    )
    ids.providers.push(created.provider.id)
    ids.models.push(...created.models.map((model) => model.id))

    expect(created.provider).toMatchObject({
      id: created.id,
      baseUrl: 'https://model-service.invalid/v1',
      allowedEnvironments: ['test', 'staging'],
      status: 'active',
    })
    expect(created.provider.encryptedApiKey).not.toContain(integrationApiKey)
    expect(created.provider.apiKeyHint).toBe('-key')
    expect(created.models.map((model) => model.supplierModelId)).toEqual(supplierModelIds)
    expect(created.models.every((model) => model.status === 'active')).toBe(true)
    expect(created.models.every((model) => model.providerVersionId === created.provider.id)).toBe(
      true,
    )
    const schemeTurnModels = await import('@/modules/content/generation/scheme-turn-model-service')
    await expect(
      schemeTurnModels.listSelectableSchemeTurnModels('test', actor('publisher')),
    ).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ modelVersionId: created.models[0]?.id })]),
    )

    const discovered = await governance.discoverProviderModels(
      { source: 'provider', providerVersionId: created.provider.id },
      actor(),
      {
        secretDecryptor: () => 'server-only-secret',
        fetcher: async () =>
          Response.json({
            data: [
              { id: supplierModelIds[0] },
              { id: `model-new-${suffix}`, display_name: 'New integration model' },
            ],
          }),
      },
    )
    expect(discovered.models).toEqual([
      { id: supplierModelIds[0], displayName: null, registered: true },
      { id: `model-new-${suffix}`, displayName: 'New integration model', registered: false },
    ])

    const base = {
      providerVersionId: created.provider.id,
      displayName: `Integration model service ${suffix}`,
      protocol: 'openai-compatible',
      baseUrl: 'https://model-service.invalid/v1/',
      allowedEnvironments: ['test', 'staging'],
      addSupplierModelIds: [],
      removeModelVersionIds: [],
    }
    const added = await governance.updateModelService(
      { ...base, addSupplierModelIds: [`model-c-${suffix}`, `model-d-${suffix}`] },
      actor(),
    )
    // Additions alone keep the provider version.
    expect(added.id).toBe(created.provider.id)
    const addedModels = await sql<Array<{ id: string; status: string }>>`
      select id, status from generation_model_versions
      where provider_version_id = ${created.provider.id}
        and supplier_model_id in ${sql([`model-c-${suffix}`, `model-d-${suffix}`])}
    `
    ids.models.push(...addedModels.map((model) => model.id))
    expect(addedModels).toHaveLength(2)
    expect(addedModels.every((model) => model.status === 'active')).toBe(true)

    await expect(
      governance.updateModelService(
        { ...base, addSupplierModelIds: [supplierModelIds[0]] },
        actor(),
      ),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      fieldErrors: { supplierModelIds: [`已存在：${supplierModelIds[0]}`] },
    })

    const replacementApiKey = 'replacement-provider-api-key'
    const rekeyed = await governance.updateModelService(
      { ...base, apiKey: replacementApiKey },
      actor(),
    )
    ids.providers.push(rekeyed.id)
    const [storedProvider] = await sql<
      Array<{ encryptedApiKey: string; apiKeyHint: string; validationStatus: string }>
    >`
      select
        encrypted_api_key as "encryptedApiKey",
        api_key_hint as "apiKeyHint",
        validation_status as "validationStatus"
      from generation_provider_versions
      where id = ${rekeyed.id}
    `
    expect(storedProvider?.encryptedApiKey).not.toContain(replacementApiKey)
    expect(storedProvider).toMatchObject({ apiKeyHint: '-key', validationStatus: 'stale' })

    const updated = await governance.updateModelService(
      {
        ...base,
        providerVersionId: rekeyed.id,
        displayName: `Updated model service ${suffix}`,
        protocol: 'openai-responses',
        baseUrl: 'https://updated-model-service.invalid/v1/',
        allowedEnvironments: ['production'],
      },
      actor(),
    )
    ids.providers.push(updated.id)
    const [updatedProvider] = await sql<Array<Record<string, unknown>>>`
      select code, version, status, validation_status as "validationStatus",
        display_name as "displayName", protocol, base_url as "baseUrl",
        allowed_environments as "allowedEnvironments"
      from generation_provider_versions where id = ${updated.id}
    `
    const updatedModels = await sql<
      Array<{ id: string; supplierModelId: string; allowedEnvironments: string[] }>
    >`
      select id, supplier_model_id as "supplierModelId", allowed_environments as "allowedEnvironments"
      from generation_model_versions where provider_version_id in ${sql([rekeyed.id, updated.id])}
    `
    ids.models.push(...updatedModels.map((model) => model.id))
    expect(updatedProvider).toMatchObject({
      code: created.provider.code,
      version: 3,
      status: 'active',
      validationStatus: 'stale',
      displayName: `Updated model service ${suffix}`,
      protocol: 'openai-responses',
      baseUrl: 'https://updated-model-service.invalid/v1',
      allowedEnvironments: ['production'],
    })
    const currentModels = await sql<
      Array<{ supplierModelId: string; allowedEnvironments: string[] }>
    >`
        select supplier_model_id as "supplierModelId", allowed_environments as "allowedEnvironments"
        from generation_model_versions where provider_version_id = ${updated.id}
      `
    expect(currentModels.map((model) => model.supplierModelId).sort()).toEqual(
      [...supplierModelIds, `model-c-${suffix}`, `model-d-${suffix}`].sort(),
    )
    expect(currentModels.every((model) => model.allowedEnvironments[0] === 'production')).toBe(true)
    // An earlier version is frozen: it cannot be edited any more.
    await expect(
      governance.updateModelService(
        { ...base, apiKey: 'must-not-rewrite-frozen-version' },
        actor(),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })

    await governance.updateProviderAvailability(
      { providerVersionId: updated.id, enabled: false },
      actor(),
    )
    const [disabledProvider] = await sql<Array<{ status: string }>>`
      select status from generation_provider_versions where id = ${updated.id}
    `
    expect(disabledProvider?.status).toBe('inactive')
    await governance.updateProviderAvailability(
      { providerVersionId: updated.id, enabled: true },
      actor(),
    )

    await governance.archiveProvider({ providerVersionId: updated.id }, actor())
    const archivedView = await governance.getProviderGovernanceWorkbench(
      { environment: 'production' },
      actor(),
    )
    expect(archivedView.providers.some((provider) => provider.code === created.provider.code)).toBe(
      false,
    )
    const retainedVersions = await sql<
      Array<{ id: string; status: string; archivedAt: Date | null; encryptedApiKey: string }>
    >`
      select
        id,
        status,
        archived_at as "archivedAt",
        encrypted_api_key as "encryptedApiKey"
      from generation_provider_versions
      where code = ${created.provider.code}
      order by version
    `
    // The original, the new key and the new connection: each kept, the last one archived.
    expect(retainedVersions.map((version) => version.id)).toEqual([
      created.provider.id,
      rekeyed.id,
      updated.id,
    ])
    expect(retainedVersions.every((version) => version.status === 'inactive')).toBe(true)
    expect(retainedVersions.every((version) => version.encryptedApiKey)).toBe(true)
    expect(retainedVersions[2]?.archivedAt).toBeInstanceOf(Date)
  })

  it("turns one model's thinking off in a new catalog version and freezes it into selections", async () => {
    const suffix = `thinking-${Date.now().toString(36)}`
    const created = await governance.createModelService(
      {
        displayName: `Integration thinking ${suffix}`,
        protocol: 'openai-compatible',
        baseUrl: 'https://model-service.invalid/v1/',
        apiKey: integrationApiKey,
        allowedEnvironments: ['local', 'test'],
        supplierModelIds: [`reasoner-${suffix}`, `plain-${suffix}`],
      },
      actor(),
    )
    ids.providers.push(created.provider.id)
    ids.models.push(...created.models.map((model) => model.id))
    const [reasoner, plain] = created.models
    if (!reasoner || !plain) throw new Error('Missing created models')
    expect(created.models.every((model) => model.thinkingMode === 'default')).toBe(true)
    // A connection check would mark the service usable; the thinking change keeps that result.
    await sql`update generation_provider_versions set validation_status = 'passed'
      where id = ${created.provider.id}`

    await expect(
      governance.updateProviderModelThinking(
        {
          providerVersionId: created.provider.id,
          modelVersionId: reasoner.id,
          thinkingMode: 'disabled',
        },
        actor('editor'),
      ),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
    const updated = await governance.updateProviderModelThinking(
      {
        providerVersionId: created.provider.id,
        modelVersionId: reasoner.id,
        thinkingMode: 'disabled',
      },
      actor(),
    )
    ids.providers.push(updated.provider.id)
    ids.models.push(...updated.models.map((model) => model.id))

    const next = new Map(updated.models.map((model) => [model.supplierModelId, model]))
    expect(next.get(reasoner.supplierModelId)).toMatchObject({
      thinkingMode: 'disabled',
      status: 'active',
      validationStatus: reasoner.validationStatus,
    })
    expect(next.get(plain.supplierModelId)?.thinkingMode).toBe('default')
    expect(updated.provider.validationStatus).toBe('passed')
    const [previous] = await sql<Array<{ status: string; thinking_mode: string }>>`
      select status, thinking_mode from generation_model_versions where id = ${reasoner.id}`
    expect(previous).toEqual({ status: 'inactive', thinking_mode: 'default' })

    const models = await import('@/modules/content/generation/execution-model-service')
    const reasonerSelection = await models.resolveExplicitContentModelSelection(
      next.get(reasoner.supplierModelId)?.id,
    )
    expect(reasonerSelection.thinking).toBe('disabled')
    const plainSelection = await models.resolveExplicitContentModelSelection(
      next.get(plain.supplierModelId)?.id,
    )
    expect(plainSelection).not.toHaveProperty('thinking')
    const raised = await governance.updateProviderModelThinking(
      {
        providerVersionId: updated.provider.id,
        modelVersionId: next.get(plain.supplierModelId)?.id,
        thinkingMode: 'high',
      },
      actor(),
    )
    ids.providers.push(raised.provider.id)
    ids.models.push(...raised.models.map((model) => model.id))
    const raisedPlain = raised.models.find((m) => m.supplierModelId === plain.supplierModelId)
    expect((await models.resolveExplicitContentModelSelection(raisedPlain?.id)).thinking).toBe(
      'high',
    )
    const audits = await sql`select metadata from audit_logs
      where action = 'generation.model.thinking_updated' and target_id = ${reasoner.id}`
    expect(audits).toHaveLength(1)
  })

  it('saves the model checklist as one change and checks the connection with the model list and one call', async () => {
    const suffix = `${Date.now().toString(36)}c`
    const created = await governance.createModelService(
      {
        displayName: `Checklist model service ${suffix}`,
        protocol: 'openai-compatible',
        baseUrl: 'https://model-checklist.invalid/v1/',
        apiKey: integrationApiKey,
        allowedEnvironments: ['test'],
        supplierModelIds: [`keep-${suffix}`, `drop-${suffix}`],
      },
      actor(),
    )
    ids.providers.push(created.provider.id)
    ids.models.push(...created.models.map((model) => model.id))
    const dropped = created.models.find((model) => model.supplierModelId === `drop-${suffix}`)
    if (!dropped) throw new Error('The checklist fixture requires a model to remove')

    const unchanged = {
      providerVersionId: created.provider.id,
      displayName: `Checklist model service ${suffix}`,
      protocol: 'openai-compatible',
      baseUrl: 'https://model-checklist.invalid/v1/',
      allowedEnvironments: ['test'],
      addSupplierModelIds: [],
      removeModelVersionIds: [],
    }
    await expect(governance.updateModelService(unchanged, actor())).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    })

    const requestId = `req_model_checklist_${suffix}`
    const synced = await governance.updateModelService(
      {
        ...unchanged,
        addSupplierModelIds: [`new-${suffix}`],
        removeModelVersionIds: [dropped.id],
      },
      { ...actor(), requestId },
    )
    ids.providers.push(synced.id)
    // A removal copies the provider into a new version, as a single removal does.
    expect(synced.id).not.toBe(created.provider.id)
    const current = await sql<Array<{ id: string; supplierModelId: string; status: string }>>`
      select id, supplier_model_id as "supplierModelId", status
      from generation_model_versions
      where provider_version_id = ${synced.id}
      order by supplier_model_id
    `
    ids.models.push(...current.map((model) => model.id))
    expect(current.map((model) => model.supplierModelId).sort()).toEqual(
      [`keep-${suffix}`, `new-${suffix}`].sort(),
    )
    expect(current.every((model) => model.status === 'active')).toBe(true)
    const [droppedRow] = await sql<Array<{ id: string }>>`
      select id from generation_model_versions where id = ${dropped.id}
    `
    expect(droppedRow?.id).toBe(dropped.id)

    const audits = await sql<
      Array<{ action: string; requestId: string | null; metadata: Record<string, unknown> }>
    >`
      select action, request_id as "requestId", metadata
      from audit_logs
      where request_id = ${requestId}
      order by created_at
    `
    const summary = audits.filter((audit) => audit.action === 'generation.provider_models.synced')
    expect(summary).toHaveLength(1)
    expect(summary[0]?.metadata).toMatchObject({
      previousProviderVersionId: created.provider.id,
      added: [`new-${suffix}`],
      removed: [`drop-${suffix}`],
    })
    const governanceAudit = await import('@/modules/content/generation/governance-audit')
    expect(
      governanceAudit.collapseModelRemovalChanges(audits).map((audit) => audit.action),
    ).toEqual(['generation.provider_models.synced'])

    const requests: Array<{ url: string; method: string | undefined; body: unknown }> = []
    const checkWith = (respond: (url: string) => Response) =>
      governance.checkProviderConnection(
        { providerVersionId: synced.id, environment: 'test' },
        actor(),
        {
          secretDecryptor: () => 'server-only-secret',
          fetcher: async (url: string | URL | Request, init?: RequestInit) => {
            requests.push({ url: String(url), method: init?.method, body: init?.body })
            return respond(String(url))
          },
        },
      )
    const chatAnswer = () =>
      Response.json({
        id: 'chatcmpl-check',
        object: 'chat.completion',
        created: 1,
        model: `keep-${suffix}`,
        choices: [
          { index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'length' },
        ],
        usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
      })

    await expect(
      checkWith((url) =>
        url.endsWith('/models')
          ? Response.json({ data: [{ id: `keep-${suffix}` }] })
          : chatAnswer(),
      ),
    ).resolves.toMatchObject({ status: 'passed', modelVersionId: null, errorCode: null })
    // The model list, then one minimal call with the registered model the list names.
    expect(requests.map(({ url, method }) => ({ url, method }))).toEqual([
      { url: 'https://model-checklist.invalid/v1/models', method: 'GET' },
      { url: 'https://model-checklist.invalid/v1/chat/completions', method: 'POST' },
    ])
    expect(JSON.parse(String(requests[1]?.body))).toMatchObject({
      model: `keep-${suffix}`,
      max_tokens: 1,
    })
    const listedView = await governance.getProviderGovernanceWorkbench(
      { environment: 'test' },
      actor(),
    )
    const listing = Object.fromEntries(
      listedView.models
        .filter((model) => model.providerVersionId === synced.id)
        .map((model) => [model.supplierModelId, model.availability]),
    )
    expect(listing[`keep-${suffix}`]).toEqual({ status: 'available' })
    expect(listing[`new-${suffix}`]).toEqual({ status: 'unlisted' })

    await expect(checkWith(() => new Response(null, { status: 401 }))).resolves.toMatchObject({
      status: 'failed',
      errorCode: 'KEY_INVALID',
    })
    const [rejected] = await sql<Array<{ validationStatus: string }>>`
      select validation_status as "validationStatus"
      from generation_provider_versions where id = ${synced.id}
    `
    expect(rejected?.validationStatus).toBe('failed')

    requests.length = 0
    await expect(checkWith(() => new Response(null, { status: 404 }))).resolves.toMatchObject({
      status: 'passed',
      errorCode: 'KEY_UNVERIFIED',
    })
    // Without a readable model list the check sends no real call.
    expect(requests.every((request) => request.method === 'GET')).toBe(true)
    const unverifiedView = await governance.getProviderGovernanceWorkbench(
      { environment: 'test' },
      actor(),
    )
    const provider = unverifiedView.providers.find((item) => item.id === synced.id)
    expect(provider).toMatchObject({
      validationStatus: 'passed',
      latestConnection: { status: 'passed', errorCode: 'KEY_UNVERIFIED' },
    })
  })

  it('saves the edit drawer in one transaction, keeping the stored key when left empty', async () => {
    const suffix = `${Date.now().toString(36)}e`
    const created = await governance.createModelService(
      {
        displayName: `Edited model service ${suffix}`,
        protocol: 'openai-compatible',
        baseUrl: 'https://model-edit.invalid/v1/',
        apiKey: integrationApiKey,
        allowedEnvironments: ['test'],
        supplierModelIds: [`keep-${suffix}`, `drop-${suffix}`],
      },
      actor(),
    )
    ids.providers.push(created.provider.id)
    ids.models.push(...created.models.map((model) => model.id))
    const dropped = created.models.find((model) => model.supplierModelId === `drop-${suffix}`)
    if (!dropped) throw new Error('The edit fixture requires a model to remove')

    const edit = {
      providerVersionId: created.provider.id,
      displayName: `Edited model service ${suffix}`,
      protocol: 'openai-compatible',
      baseUrl: 'https://model-edit.invalid/v1/',
      allowedEnvironments: ['test'],
      addSupplierModelIds: [],
      removeModelVersionIds: [],
    }
    await expect(governance.updateModelService(edit, actor())).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    })
    await expect(
      governance.updateModelService({ ...edit, protocol: 'cli-bridge' }, actor()),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })

    // The concurrency limit changes in place, so frozen model references stay current.
    expect(created.provider.maxConcurrentCalls).toBe(4)
    const limited = await governance.updateModelService({ ...edit, maxConcurrentCalls: 2 }, actor())
    expect(limited.id).toBe(created.provider.id)
    const [limit] = await sql`
      select max_concurrent_calls, validation_status from generation_provider_versions
      where id = ${created.provider.id}`
    expect(limit).toEqual({ max_concurrent_calls: 2, validation_status: 'passed' })
    await expect(
      governance.updateModelService({ ...edit, maxConcurrentCalls: 2 }, actor()),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })

    // Removing a model appends a version on the same connection, which keeps the last check.
    const kept = created.models.find((model) => model.supplierModelId === `keep-${suffix}`)
    if (!kept) throw new Error('The edit fixture requires a model to keep')
    const checkedAt = new Date(Date.now() + 1000)
    await sql`
      insert into generation_connection_checks
        (provider_version_id, model_version_id, environment, status, latency_ms, checked_by_admin_user_id, checked_at)
      values
        (${created.provider.id}, null, 'test', 'passed', 10, ${actor().adminUserId}, ${checkedAt}),
        (${created.provider.id}, ${kept.id}, 'test', 'passed', 10, ${actor().adminUserId}, ${checkedAt})
    `
    const trimmed = await governance.updateModelService(
      { ...edit, removeModelVersionIds: [dropped.id] },
      actor(),
    )
    ids.providers.push(trimmed.id)
    const [carried] = await sql`
      select max_concurrent_calls from generation_provider_versions where id = ${trimmed.id}`
    expect(carried?.max_concurrent_calls).toBe(2)
    const trimmedView = await governance.getProviderGovernanceWorkbench(
      { environment: 'test', skipCalls: true },
      actor(),
    )
    expect(
      trimmedView.providers.find((provider) => provider.id === trimmed.id)?.latestConnection,
    ).toMatchObject({ status: 'passed', checkedAt: checkedAt.toISOString() })
    const trimmedModel = trimmedView.models.find(
      (model) =>
        model.providerVersionId === trimmed.id && model.supplierModelId === `keep-${suffix}`,
    )
    ids.models.push(
      ...trimmedView.models
        .filter((model) => model.providerVersionId === trimmed.id)
        .map((model) => model.id),
    )
    expect(trimmedModel?.availability).toEqual({ status: 'available' })

    const updated = await governance.updateModelService(
      {
        ...edit,
        providerVersionId: trimmed.id,
        protocol: 'openai-responses',
        baseUrl: 'https://model-edit-moved.invalid/v1/',
        allowedEnvironments: ['test', 'staging'],
        addSupplierModelIds: [`new-${suffix}`],
      },
      actor(),
    )
    ids.providers.push(updated.id)
    // A new address means the earlier check no longer says anything about this connection.
    const movedView = await governance.getProviderGovernanceWorkbench(
      { environment: 'test', skipCalls: true },
      actor(),
    )
    expect(
      movedView.providers.find((provider) => provider.id === updated.id)?.latestConnection,
    ).toBeNull()
    const [provider] = await sql<
      Array<{
        protocol: string
        baseUrl: string
        environments: string[]
        key: string
        validation: string
      }>
    >`
      select protocol, base_url as "baseUrl", allowed_environments as environments,
        encrypted_api_key as key, validation_status as validation
      from generation_provider_versions where id = ${updated.id}
    `
    expect(provider).toMatchObject({
      protocol: 'openai-responses',
      baseUrl: 'https://model-edit-moved.invalid/v1',
      environments: ['test', 'staging'],
      validation: 'stale',
    })
    // An empty key field keeps the stored key.
    const [previous] = await sql<Array<{ key: string }>>`
      select encrypted_api_key as key from generation_provider_versions where id = ${created.provider.id}
    `
    expect(provider?.key).toBe(previous?.key)
    const models = await sql<
      Array<{ id: string; supplierModelId: string; environments: string[] }>
    >`
      select id, supplier_model_id as "supplierModelId", allowed_environments as environments
      from generation_model_versions where provider_version_id = ${updated.id}
      order by supplier_model_id
    `
    ids.models.push(...models.map((model) => model.id))
    expect(models.map((model) => model.supplierModelId)).toEqual([
      `keep-${suffix}`,
      `new-${suffix}`,
    ])
    expect(models.every((model) => model.environments.includes('staging'))).toBe(true)
  })

  it('fails the check when the model list works but the minimal call is refused', async () => {
    const suffix = `${Date.now().toString(36)}r`
    const environment = (process.env.APP_ENV ?? 'local') as 'local' | 'test'
    const created = await governance.createModelService(
      {
        displayName: `Client-only relay ${suffix}`,
        protocol: 'openai-responses',
        baseUrl: 'https://client-only-relay.invalid/v1',
        apiKey: integrationApiKey,
        allowedEnvironments: [environment],
        supplierModelIds: [`relay-${suffix}`],
      },
      actor(),
    )
    ids.providers.push(created.provider.id)
    ids.models.push(...created.models.map((model) => model.id))
    const modelVersionId = created.models[0]?.id
    const executionModels = await import('@/modules/content/generation/execution-model-service')
    const selectable = async () =>
      (await executionModels.listSelectableContentModels(actor())).some(
        (model) => model.modelVersionId === modelVersionId,
      )
    expect(await selectable()).toBe(true)

    const calls: string[] = []
    const checkWith = (answer: () => Response) =>
      governance.checkProviderConnection(
        { providerVersionId: created.provider.id, environment },
        actor(),
        {
          secretDecryptor: () => 'server-only-secret',
          fetcher: async (url: string | URL | Request) => {
            calls.push(String(url))
            return String(url).endsWith('/models')
              ? Response.json({ data: [{ id: `relay-${suffix}` }] })
              : answer()
          },
        },
      )
    const providerState = async () => {
      const [row] = await sql<
        Array<{ status: string; validationStatus: string; archivedAt: Date | null }>
      >`
        select status, validation_status as "validationStatus", archived_at as "archivedAt"
        from generation_provider_versions where id = ${created.provider.id}
      `
      return row
    }

    await expect(
      checkWith(
        () =>
          new Response(
            JSON.stringify({
              error: { message: 'This account only allows Codex official clients' },
            }),
            { status: 403, headers: { 'content-type': 'application/json' } },
          ),
      ),
    ).resolves.toMatchObject({
      status: 'failed',
      modelVersionId: null,
      errorCode: 'OFFICIAL_CLIENT_ONLY',
      errorMessage: expect.stringContaining('订阅'),
    })
    expect(calls).toEqual([
      'https://client-only-relay.invalid/v1/models',
      'https://client-only-relay.invalid/v1/responses',
    ])
    // Not validated, not selectable, and still the operator's to keep or remove.
    expect(await providerState()).toEqual({
      status: 'active',
      validationStatus: 'failed',
      archivedAt: null,
    })
    expect(await selectable()).toBe(false)
    const failedView = await governance.getProviderGovernanceWorkbench(
      { environment, skipCalls: true },
      actor(),
    )
    expect(
      failedView.models
        .filter((model) => model.providerVersionId === created.provider.id)
        .map((model) => model.availability),
    ).toEqual([{ status: 'unavailable', reason: '该服务仅限官方客户端，请选择订阅接入' }])
    const [audit] = await sql<Array<{ metadata: Record<string, unknown> }>>`
      select metadata from audit_logs
      where action = 'generation.provider_connection.checked' and target_id = ${created.provider.id}
      order by created_at desc limit 1
    `
    expect(audit?.metadata).toMatchObject({
      result: 'failed',
      errorCode: 'OFFICIAL_CLIENT_ONLY',
      minimalCall: { supplierModelId: `relay-${suffix}`, outcome: 'unauthorized', httpStatus: 403 },
    })

    await expect(
      checkWith(() => new Response('{"error":{"message":"invalid key"}}', { status: 401 })),
    ).resolves.toMatchObject({ status: 'failed', errorCode: 'KEY_INVALID' })

    // Other failures of the minimal call do not decide the check.
    await expect(
      checkWith(() => new Response('{"error":{"message":"busy"}}', { status: 429 })),
    ).resolves.toMatchObject({ status: 'passed', errorCode: null })
    expect(await providerState()).toMatchObject({ validationStatus: 'passed' })
    expect(await selectable()).toBe(true)
  })

  it('checks and registers CLI Bridge models for content generation only', async () => {
    const environment = (process.env.APP_ENV ?? 'local') as 'local' | 'test'
    const health = {
      engine: 'codex',
      cliVersion: 'codex-cli 0.177.4',
      authMode: 'api-key',
      upstreamIdentity: 'relay.example',
      readiness: 'ready',
    }
    const observed: string[] = []
    const fetcher: typeof fetch = async (url, init) => {
      expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${integrationApiKey}`)
      observed.push(new URL(String(url)).pathname)
      return String(url).endsWith('/health')
        ? Response.json(health)
        : Response.json({ models: ['bridge-model'] })
    }
    const connection = {
      protocol: 'cli-bridge',
      subscriptionVendor: 'codex',
      baseUrl: 'http://127.0.0.1:3103',
      apiKey: integrationApiKey,
    }
    await expect(
      governance.discoverProviderModels({ source: 'connection', ...connection }, actor(), {
        fetcher,
      }),
    ).resolves.toEqual({
      models: [{ id: 'bridge-model', displayName: null, registered: false }],
    })
    await expect(
      governance.createModelService(
        {
          ...connection,
          baseUrl: 'https://example.com',
          displayName: 'Codex Team',
          allowedEnvironments: [environment],
          supplierModelIds: ['bridge-model'],
        },
        actor(),
        { fetcher },
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    const created = await governance.createModelService(
      {
        ...connection,
        displayName: 'Codex Team',
        allowedEnvironments: [environment],
        supplierModelIds: ['bridge-model'],
      },
      actor(),
      { fetcher },
    )
    expect(created.provider.maxConcurrentCalls).toBe(1)
    ids.providers.push(created.provider.id)
    ids.models.push(...created.models.map((model) => model.id))
    expect(created.provider).toMatchObject({
      displayName: 'Codex Team',
      validationSummary: { subscriptionVendor: 'codex' },
    })
    expect(created.provider.capabilities).toMatchObject({
      operations: ['content_generation'],
      toolCalling: false,
      streaming: false,
    })
    const modelId = created.models[0]?.id
    const { listSelectableContentModels } = await import(
      '@/modules/content/generation/execution-model-service'
    )
    const { listSelectableSchemeTurnModels } = await import(
      '@/modules/content/generation/scheme-turn-model-service'
    )
    expect(
      (await listSelectableContentModels(actor())).find(
        (model) => model.modelVersionId === modelId,
      ),
    ).toMatchObject({ subscriptionVendor: 'codex', providerDisplayName: 'Codex Team' })
    expect(
      (await listSelectableSchemeTurnModels(environment, actor())).some(
        (model) => model.modelVersionId === modelId,
      ),
    ).toBe(false)

    const input = { providerVersionId: created.provider.id, environment }
    await expect(
      governance.checkProviderConnection(input, actor(), { fetcher }),
    ).resolves.toMatchObject({ status: 'passed' })
    expect(observed).toEqual([
      '/health',
      '/v1/models',
      '/health',
      '/v1/models',
      '/health',
      '/v1/models',
    ])
    const workbench = await governance.getProviderGovernanceWorkbench(
      { environment, skipCalls: true },
      actor(),
    )
    expect(
      workbench.providers.find((provider) => provider.id === created.id)?.bridgeMetadata,
    ).toMatchObject({ engine: 'codex', upstreamIdentity: 'relay.example' })
    // A Bridge built before thinking levels does not list any, so a level cannot be saved on it.
    const setThinking = (thinkingMode: string, thinkingLevels?: string[]) =>
      governance.updateProviderModelThinking(
        { providerVersionId: created.id, modelVersionId: modelId, thinkingMode },
        actor(),
        {
          fetcher: async (url) =>
            String(url).endsWith('/health')
              ? Response.json({ ...health, ...(thinkingLevels ? { thinkingLevels } : {}) })
              : Response.json({ models: ['bridge-model'] }),
        },
      )
    await expect(setThinking('high')).rejects.toThrow('当前订阅服务版本不支持思考等级')
    await expect(setThinking('disabled', ['low', 'medium', 'high'])).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    })
    const wrongEngine: typeof fetch = async () => Response.json({ ...health, engine: 'agy' })
    await expect(
      governance.checkProviderConnection(input, actor(), { fetcher: wrongEngine }),
    ).resolves.toMatchObject({
      status: 'failed',
      errorCode: 'CLI_BRIDGE_VENDOR_MISMATCH',
      errorMessage: expect.stringContaining('此地址连接的是 Antigravity'),
    })
    await expect(
      governance.createModelService(
        {
          ...connection,
          subscriptionVendor: 'agy',
          displayName: 'Antigravity',
          allowedEnvironments: [environment],
          supplierModelIds: ['bridge-model'],
        },
        actor(),
        { fetcher },
      ),
    ).rejects.toThrow(/此地址连接的是 Codex/u)
    const failedWorkbench = await governance.getProviderGovernanceWorkbench(
      { environment, skipCalls: true },
      actor(),
    )
    expect(failedWorkbench.providers.find((provider) => provider.id === created.id)).toMatchObject({
      subscriptionVendor: 'codex',
    })
    const edit = {
      providerVersionId: created.id,
      protocol: 'cli-bridge',
      displayName: 'Codex Workspace',
      baseUrl: connection.baseUrl,
      allowedEnvironments: [environment],
      addSupplierModelIds: [],
      removeModelVersionIds: [],
    }
    // A new token is checked against the Bridge, which must still be the same vendor.
    await expect(
      governance.updateModelService({ ...edit, apiKey: 'other-token' }, actor(), {
        fetcher: wrongEngine,
      }),
    ).rejects.toThrow(/此地址连接的是 Antigravity/u)
    await expect(
      governance.checkProviderConnection(input, actor(), {
        fetcher: async () =>
          Response.json({ ...health, readiness: 'not_logged_in' }, { status: 503 }),
      }),
    ).resolves.toMatchObject({ status: 'failed', errorCode: 'CLI_BRIDGE_NOT_LOGGED_IN' })
    expect(
      (await listSelectableContentModels(actor())).some(
        (model) => model.modelVersionId === modelId,
      ),
    ).toBe(false)

    const antigravity = await governance.createModelService(
      {
        ...connection,
        subscriptionVendor: 'agy',
        displayName: 'Antigravity',
        baseUrl: 'http://127.0.0.1:3104',
        allowedEnvironments: [environment],
        supplierModelIds: ['agy-model'],
      },
      actor(),
      {
        fetcher: async (url) =>
          String(url).endsWith('/health')
            ? Response.json({ ...health, engine: 'agy' })
            : Response.json({ models: ['agy-model'] }),
      },
    )
    ids.providers.push(antigravity.id)
    ids.models.push(...antigravity.models.map((model) => model.id))
    const replacementToken = 'replacement-test-token'
    const updated = await governance.updateModelService(
      { ...edit, apiKey: replacementToken },
      actor(),
      {
        fetcher: async (url, init) => {
          expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${replacementToken}`)
          return String(url).endsWith('/health')
            ? Response.json(health)
            : Response.json({ models: ['bridge-model'] })
        },
      },
    )
    ids.providers.push(updated.id)
    const [updatedProvider] = await sql<Array<Record<string, unknown>>>`
      select display_name as "displayName", api_key_hint as "apiKeyHint",
        validation_summary as "validationSummary"
      from generation_provider_versions where id = ${updated.id}
    `
    ids.models.push(
      ...(
        await sql<Array<{ id: string }>>`
          select id from generation_model_versions where provider_version_id = ${updated.id}
        `
      ).map((model) => model.id),
    )
    expect(updatedProvider).toMatchObject({
      displayName: 'Codex Workspace',
      apiKeyHint: 'oken',
      validationSummary: { subscriptionVendor: 'codex' },
    })
    const updatedWorkbench = await governance.getProviderGovernanceWorkbench(
      { environment, skipCalls: true },
      actor(),
    )
    expect(updatedWorkbench.providers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ displayName: 'Codex Workspace', subscriptionVendor: 'codex' }),
        expect.objectContaining({ displayName: 'Antigravity', subscriptionVendor: 'agy' }),
      ]),
    )
  })

  it('builds an immutable governed route and enforces Service RBAC', async () => {
    const suffix = Date.now().toString(36)
    const provider = await governance.createProviderVersion(
      {
        code: `mock-${suffix}`,
        displayName: 'Governance integration provider',
        protocol: 'mock',
        baseUrl: 'https://mock-provider.invalid/v1',
        allowedEnvironments: ['test'],
        capabilities: {
          structuredOutput: true,
          toolCalling: true,
          streaming: true,
          cacheTokenCategories: true,
          operations: ['scheme_chat'],
        },
        apiKey: integrationApiKey,
      },
      actor(),
    )
    ids.providers.push(provider.id)
    await expect(
      governance.validateGovernanceVersion({ kind: 'provider', id: provider.id }, actor()),
    ).resolves.toMatchObject({ status: 'passed' })
    await governance.activateGovernanceVersion({ kind: 'provider', id: provider.id }, actor())

    const model = await governance.createModelVersion(
      {
        providerVersionId: provider.id,
        modelCode: `model-${suffix}`,
        supplierModelId: `supplier-model-${suffix}`,
        displayName: 'Governance integration model',
        contextWindowTokens: 32_000,
        maxOutputTokens: 4_096,
        capabilities: {
          structuredOutput: true,
          toolCalling: true,
          streaming: true,
          cacheReadTokens: true,
          cacheWriteTokens: true,
        },
        allowedOperations: ['scheme_chat'],
        allowedEnvironments: ['test'],
      },
      actor(),
    )
    ids.models.push(model.id)
    await governance.validateGovernanceVersion({ kind: 'model', id: model.id }, actor())
    await governance.activateGovernanceVersion({ kind: 'model', id: model.id }, actor())

    const price = await governance.createPriceCatalogVersion(
      {
        code: `price-${suffix}`,
        providerVersionId: provider.id,
        modelVersionId: model.id,
        currency: 'CNY',
        unitTokens: 1_000_000,
        inputCostMicros: 1_000_000,
        outputCostMicros: 2_000_000,
        cacheReadCostMicros: 100_000,
        cacheWriteCostMicros: 200_000,
        effectiveAt: new Date(),
        source: 'Contexta integration fixture',
      },
      actor(),
    )
    ids.prices.push(price.id)
    await governance.validateGovernanceVersion({ kind: 'price', id: price.id }, actor())
    await governance.activateGovernanceVersion({ kind: 'price', id: price.id }, actor())

    const check = await governance.checkProviderConnection(
      { providerVersionId: provider.id, environment: 'test' },
      actor(),
      { secretDecryptor: () => 'server-only-secret' },
    )
    expect(check).toMatchObject({ status: 'passed' })

    const prompt = await governance.createPromptBundleVersion(
      {
        code: `prompt-${suffix}`,
        operation: 'scheme_chat',
        taskPromptTemplate:
          '允许把雅思、托福作为原创学习场景。message={{message}} conversation={{conversation}} pending={{pendingClarification}}',
        repairPromptTemplate: 'candidate={{candidate}} errors={{errors}}',
        variableAllowlist: ['message', 'conversation', 'pendingClarification'],
        repairVariableAllowlist: ['candidate', 'errors'],
        inputSchemaVersion: 'scheme-agent-input.v1',
        outputSchemaVersion: 'scheme-agent-analysis.v1',
        maxRepairAttempts: 1,
      },
      actor(),
    )
    ids.prompts.push(prompt.id)
    await governance.validateGovernanceVersion({ kind: 'prompt', id: prompt.id }, actor())
    await expect(
      governance.runGovernanceFixedEvaluation({ kind: 'prompt', id: prompt.id }, actor()),
    ).resolves.toMatchObject({
      status: 'passed',
      providerVersionId: expect.any(String),
      modelVersionId: expect.any(String),
    })
    await governance.activateGovernanceVersion({ kind: 'prompt', id: prompt.id }, actor())

    const route = await governance.createRoutingPolicyVersion(
      {
        code: `route-${suffix}`,
        environment: 'test',
        operation: 'scheme_chat',
        primaryProviderVersionId: provider.id,
        primaryModelVersionId: model.id,
        promptBundleVersionId: prompt.id,
        temperatureBasisPoints: 2000,
        timeoutMs: 30_000,
        maxOutputTokens: 4_096,
        maxRequests: 3,
        candidates: [],
      },
      actor(),
    )
    ids.routes.push(route.id)
    const [previousRoute] = await sql<Array<{ id: string }>>`
      select id from generation_routing_policy_versions
      where environment = 'test' and operation = 'scheme_chat' and status = 'active'
      limit 1
    `
    previousTestRouteId = previousRoute?.id ?? null
    await expect(
      governance.runGovernanceFixedEvaluation({ kind: 'routing', id: route.id }, actor()),
    ).resolves.toMatchObject({ status: 'passed' })
    await expect(
      governance.validateGovernanceVersion({ kind: 'routing', id: route.id }, actor()),
    ).resolves.toMatchObject({ status: 'passed' })
    await governance.activateGovernanceVersion({ kind: 'routing', id: route.id }, actor())

    const publisherView = await governance.getProviderGovernanceWorkbench(
      { environment: 'test' },
      actor('publisher'),
    )
    expect(publisherView.canWrite).toBe(false)
    expect(publisherView.readiness).toMatchObject({ ready: true, blockers: [] })
    expect(publisherView.providers.find((item) => item.id === provider.id)).toMatchObject({
      apiKeyHint: '-key',
      apiKeyConfigured: true,
    })
    expect(publisherView.providers.find((item) => item.id === provider.id)).not.toHaveProperty(
      'encryptedApiKey',
    )
    expect(publisherView).not.toHaveProperty('prompts')
    // Configuration records are the model service slice of the audit log, not a second query.
    const [auditQuery, governanceAudit] = await Promise.all([
      import('@/modules/audit/query-service'),
      import('@/modules/content/generation/governance-audit'),
    ])
    const modelServiceAudit = await auditQuery.listAuditLogs(
      { domain: 'model_service' },
      actor('publisher'),
      { includeMetadata: true, pageSize: 100 },
    )
    expect(publisherView.canReadAudit).toBe(true)
    expect(publisherView.changes.map((change) => change.id)).toEqual(
      governanceAudit
        .collapseModelRemovalChanges(modelServiceAudit.items)
        .map((change) => change.id),
    )
    expect(publisherView.changes.length).toBeGreaterThan(0)
    expect(publisherView.changes.every((change) => change.action.startsWith('generation.'))).toBe(
      true,
    )
    expect(publisherView.changes[0]).toMatchObject({
      actionLabel: expect.any(String),
      actor: expect.objectContaining({ id: adminUserId }),
    })
    const schemeTurnModels = await import('@/modules/content/generation/scheme-turn-model-service')
    await expect(
      schemeTurnModels.listSelectableSchemeTurnModels('test', actor('publisher')),
    ).resolves.toContainEqual(expect.objectContaining({ modelVersionId: model.id }))
    const conversation = await schemeAgent.createSchemeAgentConversation({}, actor())
    const conversationId = conversation.id
    ids.conversations.push(conversationId)
    const conversationObjectives = await import('@/modules/agent/conversation-objective-service')
    const agentFacts = await import('@/modules/content/generation/agent-facts')
    const conversationTrace = await import('@/modules/content/generation/conversation-trace')
    const objective = await conversationObjectives.beginConversationObjective(
      conversationId,
      actor(),
    )
    const userMessage = await agentFacts.appendAgentMessage(
      {
        conversationId,
        objectiveId: objective.id,
        idempotencyKey: randomUUID(),
        role: 'user',
        kind: 'text',
        content: '设计一份可审核的内容方案。',
      },
      actor(),
    )
    await conversationTrace.ensureConversationTurnTrace({
      id: userMessage.id,
      conversationId,
      objectiveId: objective.id,
      userMessageId: userMessage.id,
      idempotencyKey: userMessage.idempotencyKey,
      contextSummary: 'Objective 1 · 正在理解内容方案',
      contextSnapshot: { objectiveId: objective.id, messageCount: 1 },
    })
    const governedRuntime = await import('@/modules/content/generation/governance-runtime')
    const observer = governedRuntime.createSchemeProviderInvocationObserver(
      {
        provider,
        model,
        prompt: {
          versionId: 'agent-configuration.provider-governance',
          configurationHash: 'a'.repeat(64),
          systemPolicyVersion: prompt.systemPolicyVersion,
          outputSchemaVersion: 'agent-turn-output.v1',
          taskPromptTemplate: prompt.taskPromptTemplate,
          repairPromptTemplate: prompt.repairPromptTemplate,
          variableAllowlist: prompt.variableAllowlist,
          repairVariableAllowlist: prompt.repairVariableAllowlist,
        },
        price,
        selection: {
          schemaVersion: 'scheme-turn-model-selection.v2',
          environment: 'test',
          providerVersionId: provider.id,
          modelVersionId: model.id,
          agentConfigurationHash: 'a'.repeat(64),
          provider: provider.code,
          model: model.supplierModelId,
          protocol: 'mock',
          temperatureBasisPoints: route.temperatureBasisPoints,
          timeoutMs: route.timeoutMs,
          maxOutputTokens: route.maxOutputTokens,
          maxRequests: route.maxRequests,
        },
      },
      { conversationId, turnId: userMessage.id, environment: 'test' },
      { lastFailedCallId: null },
    )
    const invocation = await observer.start({
      kind: 'initial',
      input: { message: '设计方案', conversation: [] },
      parentProviderCallIds: [],
    })
    await observer.requestStarted(invocation, {
      sdkCallId: 'sdk-call:0',
      model: model.supplierModelId,
      attempt: 1,
      snapshot: {
        messages: [{ role: 'user', content: '设计一份可审核的内容方案。' }],
        authorization: 'Bearer must-not-be-stored',
      },
    })
    const [startedCall] = await sql<Array<{ id: string; status: string }>>`
      select id, status from generation_provider_calls
      where conversation_id = ${conversationId} and turn_id = ${userMessage.id}
    `
    expect(startedCall?.status).toBe('running')
    await observer.requestTiming?.(invocation, { sdkCallId: 'sdk-call:0', responseHeadersMs: 4 })
    await observer.requestTiming?.(invocation, { sdkCallId: 'sdk-call:0', firstContentMs: 7 })
    await observer.requestCompleted(invocation, {
      sdkCallId: 'sdk-call:0',
      supplierRequestId: 'supplier-1',
      model: model.supplierModelId,
      inputTokens: 20,
      outputTokens: 10,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 2,
      finishReason: 'tool-calls',
      latencyMs: 12,
      snapshot: {
        text: null,
        toolCalls: [{ name: 'get_content_standard', input: {} }],
        reasoning: 'must-not-be-stored',
      },
    })
    await observer.toolStarted?.(invocation, {
      callId: 'get_content_standard:1',
      toolName: 'get_content_standard',
      input: {},
    })
    await observer.toolCompleted?.(invocation, {
      callId: 'get_content_standard:1',
      toolName: 'get_content_standard',
      output: { schemaVersion: 'short-training.v2' },
      failed: false,
    })
    await observer.requestStarted(invocation, {
      sdkCallId: 'sdk-call:1',
      model: model.supplierModelId,
      attempt: 2,
    })
    await observer.requestCompleted(invocation, {
      sdkCallId: 'sdk-call:1',
      supplierRequestId: 'supplier-2',
      model: model.supplierModelId,
      inputTokens: 30,
      outputTokens: 15,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 2,
      finishReason: 'stop',
      latencyMs: 13,
      snapshot: { text: '方案已整理完成。', finishReason: 'stop' },
    })
    const lifecycle = await observer.complete(invocation, {
      provider: provider.code,
      model: model.supplierModelId,
      requests: [],
      inputTokens: 50,
      outputTokens: 25,
      latencyMs: 25,
    })
    ids.providerCalls.push(...lifecycle.providerCallIds)
    const persistedCalls = await sql<
      Array<{
        id: string
        status: string
        attempt: number
        parentCallId: string | null
        routingPolicyVersionId: string | null
      }>
    >`
      select id, status, attempt, parent_call_id as "parentCallId",
        routing_policy_version_id as "routingPolicyVersionId"
      from generation_provider_calls
      where conversation_id = ${conversationId} and turn_id = ${userMessage.id}
      order by attempt
    `
    expect(persistedCalls).toHaveLength(2)
    expect(persistedCalls.map((call) => call.status)).toEqual(['succeeded', 'succeeded'])
    expect(persistedCalls.every((call) => call.routingPolicyVersionId === null)).toBe(true)
    expect(persistedCalls[1]?.parentCallId).toBe(persistedCalls[0]?.id)
    const callsForTurn = await governance.listProviderCalls(
      {
        sourceType: 'scheme_turn',
        turnId: userMessage.id,
        page: 1,
        pageSize: 25,
      },
      actor('publisher'),
    )
    expect(callsForTurn.items.map((call) => call.id)).toEqual(
      expect.arrayContaining(persistedCalls.map((call) => call.id)),
    )
    expect(callsForTurn.items.every((call) => call.turnId === userMessage.id)).toBe(true)
    const timings = new Map(
      callsForTurn.items.map((call) => [
        call.id,
        { responseHeadersMs: call.responseHeadersMs, firstContentMs: call.firstContentMs },
      ]),
    )
    expect(timings.get(persistedCalls[0]?.id ?? '')).toEqual({
      responseHeadersMs: 4,
      firstContentMs: 7,
    })
    expect(timings.get(persistedCalls[1]?.id ?? '')).toEqual({
      responseHeadersMs: null,
      firstContentMs: null,
    })
    const traceSteps = await sql<Array<{ id: string; providerCallId: string }>>`
      select id, provider_call_id as "providerCallId"
      from agent_conversation_trace_steps
      where provider_call_id in ${sql(persistedCalls.map((call) => call.id))}
    `
    for (const step of traceSteps) {
      const listed = callsForTurn.items.find((call) => call.id === step.providerCallId)
      expect(listed?.traceStepId).toBe(step.id)
      expect(listed?.frozenProvider).toMatchObject({ id: provider.id, version: provider.version })
      expect(listed?.frozenModel).toMatchObject({
        id: model.id,
        supplierModelId: model.supplierModelId,
      })
      const link = new URL(listed?.returnHref ?? '', 'http://contexta.test')
      expect(link.pathname).toBe('/dashboard/content-plans')
      expect(Object.fromEntries(link.searchParams)).toEqual({
        conversationId,
        turnId: userMessage.id,
        stepId: step.id,
      })
    }
    expect(traceSteps).toHaveLength(2)
    const stalledObserver = governedRuntime.createSchemeProviderInvocationObserver(
      {
        provider,
        model,
        prompt: {
          versionId: 'agent-configuration.provider-governance',
          configurationHash: 'a'.repeat(64),
          systemPolicyVersion: prompt.systemPolicyVersion,
          outputSchemaVersion: 'agent-turn-output.v1',
          taskPromptTemplate: prompt.taskPromptTemplate,
          repairPromptTemplate: prompt.repairPromptTemplate,
          variableAllowlist: prompt.variableAllowlist,
          repairVariableAllowlist: prompt.repairVariableAllowlist,
        },
        price,
        selection: {
          schemaVersion: 'scheme-turn-model-selection.v2',
          environment: 'test',
          providerVersionId: provider.id,
          modelVersionId: model.id,
          agentConfigurationHash: 'a'.repeat(64),
          provider: provider.code,
          model: model.supplierModelId,
          protocol: 'mock',
          temperatureBasisPoints: route.temperatureBasisPoints,
          timeoutMs: route.timeoutMs,
          maxOutputTokens: route.maxOutputTokens,
          maxRequests: route.maxRequests,
        },
      },
      { conversationId, turnId: 'stalled-turn-without-trace', environment: 'test' },
      { lastFailedCallId: null },
    )
    const stalled = await stalledObserver.start({
      kind: 'initial',
      input: { message: '设计方案', conversation: [] },
      parentProviderCallIds: [],
    })
    await stalledObserver.requestStarted(stalled, {
      sdkCallId: 'stalled:0',
      model: model.supplierModelId,
      attempt: 1,
    })
    await stalledObserver.requestTiming?.(stalled, {
      sdkCallId: 'stalled:0',
      responseHeadersMs: 9,
    })
    await stalledObserver.fail(stalled, new Error('Request timed out'))
    const [stalledCall] = await sql<
      Array<{
        id: string
        status: string
        errorCategory: string | null
        responseHeadersMs: number | null
        firstContentMs: number | null
      }>
    >`
      select id, status, error_category as "errorCategory",
        response_headers_ms as "responseHeadersMs", first_content_ms as "firstContentMs"
      from generation_provider_calls
      where conversation_id = ${conversationId} and turn_id = 'stalled-turn-without-trace'
    `
    if (stalledCall) ids.providerCalls.push(stalledCall.id)
    expect(stalledCall).toMatchObject({
      status: 'unknown',
      errorCategory: 'timeout',
      responseHeadersMs: 9,
      firstContentMs: null,
    })
    const assistantMessage = await agentFacts.appendAgentMessage(
      {
        conversationId,
        objectiveId: objective.id,
        idempotencyKey: randomUUID(),
        role: 'assistant',
        kind: 'text',
        content: '方案已整理完成。',
      },
      actor(),
    )
    await conversationTrace.finishConversationTurnTrace({
      turnTraceId: userMessage.id,
      assistantMessageId: assistantMessage.id,
      text: assistantMessage.content ?? '',
      status: 'completed',
    })
    const [trace] = await conversationTrace.listConversationTurnTraces(
      conversationId,
      actor('editor'),
    )
    expect(trace).toMatchObject({
      id: userMessage.id,
      status: 'completed',
      completeness: 'complete',
      userText: '设计一份可审核的内容方案。',
      assistantText: '方案已整理完成。',
    })
    expect(trace?.steps.map((step) => step.kind)).toEqual([
      'assistant_generation',
      'tool_call',
      'tool_result',
      'assistant_generation',
      'assistant_final',
    ])
    expect(trace?.toolSteps).toEqual([
      expect.objectContaining({
        kind: 'tool_call',
        toolName: 'get_content_standard',
        payload: expect.objectContaining({ tool: 'get_content_standard', input: {} }),
      }),
      expect.objectContaining({
        kind: 'tool_result',
        toolName: 'get_content_standard',
        payload: expect.objectContaining({ output: { schemaVersion: 'short-training.v2' } }),
      }),
    ])
    expect(new Set(trace?.toolSteps.map((step) => step.pairKey)).size).toBe(1)
    // ID lookup resolves conversation objects and hides model calls from roles that cannot open
    // them exactly like unknown IDs; malformed input is reported as such (ADR 0053 §3).
    const { lookupAdminObject } = await import('@/modules/lookup/service')
    const lookupStep = trace?.steps[0]
    const callId = lookupStep?.providerCallId ?? ''
    await expect(lookupAdminObject(conversationId, { role: 'editor' })).resolves.toMatchObject({
      matches: [
        { kind: 'conversation', href: `/dashboard/content-plans?conversationId=${conversationId}` },
      ],
    })
    await expect(lookupAdminObject(userMessage.id, { role: 'editor' })).resolves.toMatchObject({
      matches: [
        {
          kind: 'turn',
          href: `/dashboard/content-plans?conversationId=${conversationId}&turnId=${userMessage.id}`,
        },
      ],
    })
    await expect(lookupAdminObject(lookupStep?.id, { role: 'editor' })).resolves.toMatchObject({
      matches: [
        {
          kind: 'trace_step',
          href: `/dashboard/content-plans?conversationId=${conversationId}&turnId=${userMessage.id}&stepId=${lookupStep?.id}`,
        },
      ],
    })
    await expect(lookupAdminObject(callId, { role: 'publisher' })).resolves.toMatchObject({
      matches: [
        {
          kind: 'provider_call',
          href: `/dashboard/settings/generation?section=calls&callId=${callId}`,
        },
      ],
    })
    await expect(lookupAdminObject(callId, { role: 'editor' })).resolves.toEqual({
      status: 'not_found',
    })
    await expect(lookupAdminObject(randomUUID(), { role: 'admin' })).resolves.toEqual({
      status: 'not_found',
    })
    await expect(lookupAdminObject(' not-an-id ', { role: 'admin' })).resolves.toEqual({
      status: 'invalid',
    })
    // Decision view wiring: the Turn shows the fact its user message confirmed, and run metrics
    // reach model service readers only (ADR 0053 §5).
    await sql`
      insert into agent_conversation_facts (
        conversation_id, objective_id, fact_id, scope_key, revision, state, value, value_hash,
        source_message_id, created_by_admin_user_id
      ) values (
        ${conversationId}, ${objective.id}, 'questionsPerWord', '', 1, 'confirmed', '10'::jsonb,
        ${stableGenerationHash(10)}, ${userMessage.id}, ${adminUserId}
      )
    `
    const { getSchemeWorkbench } = await import('@/modules/content/generation/workbench-service')
    const [adminView, editorView] = await Promise.all([
      getSchemeWorkbench({ conversationId }, actor()),
      getSchemeWorkbench({ conversationId }, actor('editor')),
    ])
    const decided = adminView.agentTurns.find((turn) => turn.userMessageId === userMessage.id)
    expect(decided?.decision?.factChanges).toEqual([])
    expect(decided?.decision?.factSummary?.confirmed).toEqual([
      expect.objectContaining({ label: '每词题目数', value: '10', scope: null }),
    ])
    expect(decided?.decision?.toolCalls).toEqual([
      expect.objectContaining({ label: '读取内容标准', input: '无参数', result: '已读取内容标准' }),
    ])
    expect(decided?.decision?.metrics?.calls.map((call) => call.inputTokens)).toEqual([20, 30])
    expect(
      editorView.agentTurns.find((turn) => turn.userMessageId === userMessage.id)?.decision
        ?.metrics,
    ).toBeNull()
    expect(trace?.steps.find((step) => step.kind === 'tool_call')?.toolName).toBe(
      'get_content_standard',
    )
    const firstStep = trace?.steps[0]
    if (!firstStep) throw new Error('Conversation trace requires a model step')
    const detail = await conversationTrace.getConversationTraceStepDetail(
      { conversationId, stepId: firstStep.id },
      actor('editor'),
    )
    expect(detail.request).toMatchObject({ authorization: '[REDACTED]' })
    expect(JSON.stringify(detail.response)).not.toContain('must-not-be-stored')
    expect(
      callsForTurn.items.find((call) => call.id === firstStep.providerCallId)?.returnHref,
    ).toContain(`stepId=${firstStep.id}`)
    const archivedAt = new Date(Date.now() - 181 * 24 * 60 * 60 * 1_000)
    await sql`update agent_conversations set archived_at = ${archivedAt} where id = ${conversationId}`
    await sql`update agent_conversations set archived_at = null where id = ${conversationId}`
    await expect(
      conversationTrace.purgeArchivedConversationTracePayloads({ conversationId }),
    ).resolves.toEqual({ purged: 0, hasMore: false })
    await sql`update agent_conversations set archived_at = ${archivedAt} where id = ${conversationId}`
    const purged = await conversationTrace.purgeArchivedConversationTracePayloads({
      conversationId,
      batchSize: 2,
    })
    expect(purged).toEqual({ purged: 2, hasMore: true })
    let purgeMore = purged.hasMore
    while (purgeMore) {
      const result = await conversationTrace.purgeArchivedConversationTracePayloads({
        conversationId,
        batchSize: 2,
      })
      purgeMore = result.hasMore
    }
    await sql`update agent_conversations set archived_at = null where id = ${conversationId}`
    const purgedDetail = await conversationTrace.getConversationTraceStepDetail(
      { conversationId, stepId: firstStep.id },
      actor('editor'),
    )
    expect(purgedDetail).toMatchObject({
      request: null,
      response: null,
      requestHash: expect.any(String),
      purgedAt: expect.any(String),
      step: { payloadState: 'purged', providerCallId: firstStep.providerCallId },
    })
    const encryptionKey = process.env.PROVIDER_SECRET_ENCRYPTION_KEY
    delete process.env.PROVIDER_SECRET_ENCRYPTION_KEY
    const missingSecretView = await governance.getProviderGovernanceWorkbench(
      { environment: 'test' },
      actor('publisher'),
    )
    expect(missingSecretView.readiness).toMatchObject({ ready: true, blockers: [] })
    process.env.PROVIDER_SECRET_ENCRYPTION_KEY = encryptionKey
    await sql`
      update generation_prompt_bundle_versions
      set system_policy_version = 'stale-system-policy.v0'
      where id = ${prompt.id}
    `
    const stalePolicyView = await governance.getProviderGovernanceWorkbench(
      { environment: 'test' },
      actor('publisher'),
    )
    expect(stalePolicyView.readiness).toMatchObject({ ready: true, blockers: [] })
    await sql`
      update generation_prompt_bundle_versions
      set system_policy_version = ${prompt.systemPolicyVersion}
      where id = ${prompt.id}
    `
    const frozenConversation = await schemeAgent.createSchemeAgentConversation({}, actor())
    ids.conversations.push(frozenConversation.id)
    // The Turn runs under its Objective's frozen configuration, not the Conversation's.
    const { beginConversationObjective } = await import(
      '@/modules/agent/conversation-objective-service'
    )
    const frozenObjective = await beginConversationObjective(frozenConversation.id, actor())
    const frozenConfiguration = frozenObjective.agentConfiguration as Record<string, unknown>
    const policy = frozenConfiguration.policy as {
      platformPolicy: { version: string; hash: string }
      domainPolicy: { version: string; hash: string }
    }
    const staleConfiguration = {
      ...frozenConfiguration,
      policy: {
        ...policy,
        platformPolicy: { ...policy.platformPolicy, version: 'stale-platform-policy.v0' },
      },
    }
    await sql`
      update agent_conversation_objectives
      set agent_configuration = ${sql.json(staleConfiguration as Parameters<typeof sql.json>[0])},
        agent_configuration_hash = ${stableGenerationHash(staleConfiguration)}
      where id = ${frozenObjective.id}
    `
    await expect(
      governedRuntime.createSelectedSchemeAgentProvider({
        environment: 'test',
        conversationId: frozenConversation.id,
        turnId: 'turn-stale-objective-prompt',
        modelVersionId: model.id,
      }),
    ).rejects.toMatchObject({
      code: 'INVALID_STATE',
      message: '当前需求冻结的 Platform Policy 已过期，请新建会话',
    })
    await expect(
      governance.getProviderGovernanceWorkbench({ environment: 'test' }, actor('editor')),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
  })
})
