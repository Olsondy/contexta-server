import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { SpeechConnectionForm, SpeechVoiceForm } from '@/components/speech-service-forms'
import {
  type TtsGovernanceWorkbenchDto,
  TtsProviderGovernancePanel,
} from '@/components/tts-provider-governance-panel'
import { speechPresets } from '@/modules/content/tts/speech-presets'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}))
vi.mock('@/app/dashboard/(protected)/settings/generation/tts-actions', () => ({
  archiveTtsProviderAction: vi.fn(),
  checkTtsProviderAction: vi.fn(),
  createTtsProviderAction: vi.fn(),
  removeTtsVoiceAction: vi.fn(),
  saveSpeechVoiceAction: vi.fn(),
  retrySpeechVoiceAction: vi.fn(),
  setTtsProviderAvailabilityAction: vi.fn(),
  saveSpeechServiceAction: vi.fn(),
}))

function fixture(canWrite: boolean): TtsGovernanceWorkbenchDto {
  const common = {
    validationStatus: 'passed' as const,
    validationSummary: null,
    validatedAt: null,
    validatedByAdminUserId: null,
    activatedAt: null,
    activatedByAdminUserId: null,
    createdByAdminUserId: 'admin',
    createdAt: new Date('2026-10-14T00:00:00Z'),
    allowedEnvironments: ['test'],
    version: 1,
    remark: null,
    mode: 'direct' as const,
    synthesisModel: null,
    referenceAssetId: null,
    referenceText: null,
    preparationId: null,
    preparationState: 'ready' as const,
    preparationError: null,
    reference: null,
  }
  return {
    canWrite,
    environment: 'test',
    providers: ['default', 'inactive'].map((code) => ({
      ...common,
      id: code,
      code,
      displayName: `${code} speech`,
      status: code === 'inactive' ? 'inactive' : 'active',
      adapterKey: 'fake',
      baseUrl: 'https://tts-fake.invalid',
      capabilities: { synthesis: true, languages: ['en'] },
      credentialsHint: 'test',
      credentialsEncryptionVersion: 1,
      credentialsUpdatedAt: common.createdAt,
      credentialsConfigured: true,
      archivedAt: null,
      latestConnection: null,
    })),
    voices: [
      ...['default', 'inactive'].map((code) => ({
        ...common,
        id: `${code}-voice`,
        providerCode: code,
        providerVersionId: code,
        voiceCode: 'reader',
        supplierVoiceId: 'reader',
        displayName: `${code} reader`,
        status: code === 'inactive' ? ('inactive' as const) : ('active' as const),
        language: 'en',
      })),
      {
        ...common,
        id: 'default-british-voice',
        providerCode: 'default',
        providerVersionId: 'default',
        voiceCode: 'narrator',
        supplierVoiceId: 'narrator',
        displayName: 'British narrator',
        status: 'active' as const,
        language: 'en',
      },
    ],
  }
}

describe('speech service management presentation', () => {
  it('offers a single connection/first-voice form with fixed presets and named credentials', () => {
    const html = renderToStaticMarkup(
      createElement(SpeechConnectionForm, {
        state: {},
        pending: false,
        formAction: vi.fn(),
      }),
    )
    expect(html.match(/<form\b/g)).toHaveLength(1)
    expect(html.match(/type="submit"/g)).toHaveLength(1)
    for (const label of [
      '小米 MiMo',
      '阿里云 Qwen',
      '本地语音服务',
      '首个音色',
      'SecretId',
      'SecretKey',
      'API Password',
    ])
      expect(html).toContain(label)
    expect(html).toContain('参考音频克隆')
    expect(html).not.toContain('开放环境')
    expect(html).not.toContain('name="code"')
    expect(html).not.toContain('name="modelId"')
    // The only free-text area is Fish's reference text; credentials stay named fields.
    expect(
      html.match(/<textarea\b[^>]*>/g)?.every((tag) => tag.includes('name="referenceText"')),
    ).not.toBe(false)
    expect(html).toContain('Fish Audio')
    expect(html).toContain('name="synthesisModel"')
  })

  it('keeps an existing reference playable and removable without requiring another upload', () => {
    const voice = fixture(true).voices[0]
    if (!voice) throw new Error('Missing voice fixture')
    const html = renderToStaticMarkup(
      createElement(SpeechVoiceForm, {
        preset: speechPresets[0],
        voice: {
          ...voice,
          mode: 'reference',
          reference: {
            id: 'reference-id',
            fileName: 'reference-sample.wav',
            durationMs: 4300,
            sha256: 'a'.repeat(64),
          },
        },
        state: {},
        pending: false,
        formAction: vi.fn(),
      }),
    )
    expect(html).toContain('reference-sample.wav')
    expect(html).toContain('4.3 秒')
    expect(html).toContain('试听参考音频')
    expect(html).toContain('替换')
    expect(html).toContain('移除')
    expect(html).toContain('name="referenceAssetId" value="reference-id"')
    expect(html).toContain('src="/dashboard/tts-references?id=reference-id"')
    expect(html.match(/<input[^>]+type="file"[^>]*>/)?.[0]).not.toContain('required')
    expect(html.match(/<audio[^>]*>/)?.[0]).not.toContain('controls')
    expect(html).toContain('测试试听')
    expect(html).toContain('可能产生费用')
  })

  it.each(speechPresets.filter((preset) => !preset.instantReferencePreview))(
    'does not offer an instant reference preview for $name',
    (preset) => {
      const voice = fixture(true).voices[0]
      if (!voice) throw new Error('Missing voice fixture')
      const html = renderToStaticMarkup(
        createElement(SpeechVoiceForm, {
          preset,
          voice: {
            ...voice,
            mode: 'reference',
            reference: {
              id: 'reference-id',
              fileName: 'reference-sample.wav',
              durationMs: 4300,
              sha256: 'a'.repeat(64),
            },
          },
          state: {},
          pending: false,
          formAction: vi.fn(),
        }),
      )
      expect(html).not.toContain('测试试听')
    },
  )

  it('only offers reference testing after an audio file has been uploaded', () => {
    const html = renderToStaticMarkup(
      createElement(SpeechVoiceForm, {
        preset: speechPresets[0],
        state: {},
        pending: false,
        formAction: vi.fn(),
      }),
    )
    expect(html).not.toContain('测试试听')
  })

  it('shows preparation state for pending cloud voices', () => {
    const data = fixture(true)
    data.providers = data.providers.map((row) => ({
      ...row,
      adapterKey: speechPresets[1].adapterKey,
      displayName: '阿里云 Qwen',
    }))
    data.voices = data.voices.map((row) => ({
      ...row,
      mode: 'reference',
      preparationState: 'preparing',
    }))
    const html = renderToStaticMarkup(createElement(TtsProviderGovernancePanel, { data }))
    expect(html).toContain('准备中')
    expect(html).toContain('克隆音色')
    // Adding a voice lives in the service's edit drawer, not on the card.
    expect(html).not.toContain('新增音色')
    expect(html).toContain('编辑</button>')
    expect(html).not.toContain('设为默认')
  })
  it('lists all voices in their service card without accent or default controls', () => {
    const html = renderToStaticMarkup(
      createElement(TtsProviderGovernancePanel, { data: fixture(true) }),
    )
    expect(html.match(/的更多操作/g)).toHaveLength(2)
    expect(html).toContain('default reader')
    expect(html).toContain('British narrator')
    expect(html).not.toContain('role="tab"')
    expect(html).not.toContain('设为默认')
    expect(html).not.toContain('默认音色')
  })

  it('marks only the service in use, legacy drafts included', () => {
    const data = fixture(true)
    data.providers = data.providers.map((row, index) =>
      index === 1 ? { ...row, status: 'draft' as const } : row,
    )
    const html = renderToStaticMarkup(createElement(TtsProviderGovernancePanel, { data }))
    expect(html).not.toContain('草稿')
    expect(html).not.toContain('已停用')
    expect(html.match(/使用中/g)).toHaveLength(1)
  })

  it('keeps the catalog readable without exposing any mutation controls to read-only users', () => {
    const html = renderToStaticMarkup(
      createElement(TtsProviderGovernancePanel, { data: fixture(false) }),
    )
    expect(html).toContain('inactive reader')
    expect(html).toContain('inactive speech')
    expect(html).not.toContain('默认音色')
    expect(html).not.toContain('的更多操作')
    expect(html).not.toContain('设为默认')
    expect(html).not.toContain('删除')
    expect(html).not.toContain('<form')
  })
})
