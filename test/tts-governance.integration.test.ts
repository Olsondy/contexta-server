import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/modules/object-storage/runtime', async (original) => {
  const actual = await original<typeof import('@/modules/object-storage/runtime')>()
  const { FakeObjectStorageProvider } = await import('@/modules/object-storage/fake-provider')
  const storage = new FakeObjectStorageProvider()
  return { ...actual, getResourceStorageProvider: async () => storage }
})

// Integration runs default to mock audio; these tests exercise the governed service (ADR 0077).
const audio = vi.hoisted(() => ({ fake: false }))
vi.mock('@/config/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/config/env')>()
  return {
    ...actual,
    getServerEnvironment: () => ({
      ...actual.getServerEnvironment(),
      APP_ENV: 'test',
      TTS_FAKE_AUDIO_ENABLED: audio.fake,
    }),
  }
})

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for database integration tests`)
  return value
}

const databaseUrl = new URL('postgres://localhost')
databaseUrl.username = required('CONTEXTA_APP_ROLE')
databaseUrl.password = required('CONTEXTA_APP_PASSWORD')
databaseUrl.hostname = required('CONTEXTA_DATABASE_HOST')
databaseUrl.port = required('CONTEXTA_DATABASE_PORT')
databaseUrl.pathname = required('CONTEXTA_DATABASE_NAME')
databaseUrl.searchParams.set('search_path', process.env.CONTEXTA_TEST_SCHEMA ?? 'public')
process.env.DATABASE_URL = databaseUrl.toString()

const sql = postgres(databaseUrl.toString(), { max: 1 })
let adminUserId = ''
const providerIds: string[] = []
const defaultProviderCodes: string[] = []

const adminActor = () => ({
  adminUserId,
  role: 'admin' as const,
  requestId: `req_tts_governance_${randomUUID()}`,
})

beforeAll(async () => {
  const [admin] = await sql<Array<{ id: string }>>`
    select id from admin_users where role = 'admin' order by created_at limit 1
  `
  if (!admin) throw new Error('The integration database requires an administrator')
  adminUserId = admin.id
  // Only one service can be active; start from none so each test controls which one is.
  await sql`update tts_provider_versions set status = 'inactive' where status = 'active'`
})

afterAll(async () => {
  await sql`delete from tts_default_voices where provider_code = any(${defaultProviderCodes})`
  if (providerIds.length > 0) {
    await sql`delete from tts_connection_checks where provider_version_id in ${sql(providerIds)}`
    await sql`delete from tts_voice_versions where provider_version_id in ${sql(providerIds)}`
    await sql`delete from tts_provider_versions where id in ${sql(providerIds)}`
  }
  await sql.end()
})

describe('TTS Provider governance', () => {
  it('activates one service at a time and freezes voice identities', async () => {
    const governance = await import('@/modules/content/tts/governance-service')
    const code = `tts-${randomUUID()}`
    const credentials = 'fake-secret-never-returned'
    await expect(
      governance.createTtsProviderVersion(
        {
          code,
          displayName: 'Local Fake Speech',
          adapterKey: 'fake',
          baseUrl: 'https://tts-fake.invalid/v1',
          credentials,
          allowedEnvironments: ['test'],
          voices: [
            {
              voiceCode: 'american-reader',
              supplierVoiceId: 'fake-american',
              displayName: 'American Reader',
              language: 'en',
            },
            {
              voiceCode: 'british-reader',
              supplierVoiceId: 'fake-british',
              displayName: 'British Reader',
              language: 'en',
            },
          ],
        },
        { ...adminActor(), role: 'editor' },
      ),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })

    const created = await governance.createTtsProviderVersion(
      {
        code,
        displayName: 'Local Fake Speech',
        adapterKey: 'fake',
        baseUrl: 'https://tts-fake.invalid/v1',
        credentials,
        allowedEnvironments: ['test'],
        voices: [
          {
            voiceCode: 'american-reader',
            supplierVoiceId: 'fake-american',
            displayName: 'American Reader',
            language: 'en',
          },
          {
            voiceCode: 'british-reader',
            supplierVoiceId: 'fake-british',
            displayName: 'British Reader',
            language: 'en',
          },
        ],
      },
      adminActor(),
    )
    providerIds.push(created.provider.id)
    const [stored] = await sql<
      Array<{ encryptedCredentials: string; capabilities: Record<string, unknown> }>
    >`
      select encrypted_credentials as "encryptedCredentials", capabilities
      from tts_provider_versions where id = ${created.provider.id}
    `
    expect(stored?.encryptedCredentials).not.toContain(credentials)
    expect(JSON.stringify(stored?.capabilities)).not.toContain('word.pronunciation')
    const editor = { ...adminActor(), role: 'editor' as const }
    await expect(governance.getActiveTtsExecutionPreview('test', editor)).resolves.toEqual({
      mode: 'unavailable',
    })

    const probe = vi.fn(async (input: { credentials: string }) => {
      expect(input.credentials).toBe(credentials)
      return { status: 'passed' as const, latencyMs: 3 }
    })
    const check = await governance.checkTtsProviderConnection(
      { providerVersionId: created.provider.id, environment: 'test' },
      adminActor(),
      probe,
    )
    expect(check).toEqual({ id: created.provider.id, status: 'passed', latencyMs: 3 })
    expect(JSON.stringify(check)).not.toContain(credentials)
    await governance.setTtsProviderAvailability(
      { providerVersionId: created.provider.id, enabled: true },
      adminActor(),
    )
    // An active service needs an accent voice setting before it can produce audio.
    await expect(
      governance.resolveActiveTtsExecution('test', ['american'], editor),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
    const parameters = await import('@/modules/system-parameters/service')
    await parameters.saveAccentVoices(
      adminActor(),
      {
        american: { providerCode: code, voiceCode: 'american-reader' },
        british: { providerCode: code, voiceCode: 'british-reader' },
      },
      null,
    )
    await expect(governance.getActiveTtsExecutionPreview('test', editor)).resolves.toEqual({
      mode: 'service',
      providerName: 'Local Fake Speech',
      takeAware: false,
      voices: { american: 'American Reader', british: 'British Reader' },
    })
    const resolved = await governance.resolveActiveTtsExecution(
      'test',
      ['american', 'british', 'american'],
      editor,
    )
    expect(resolved).toMatchObject({
      coveredAccents: ['american', 'british'],
      skippedAccents: [],
      snapshot: {
        schemaVersion: 'tts-execution-snapshot.v4',
        provider: { providerVersionId: created.provider.id, adapterKey: 'fake' },
        voices: [
          expect.objectContaining({ voiceCode: 'american-reader' }),
          expect.objectContaining({ voiceCode: 'british-reader' }),
        ],
      },
    })
    expect(JSON.stringify(resolved.snapshot)).not.toContain('"accent":')
    expect(JSON.stringify(resolved)).not.toContain(credentials)
    expect(JSON.stringify(resolved)).not.toContain('baseUrl')

    // A second service replaces the first; its own defaults are kept apart.
    const otherCode = `tts-${randomUUID()}`
    defaultProviderCodes.push(otherCode)
    const other = await governance.createTtsProviderVersion(
      {
        code: otherCode,
        displayName: 'Other Speech',
        adapterKey: 'fake',
        baseUrl: 'https://tts-fake.invalid/other',
        credentials: 'other-secret-never-returned',
        allowedEnvironments: ['test'],
        voices: [
          {
            voiceCode: 'other-reader',
            supplierVoiceId: 'fake-other',
            displayName: 'Other Reader',
            language: 'en',
          },
        ],
      },
      adminActor(),
    )
    providerIds.push(other.provider.id)
    await governance.checkTtsProviderConnection(
      { providerVersionId: other.provider.id, environment: 'test' },
      adminActor(),
      async () => ({ status: 'passed', latencyMs: 2 }),
    )
    await governance.setTtsProviderAvailability(
      { providerVersionId: other.provider.id, enabled: true },
      adminActor(),
    )
    const statuses = await sql<Array<{ id: string; status: string }>>`
      select id, status from tts_provider_versions where status = 'active'
    `
    expect(statuses.map((row) => row.id)).toEqual([other.provider.id])
    const [activation] = await sql<Array<{ metadata: Record<string, unknown> }>>`
      select metadata from audit_logs
      where action = 'tts.provider.activated' and target_id = ${other.provider.id}
      order by created_at desc limit 1
    `
    expect(activation?.metadata.replacedProviderVersions).toEqual([
      { id: created.provider.id, code },
    ])
    await expect(governance.getActiveTtsExecutionPreview('test', editor)).resolves.toEqual({
      mode: 'service',
      providerName: 'Other Speech',
      takeAware: false,
      voices: {},
    })
    await expect(
      sql`update tts_provider_versions set status = 'active' where id = ${created.provider.id}`,
    ).rejects.toThrow()

    // Switching back finds the first service's defaults untouched.
    await governance.setTtsProviderAvailability(
      { providerVersionId: created.provider.id, enabled: true },
      adminActor(),
    )
    await expect(governance.getActiveTtsExecutionPreview('test', editor)).resolves.toMatchObject({
      voices: { american: 'American Reader', british: 'British Reader' },
    })

    // The environment switch overrides every configured service.
    audio.fake = true
    try {
      await expect(governance.getActiveTtsExecutionPreview('test', editor)).resolves.toEqual({
        mode: 'fake',
      })
      await expect(
        governance.resolveActiveTtsExecution('test', ['british'], editor),
      ).resolves.toMatchObject({
        coveredAccents: ['british'],
        snapshot: { schemaVersion: 'tts-execution-snapshot.v1', provider: { adapterKey: 'fake' } },
      })
    } finally {
      audio.fake = false
    }

    await governance.setTtsProviderAvailability(
      { providerVersionId: created.provider.id, enabled: false },
      adminActor(),
    )
    await expect(
      governance.resolveActiveTtsExecution('test', ['american'], editor),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
    const workbench = await governance.getTtsGovernanceWorkbench('test', adminActor())
    const publicProvider = workbench.providers.find(
      (provider) => provider.id === created.provider.id,
    )
    expect(publicProvider).toBeDefined()
    expect(publicProvider).not.toHaveProperty('encryptedCredentials')
    expect(JSON.stringify(publicProvider)).not.toContain(credentials)
  })

  async function managedFixture() {
    const governance = await import('@/modules/content/tts/governance-service')
    const code = `tts-${randomUUID()}`
    defaultProviderCodes.push(code)
    const created = await governance.createTtsProviderVersion(
      {
        code,
        displayName: 'Managed speech',
        adapterKey: 'fake',
        baseUrl: 'https://tts-fake.invalid/v1',
        credentials: 'original-fixture-secret',
        allowedEnvironments: ['test'],
        voices: ['first', 'second'].map((voiceCode) => ({
          voiceCode,
          supplierVoiceId: voiceCode,
          displayName: voiceCode,
          language: 'en',
        })),
      },
      adminActor(),
    )
    providerIds.push(created.id)
    await governance.checkTtsProviderConnection(
      { providerVersionId: created.id, environment: 'test' },
      adminActor(),
      async () => ({ status: 'passed', latencyMs: 1 }),
    )
    await governance.setTtsProviderAvailability(
      { providerVersionId: created.id, enabled: true },
      adminActor(),
    )
    return { governance, created, code }
  }

  it('edits through immutable versions, retains blank credentials and rechecks changed connections', async () => {
    const { governance, created, code } = await managedFixture()
    const settings = {
      providerVersionId: created.id,
      displayName: 'Renamed speech',
      adapterKey: 'fake',
      baseUrl: 'https://tts-fake.invalid/v1',
      allowedEnvironments: ['test'],
    }
    await expect(
      governance.updateTtsProviderSettings(settings, { ...adminActor(), role: 'publisher' }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
    const renamed = await governance.updateTtsProviderSettings(settings, adminActor())
    providerIds.push(renamed.id)
    expect(renamed.requiresCheck).toBe(false)
    const choices = (
      await governance.getTtsGovernanceWorkbench('test', adminActor())
    ).voices.filter((voice) => voice.providerCode === code)
    expect(choices).toHaveLength(2)
    expect(choices.every((voice) => voice.providerVersionId === renamed.id)).toBe(true)
    const [renamedStatus] = await sql<Array<{ status: string }>>`
      select status from tts_provider_versions where id = ${renamed.id}
    `
    expect(renamedStatus?.status).toBe('active')
    const [old] =
      await sql`select display_name, base_url from tts_provider_versions where id = ${created.id}`
    expect(old).toMatchObject({ display_name: 'Managed speech', base_url: settings.baseUrl })
    await expect(
      governance.updateTtsProviderSettings(settings, adminActor()),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
    const changed = await governance.updateTtsProviderSettings(
      {
        ...settings,
        providerVersionId: renamed.id,
        baseUrl: 'https://tts-fake.invalid/v2',
        credentials: 'replacement-fixture-secret',
      },
      adminActor(),
    )
    providerIds.push(changed.id)
    expect(changed.requiresCheck).toBe(true)
    await expect(governance.getActiveTtsExecutionPreview('test', adminActor())).resolves.toEqual({
      mode: 'unavailable',
    })
    await expect(
      governance.setTtsProviderAvailability(
        { providerVersionId: changed.id, enabled: true },
        adminActor(),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
    const { decryptProviderApiKey } = await import('@/modules/content/generation/provider-secret')
    const rows =
      await sql`select id, encrypted_credentials from tts_provider_versions where id in ${sql([created.id, renamed.id, changed.id])}`
    expect(
      decryptProviderApiKey(rows.find((row) => row.id === renamed.id)?.encrypted_credentials),
    ).toBe('original-fixture-secret')
    expect(
      decryptProviderApiKey(rows.find((row) => row.id === changed.id)?.encrypted_credentials),
    ).toBe('replacement-fixture-secret')
    const workbench = await governance.getTtsGovernanceWorkbench('test', adminActor())
    expect(
      workbench.providers
        .filter((provider) => provider.code === code)
        .map((provider) => provider.id),
    ).toEqual([changed.id])
    expect(JSON.stringify(workbench)).not.toContain('fixture-secret')
  })

  it('removes voices including the last one without restoring them on reactivation or edits', async () => {
    const { governance, created, code } = await managedFixture()
    const first = created.voices[0]
    if (!first) throw new Error('Missing fixture voice')
    await sql`insert into tts_default_voices (provider_code, accent, voice_code, updated_by_admin_user_id)
      values (${code}, 'american', ${first.voiceCode}, ${adminUserId})`
    const parameters = await import('@/modules/system-parameters/service')
    await parameters.saveAccentVoices(
      adminActor(),
      {
        american: { providerCode: code, voiceCode: first.voiceCode },
        british: null,
      },
      (await parameters.listAccentVoiceSettings(adminActor())).revision,
    )
    const { snapshot } = await governance.resolveActiveTtsExecution(
      'test',
      ['american'],
      adminActor(),
    )
    await expect(
      governance.removeTtsVoice(
        { providerVersionId: created.id, voiceVersionId: randomUUID() },
        adminActor(),
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    const removed = await governance.removeTtsVoice(
      { providerVersionId: created.id, voiceVersionId: first.id },
      adminActor(),
    )
    providerIds.push(removed.id)
    const choices = (
      await governance.getTtsGovernanceWorkbench('test', adminActor())
    ).voices.filter((voice) => voice.providerCode === code)
    expect(choices.map((voice) => voice.voiceCode)).toEqual(['second'])
    expect(await sql`select * from tts_default_voices where provider_code = ${code}`).toHaveLength(
      1,
    )
    const last = choices[0]
    if (!last) throw new Error('Missing remaining voice')
    const empty = await governance.removeTtsVoice(
      { providerVersionId: removed.id, voiceVersionId: last.id },
      adminActor(),
    )
    providerIds.push(empty.id)
    await governance.setTtsProviderAvailability(
      { providerVersionId: empty.id, enabled: false },
      adminActor(),
    )
    await governance.setTtsProviderAvailability(
      { providerVersionId: empty.id, enabled: true },
      adminActor(),
    )
    const edited = await governance.updateTtsProviderSettings(
      {
        providerVersionId: empty.id,
        displayName: 'Empty service',
        adapterKey: 'fake',
        baseUrl: 'https://tts-fake.invalid/v1',
        allowedEnvironments: ['test'],
      },
      adminActor(),
    )
    providerIds.push(edited.id)
    expect(
      (await governance.getTtsGovernanceWorkbench('test', adminActor())).voices.filter(
        (voice) => voice.providerCode === code,
      ),
    ).toEqual([])
    await expect(
      governance.resolveActiveTtsExecution('test', ['american'], adminActor()),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
    const { resolveTtsProviderForExecution } = await import(
      '@/modules/content/tts/provider-runtime'
    )
    expect(await resolveTtsProviderForExecution(snapshot)).toBeDefined()
    expect(await sql`select id from tts_voice_versions where id = ${first.id}`).toHaveLength(1)
  })

  it('archives the service, retains historical defaults and frozen execution, and rejects stale management', async () => {
    const { governance, created, code } = await managedFixture()
    const first = created.voices[0]
    if (!first) throw new Error('Missing fixture voice')
    await sql`insert into tts_default_voices (provider_code, accent, voice_code, updated_by_admin_user_id)
      values (${code}, 'american', ${first.voiceCode}, ${adminUserId})`
    const parameters = await import('@/modules/system-parameters/service')
    await parameters.saveAccentVoices(
      adminActor(),
      {
        american: { providerCode: code, voiceCode: first.voiceCode },
        british: null,
      },
      (await parameters.listAccentVoiceSettings(adminActor())).revision,
    )
    const { snapshot } = await governance.resolveActiveTtsExecution(
      'test',
      ['american'],
      adminActor(),
    )
    await expect(
      governance.archiveTtsProvider(
        { providerVersionId: created.id },
        { ...adminActor(), role: 'editor' },
      ),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
    await governance.archiveTtsProvider({ providerVersionId: created.id }, adminActor())
    expect(
      (await governance.getTtsGovernanceWorkbench('test', adminActor())).providers.some(
        (provider) => provider.code === code,
      ),
    ).toBe(false)
    await expect(governance.getActiveTtsExecutionPreview('test', adminActor())).resolves.toEqual({
      mode: 'unavailable',
    })
    expect(await sql`select * from tts_default_voices where provider_code = ${code}`).toHaveLength(
      1,
    )
    await expect(
      governance.setTtsProviderAvailability(
        { providerVersionId: created.id, enabled: true },
        adminActor(),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
    await expect(
      governance.checkTtsProviderConnection(
        { providerVersionId: created.id, environment: 'test' },
        adminActor(),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
    const { resolveTtsProviderForExecution } = await import(
      '@/modules/content/tts/provider-runtime'
    )
    expect(await resolveTtsProviderForExecution(snapshot)).toBeDefined()
    const [audit] =
      await sql`select count(*)::int as count from audit_logs where action = 'tts.provider.archived' and target_id = ${created.id}`
    expect(audit?.count).toBe(1)
  })

  it('serializes competing edits and rejects a connection result returned after deletion', async () => {
    const { governance, created, code } = await managedFixture()
    const settings = {
      providerVersionId: created.id,
      displayName: 'Concurrent edit',
      adapterKey: 'fake',
      baseUrl: 'https://tts-fake.invalid/v1',
      allowedEnvironments: ['test'],
    }
    const results = await Promise.allSettled([
      governance.updateTtsProviderSettings(settings, adminActor()),
      governance.updateTtsProviderSettings(settings, adminActor()),
    ])
    for (const result of results)
      if (result.status === 'fulfilled') providerIds.push(result.value.id)
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const current = (
      await governance.getTtsGovernanceWorkbench('test', adminActor())
    ).providers.find((provider) => provider.code === code)
    if (!current) throw new Error('Missing current service')
    await expect(
      governance.checkTtsProviderConnection(
        { providerVersionId: current.id, environment: 'test' },
        adminActor(),
        async () => {
          await governance.archiveTtsProvider({ providerVersionId: current.id }, adminActor())
          return { status: 'passed', latencyMs: 1 }
        },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
    expect(
      (await governance.getTtsGovernanceWorkbench('test', adminActor())).providers.some(
        (provider) => provider.code === code,
      ),
    ).toBe(false)
  })
})
