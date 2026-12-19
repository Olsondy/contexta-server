import { z } from 'zod'

export const resourceStoragePurposes = [
  { key: 'content', label: '内容音频与交换文件' },
  { key: 'tts_reference', label: '语音参考音频' },
  { key: 'learner_avatar', label: '学习者上传头像' },
  { key: 'avatar_preset', label: '学习者预设头像' },
  { key: 'share_image', label: '单题挑战分享图' },
] as const

export const storagePurposeSchema = z.enum([
  'content',
  'tts_reference',
  'learner_avatar',
  'avatar_preset',
  'share_image',
])
export type StoragePurpose = z.infer<typeof storagePurposeSchema>
export const storageBackendSchema = z.enum(['local', 's3'])
export type StorageBackend = z.infer<typeof storageBackendSchema>
export const storageRoutingOverridesSchema = z.partialRecord(
  storagePurposeSchema,
  storageBackendSchema,
)
export type StorageRoutingOverrides = z.infer<typeof storageRoutingOverridesSchema>

export function resolveResourceStorageBackend(
  purpose: StoragePurpose,
  overrides: unknown,
  environment: 'local' | 'test' | 'staging' | 'production',
  defaultBackend: StorageBackend | 'fake',
): StorageBackend | 'fake' {
  storagePurposeSchema.parse(purpose)
  const checked = storageRoutingOverridesSchema.parse(overrides)
  if (defaultBackend === 'fake' && environment !== 'test') {
    throw new Error('Fake storage is restricted to test')
  }
  return checked[purpose] ?? defaultBackend
}
