import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createDeterministicFakeWav } from '@/lib/fakes/deterministic-audio'

vi.mock('@/modules/object-storage/runtime', async (original) => {
  const actual = await original<typeof import('@/modules/object-storage/runtime')>()
  const { FakeObjectStorageProvider } = await import('@/modules/object-storage/fake-provider')
  const storage = new FakeObjectStorageProvider()
  return { ...actual, getResourceStorageProvider: async () => storage }
})

vi.mock('@/config/env', async (original) => {
  const actual = await original<typeof import('@/config/env')>()
  return {
    ...actual,
    getServerEnvironment: () => ({
      ...actual.getServerEnvironment(),
      APP_ENV: 'test',
      TTS_FAKE_AUDIO_ENABLED: false,
    }),
  }
})
if (process.env.CONTEXTA_DATABASE_NAME !== 'contexta_test')
  throw new Error('Speech integration tests require contexta_test')
const sql = postgres(process.env.DATABASE_URL as string, { max: 1, prepare: false })
const codes: string[] = []
const references: string[] = []
let adminUserId = ''
const actor = () => ({
  adminUserId,
  role: 'admin' as const,
  requestId: `speech-test-${randomUUID()}`,
})
let governance: typeof import('@/modules/content/tts/governance-service')
let management: typeof import('@/modules/content/tts/preset-management')
let assets: typeof import('@/modules/content/tts/reference-audio')
let preparation: typeof import('@/modules/content/tts/voice-preparation')
let runtime: typeof import('@/modules/content/tts/provider-runtime')
let storage: ReturnType<typeof import('@/modules/object-storage').getObjectStorageProvider>

beforeAll(async () => {
  const [admin] = await sql`select id from admin_users where role='admin' limit 1`
  adminUserId = admin?.id
  if (!adminUserId) throw new Error('Missing test administrator')
  governance = await import('@/modules/content/tts/governance-service')
  management = await import('@/modules/content/tts/preset-management')
  assets = await import('@/modules/content/tts/reference-audio')
  preparation = await import('@/modules/content/tts/voice-preparation')
  runtime = await import('@/modules/content/tts/provider-runtime')
  storage = (await import('@/modules/object-storage')).getObjectStorageProvider('fake')
  await sql`update tts_provider_versions set status='inactive' where status='active'`
})
afterAll(async () => {
  vi.restoreAllMocks()
  await sql`delete from tts_connection_checks where provider_version_id in (select id from tts_provider_versions where code = any(${codes}))`
  await sql`delete from tts_voice_versions where provider_code = any(${codes})`
  await sql`delete from tts_voice_preparations where provider_version_id in (select id from tts_provider_versions where code = any(${codes}))`
  await sql`delete from tts_provider_versions where code = any(${codes})`
  const rows = await sql`select * from tts_reference_assets where id = any(${references}::uuid[])`
  await sql`delete from tts_reference_assets where id = any(${references}::uuid[])`
  for (const row of rows)
    await storage.deleteIfMatch({
      bucketRole: 'media',
      objectKey: row.object_key,
      expectedSha256: row.sha256,
    })
  await sql.end()
  await (await import('@/db/client')).sql.end()
})

async function reference(seed: string) {
  const result = await assets.uploadTtsReference(
    { bytes: createDeterministicFakeWav(seed), mimeType: 'audio/wav', fileName: `${seed}.wav` },
    actor(),
  )
  references.push(result.id)
  return result
}
async function createService(presetId: string, voice: Record<string, unknown>) {
  const result = await management.createSpeechService(
    {
      presetId,
      workspace: 'testworkspace',
      baseUrl: 'http://192.168.1.20:8808',
      credentials: 's'.repeat(40),
      allowedEnvironments: ['test'],
      voice,
    },
    actor(),
  )
  codes.push(result.provider.code)
  return result
}
async function check(id: string) {
  await governance.checkTtsProviderConnection(
    { providerVersionId: id, environment: 'test' },
    actor(),
    async () => ({ status: 'passed' }),
  )
}
async function poll(id: string) {
  await sql`update tts_voice_preparations set next_attempt_at=now() where id=${id}`
}
async function current(code: string) {
  const workbench = await governance.getTtsGovernanceWorkbench('test', actor())
  const provider = workbench.providers.find((row) => row.code === code)
  if (!provider) throw new Error('Missing current provider')
  return {
    workbench,
    provider,
    voices: workbench.voices.filter((row) => row.providerVersionId === provider.id),
  }
}

describe('speech preset and reference voice lifecycle', () => {
  it('requires explicit retry after a rejected enrollment and quarantines an abandoned submission', async () => {
    const sample = await reference('rejected-enrollment')
    const cloud = await createService('qwen', {
      mode: 'reference',
      displayName: '失败重试',
      referenceAssetId: sample.id,
    })
    const voice = cloud.voices[0]
    if (!voice?.preparationId) throw new Error('Missing preparation')
    const { TtsProviderError } = await import('@/modules/content/tts/provider-error')
    const client = {
      createVoice: vi
        .fn()
        .mockRejectedValueOnce(
          new TtsProviderError({
            message: 'Rejected',
            code: 'TTS_HTTP_400',
            category: 'invalid_request',
            retryable: false,
          }),
        )
        .mockResolvedValue('retried-clone'),
      queryVoice: vi
        .fn()
        .mockResolvedValue({ status: 'OK', target_model: 'qwen-audio-3.1-tts-flash' }),
    }
    expect(
      await preparation.processNextTtsVoicePreparation({ client: () => client }),
    ).toMatchObject({ status: 'failed' })
    expect(
      await preparation.processNextTtsVoicePreparation({ client: () => client }),
    ).toMatchObject({ status: 'idle' })
    expect((await current(cloud.provider.code)).voices[0]?.referenceAssetId).toBe(sample.id)
    await preparation.retryTtsVoicePreparation(voice.id, undefined, actor())
    expect(
      await preparation.processNextTtsVoicePreparation({ client: () => client }),
    ).toMatchObject({ status: 'ready' })
    expect(client.createVoice).toHaveBeenCalledTimes(2)
    await governance.archiveTtsProvider({ providerVersionId: cloud.id }, actor())

    const abandoned = await createService('qwen', {
      mode: 'reference',
      displayName: '中断提交',
      referenceAssetId: sample.id,
    })
    const abandonedVoice = abandoned.voices[0]
    if (!abandonedVoice?.preparationId) throw new Error('Missing preparation')
    await sql`update tts_voice_preparations set state='submitting',lease_until=now()-interval '5 minutes' where id=${abandonedVoice.preparationId}`
    expect(
      await preparation.processNextTtsVoicePreparation({ client: () => client }),
    ).toMatchObject({ status: 'idle' })
    expect((await current(abandoned.provider.code)).voices[0]?.preparationState).toBe('unknown')
    expect(client.createVoice).toHaveBeenCalledTimes(2)
    await governance.archiveTtsProvider({ providerVersionId: abandoned.id }, actor())
  })
  it('preserves the active local service while saving cloud connections; keeps files private', async () => {
    const local = await createService('local', {
      mode: 'direct',
      displayName: '本地青年音',
      supplierVoiceId: 'designed-us',
    })
    await check(local.id)
    await governance.setTtsProviderAvailability(
      { providerVersionId: local.id, enabled: true },
      actor(),
    )
    const sample = await reference('mimo-first')
    const cloud = await createService('mimo', {
      mode: 'reference',
      displayName: '青年音克隆',
      referenceAssetId: sample.id,
    })
    await check(cloud.id)
    const state = await current(local.provider.code)
    expect(state.provider.status).toBe('active')
    expect(state.workbench.providers.find((row) => row.id === cloud.id)?.status).toBe('inactive')
    expect(JSON.stringify(state.workbench)).not.toContain('integration-secret-never-real')
    expect(JSON.stringify(state.workbench)).not.toContain('tts-references/')
    await expect(
      assets.uploadTtsReference(
        { bytes: createDeterministicFakeWav('no'), mimeType: 'audio/wav', fileName: 'no.wav' },
        { ...actor(), role: 'editor' },
      ),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
  })

  it('saves the edit drawer: validates the voice first, then the connection, then adds the voice', async () => {
    const local = await createService('local', {
      mode: 'direct',
      displayName: '本地青年音',
      supplierVoiceId: 'designed-us',
    })
    const connection = { presetId: 'local', remark: '', baseUrl: 'http://192.168.1.20:8808' }
    const moved = { ...connection, baseUrl: 'http://192.168.1.21:8808' }
    await expect(
      management.saveSpeechService(local.id, { connection }, actor()),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    // An invalid voice stops the save before the connection is touched.
    await expect(
      management.saveSpeechService(
        local.id,
        { connection: moved, voice: { mode: 'direct', displayName: '', accent: 'american' } },
        actor(),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    expect((await current(local.provider.code)).provider.id).toBe(local.id)

    const voiceOnly = await management.saveSpeechService(
      local.id,
      {
        connection,
        voice: {
          mode: 'direct',
          displayName: '英式旁白',
          supplierVoiceId: 'gb',
        },
      },
      actor(),
    )
    expect(voiceOnly.requiresCheck).toBe(false)
    const both = await management.saveSpeechService(
      voiceOnly.id,
      {
        connection: moved,
        voice: {
          mode: 'direct',
          displayName: '第三音色',
          supplierVoiceId: 'us2',
        },
      },
      actor(),
    )
    expect(both.requiresCheck).toBe(true)
    const state = await current(local.provider.code)
    expect(state.provider).toMatchObject({ id: both.id, baseUrl: 'http://192.168.1.21:8808' })
    expect(state.voices.map((voice) => voice.displayName).sort()).toEqual(
      ['本地青年音', '第三音色', '英式旁白'].sort(),
    )
  })

  it('freezes the original model/reference and keeps executing it after replacement and deletion', async () => {
    const sample = await reference('original')
    const cloud = await createService('mimo', {
      mode: 'reference',
      displayName: '稳定音色',
      referenceAssetId: sample.id,
    })
    await check(cloud.id)
    await governance.setTtsProviderAvailability(
      { providerVersionId: cloud.id, enabled: true },
      actor(),
    )
    const parameters = await import('@/modules/system-parameters/service')
    await parameters.saveAccentVoices(
      actor(),
      {
        american: { providerCode: cloud.provider.code, voiceCode: cloud.voices[0]?.voiceCode },
        british: null,
      },
      (await parameters.listAccentVoiceSettings(actor())).revision,
    )
    const frozen = (await governance.resolveActiveTtsExecution('test', ['american'], actor()))
      .snapshot
    expect(frozen).toMatchObject({
      schemaVersion: 'tts-execution-snapshot.v4',
      voices: [
        {
          synthesisModel: 'mimo-v2.5-tts-voiceclone',
          reference: { assetId: sample.id, sha256: sample.sha256 },
        },
      ],
    })
    const replacement = await reference('replacement')
    await management.saveSpeechVoice(
      cloud.id,
      {
        mode: 'reference',
        displayName: '稳定音色',
        referenceAssetId: replacement.id,
      },
      actor(),
      cloud.voices[0]?.id,
    )
    const updated = await current(cloud.provider.code)
    expect(updated.provider.status).toBe('active')
    expect(updated.voices[0]?.version).toBe(2)
    expect(updated.voices[0]?.referenceAssetId).toBe(replacement.id)
    const newest = (await governance.resolveActiveTtsExecution('test', ['american'], actor()))
      .snapshot
    expect(newest).toMatchObject({ voices: [{ reference: { assetId: replacement.id } }] })
    await governance.archiveTtsProvider({ providerVersionId: updated.provider.id }, actor())
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        id: 'frozen-call',
        choices: [
          {
            message: {
              audio: {
                data: Buffer.from(createDeterministicFakeWav('output')).toString('base64'),
              },
            },
          },
        ],
      }),
    )
    const provider = await runtime.resolveTtsProviderForExecution(frozen)
    if (frozen.schemaVersion !== 'tts-execution-snapshot.v4' || !frozen.voices[0])
      throw new Error('Invalid snapshot')
    await provider.synthesize({
      requestId: 'old-job',
      text: 'Hello.',
      language: 'en',
      voiceCode: frozen.voices[0].supplierVoiceId ?? frozen.voices[0].voiceCode,
      voiceIdentity: {
        providerCode: frozen.provider.providerCode,
        voiceCode: frozen.voices[0].voiceCode,
        voiceVersionId: frozen.voices[0].voiceVersionId,
      },
    })
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).audio.voice).toBe(
      (await assets.loadTtsReference(sample.id)).dataUri,
    )
    fetcher.mockRestore()
    await expect(assets.loadTtsReference(sample.id, '0'.repeat(64))).rejects.toMatchObject({
      code: 'INVALID_STATE',
    })
    await expect(
      management.saveSpeechVoice(
        cloud.id,
        { mode: 'direct', displayName: 'stale', supplierVoiceId: 'id' },
        actor(),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
  })

  it('clones a Fish voice with its reference text and chosen model, and freezes both', async () => {
    const sample = await reference('fish-reference')
    await expect(
      createService('fish', {
        mode: 'reference',
        displayName: '美式青年音',
        referenceAssetId: sample.id,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    const cloud = await createService('fish', {
      mode: 'reference',
      displayName: '美式青年音',
      referenceAssetId: sample.id,
      referenceText: 'The tour starts at nine.',
      synthesisModel: 's3-pro-free',
    })
    expect(cloud.provider).toMatchObject({
      adapterKey: 'fish-audio-tts',
      baseUrl: 'https://api.fish.audio',
    })
    expect(cloud.voices[0]).toMatchObject({
      synthesisModel: 's3-pro-free',
      referenceText: 'The tour starts at nine.',
    })
    await expect(
      sql`update tts_voice_versions set mode = 'direct', reference_asset_id = null where id = ${cloud.voices[0]?.id ?? ''}`,
    ).rejects.toThrow(/tts_voice_versions_reference_text/)
    await check(cloud.id)
    await governance.setTtsProviderAvailability(
      { providerVersionId: cloud.id, enabled: true },
      actor(),
    )
    const parameters = await import('@/modules/system-parameters/service')
    await parameters.saveAccentVoices(
      actor(),
      {
        american: { providerCode: cloud.provider.code, voiceCode: cloud.voices[0]?.voiceCode },
        british: null,
      },
      (await parameters.listAccentVoiceSettings(actor())).revision,
    )
    const frozen = (await governance.resolveActiveTtsExecution('test', ['american'], actor()))
      .snapshot
    expect(frozen).toMatchObject({
      voices: [
        {
          supplierVoiceId: null,
          synthesisModel: 's3-pro-free',
          reference: { assetId: sample.id, text: 'The tour starts at nine.' },
        },
      ],
    })
    const { encodeWavToMp3 } = await import('@/modules/content/tts/mp3-encoder')
    const { decode } = await import('@msgpack/msgpack')
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(new Uint8Array(encodeWavToMp3(createDeterministicFakeWav('fish', 24_000)))),
      )
    const provider = await runtime.resolveTtsProviderForExecution(frozen)
    if (frozen.schemaVersion !== 'tts-execution-snapshot.v4' || !frozen.voices[0])
      throw new Error('Invalid snapshot')
    const result = await provider.synthesize({
      requestId: 'fish-job',
      text: 'table',
      language: 'en',
      voiceCode: frozen.voices[0].supplierVoiceId ?? frozen.voices[0].voiceCode,
      voiceIdentity: {
        providerCode: frozen.provider.providerCode,
        voiceCode: frozen.voices[0].voiceCode,
        voiceVersionId: frozen.voices[0].voiceVersionId,
      },
    })
    expect(result.mimeType).toBe('audio/mpeg')
    const [, init] = fetcher.mock.calls[0] ?? []
    expect(init?.headers).toMatchObject({ model: 's3-pro-free' })
    expect(decode(init?.body as Uint8Array)).toMatchObject({
      // A bare word goes to Fish as a capitalized word with a full stop (fishAudioText).
      text: 'Table.',
      references: [
        {
          audio: (await assets.loadTtsReference(sample.id)).bytes,
          text: 'The tour starts at nine.',
        },
      ],
    })
    fetcher.mockRestore()
    await management.saveSpeechVoice(
      cloud.id,
      {
        mode: 'reference',
        displayName: '美式青年音',
        referenceAssetId: sample.id,
        referenceText: 'The tour starts at nine.',
        synthesisModel: 's3-pro',
      },
      actor(),
      cloud.voices[0]?.id,
    )
    const updated = await current(cloud.provider.code)
    expect(updated.voices[0]).toMatchObject({ version: 2, synthesisModel: 's3-pro' })
    await expect(
      management.saveSpeechVoice(
        updated.provider.id,
        {
          mode: 'reference',
          displayName: '美式青年音',
          referenceAssetId: sample.id,
          referenceText: 'The tour starts at nine.',
          synthesisModel: 's1',
        },
        actor(),
        updated.voices[0]?.id,
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    await governance.setTtsProviderAvailability(
      { providerVersionId: updated.provider.id, enabled: false },
      actor(),
    )
  })

  it('prepares Qwen once, waits for readiness and never activates the service', async () => {
    const sample = await reference('qwen-pending')
    const cloud = await createService('qwen', {
      mode: 'reference',
      displayName: 'Qwen 青年音',
      referenceAssetId: sample.id,
    })
    const voice = cloud.voices[0]
    if (!voice?.preparationId) throw new Error('Missing preparation')
    const client = {
      createVoice: vi.fn().mockResolvedValue('created-clone'),
      queryVoice: vi
        .fn()
        .mockResolvedValueOnce({ status: 'DEPLOYING', target_model: 'qwen-audio-3.1-tts-flash' })
        .mockResolvedValue({ status: 'OK', target_model: 'qwen-audio-3.1-tts-flash' }),
    }
    expect(
      await preparation.processNextTtsVoicePreparation({ client: () => client }),
    ).toMatchObject({ status: 'preparing' })
    await poll(voice.preparationId)
    const results = await Promise.all([
      preparation.processNextTtsVoicePreparation({ client: () => client }),
      preparation.processNextTtsVoicePreparation({ client: () => client }),
    ])
    expect(results.map((row) => row.status)).toContain('ready')
    expect(client.createVoice).toHaveBeenCalledTimes(1)
    const state = await current(cloud.provider.code)
    expect(state.provider.status).toBe('inactive')
    expect(state.voices[0]?.preparationState).toBe('ready')
    await check(cloud.id)
    await governance.setTtsProviderAvailability(
      { providerVersionId: cloud.id, enabled: true },
      actor(),
    )
    const parameters = await import('@/modules/system-parameters/service')
    await parameters.saveAccentVoices(
      actor(),
      {
        american: { providerCode: cloud.provider.code, voiceCode: cloud.voices[0]?.voiceCode },
        british: null,
      },
      (await parameters.listAccentVoiceSettings(actor())).revision,
    )
    expect(
      (await governance.resolveActiveTtsExecution('test', ['american'], actor())).snapshot,
    ).toMatchObject({ voices: [{ supplierVoiceId: 'created-clone' }] })
    // Connection-account changes enroll a fresh remote identity instead of reusing another account's voice.
    const updated = await management.updateSpeechConnection(
      cloud.id,
      {
        presetId: 'qwen',
        workspace: 'newworkspace',
        credentials: 'different-secret-token',
        allowedEnvironments: ['test'],
      },
      actor(),
    )
    expect((await current(cloud.provider.code)).voices[0]?.preparationId).not.toBe(
      voice.preparationId,
    )
    await governance.archiveTtsProvider({ providerVersionId: updated.id }, actor())
  })

  it('does not resubmit an uncertain create; recovers only by querying an explicit supplier identity', async () => {
    const sample = await reference('qwen-unknown')
    const cloud = await createService('qwen', {
      mode: 'reference',
      displayName: '未知结果',
      referenceAssetId: sample.id,
    })
    const voice = cloud.voices[0]
    if (!voice?.preparationId) throw new Error('Missing preparation')
    const client = {
      createVoice: vi.fn().mockRejectedValue(new Error('Connection lost')),
      queryVoice: vi
        .fn()
        .mockResolvedValue({ status: 'OK', target_model: 'qwen-audio-3.1-tts-flash' }),
    }
    expect(
      await preparation.processNextTtsVoicePreparation({ client: () => client }),
    ).toMatchObject({ status: 'unknown' })
    await poll(voice.preparationId)
    expect(
      await preparation.processNextTtsVoicePreparation({ client: () => client }),
    ).toMatchObject({ status: 'idle' })
    await expect(
      preparation.retryTtsVoicePreparation(voice.id, undefined, actor()),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
    await preparation.retryTtsVoicePreparation(voice.id, 'recovered-clone', actor())
    expect(
      await preparation.processNextTtsVoicePreparation({ client: () => client }),
    ).toMatchObject({ status: 'ready' })
    expect(client.createVoice).toHaveBeenCalledTimes(1)
    expect(client.queryVoice).toHaveBeenCalledWith('recovered-clone', undefined)
    expect((await current(cloud.provider.code)).provider.status).toBe('inactive')
    await governance.archiveTtsProvider({ providerVersionId: cloud.id }, actor())
  })

  it('retains referenced input audio during generated-media cleanup and removes only abandoned uploads', async () => {
    const unused = await reference('unused')
    const retained = await reference('retained')
    const cloud = await createService('mimo', {
      mode: 'reference',
      displayName: '保留参考',
      referenceAssetId: retained.id,
    })
    await governance.archiveTtsProvider({ providerVersionId: cloud.id }, actor())
    await sql`update tts_reference_assets set created_at='2025-01-01' where id=any(${[unused.id, retained.id]}::uuid[])`
    const cleanup = await import('../scripts/storage/maintenance')
    const result = await cleanup.runStorageCleanup({ storage, now: new Date('2026-11-03') })
    expect(result.referencesDeleted).toBe(1)
    await expect(assets.loadTtsReference(unused.id)).rejects.toMatchObject({
      code: 'INVALID_STATE',
    })
    await expect(assets.loadTtsReference(retained.id)).resolves.toMatchObject({
      asset: { id: retained.id },
    })
  })
})
