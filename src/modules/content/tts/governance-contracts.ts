import { z } from 'zod'
import {
  governanceEnvironmentSchema,
  normalizeProviderBaseUrl,
} from '@/modules/content/generation/governance-contracts'

const codeSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u, '必须使用小写 kebab-case')

const voiceInputSchema = z.strictObject({
  voiceCode: codeSchema,
  supplierVoiceId: z.string().trim().min(1).max(240),
  displayName: z.string().trim().min(1).max(120),
  language: z.literal('en'),
  mode: z.enum(['direct', 'reference']).default('direct'),
  synthesisModel: z.string().min(1).max(120).nullable().default(null),
  referenceAssetId: z.uuid().nullable().default(null),
  referenceText: z.string().trim().min(1).max(500).nullable().default(null),
  preparationId: z.uuid().nullable().default(null),
})

export const ttsProviderVersionInputSchema = z.strictObject({
  code: codeSchema,
  displayName: z.string().trim().min(1).max(120),
  adapterKey: z.enum([
    'fake',
    'iflytek-webapi',
    'tencent-cloud-tts',
    'contexta-tts-provider',
    'mimo-tts',
    'qwen-audio-tts',
    'fish-audio-tts',
  ]),
  remark: z.string().trim().max(120).nullable().default(null),
  baseUrl: z.string().url().max(2_000).transform(normalizeProviderBaseUrl),
  allowedEnvironments: z.array(governanceEnvironmentSchema).min(1).max(4),
  credentials: z.string().trim().min(8).max(4_096),
  voices: z.array(voiceInputSchema).min(1).max(100),
})

export const ttsProviderSettingsInputSchema = ttsProviderVersionInputSchema
  .omit({ code: true, voices: true, credentials: true })
  .extend({
    providerVersionId: z.uuid(),
    credentials: z.string().trim().min(8).max(4_096).optional(),
  })

export const ttsProviderArchiveInputSchema = z.strictObject({ providerVersionId: z.uuid() })
export const ttsVoiceRemovalInputSchema = z.strictObject({
  providerVersionId: z.uuid(),
  voiceVersionId: z.uuid(),
})

export const ttsConnectionCheckInputSchema = z.strictObject({
  providerVersionId: z.uuid(),
  environment: governanceEnvironmentSchema,
})

export const ttsProviderAvailabilityInputSchema = z.strictObject({
  providerVersionId: z.uuid(),
  enabled: z.boolean(),
})

export type TtsProviderVersionInput = z.infer<typeof ttsProviderVersionInputSchema>
export type TtsGovernanceEnvironment = z.infer<typeof governanceEnvironmentSchema>

export type TtsConnectionProbe = (input: {
  adapterKey: TtsProviderVersionInput['adapterKey']
  baseUrl: string
  credentials: string
  environment: TtsGovernanceEnvironment
  voices: Array<{ supplierVoiceId: string }>
}) => Promise<{ status: 'passed' | 'failed'; latencyMs?: number; errorCode?: string }>
