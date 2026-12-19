import { isAbsolute } from 'node:path'
import { z } from 'zod'

function httpOriginSchema(name: string) {
  return z.url().refine(
    (value) => {
      const url = new URL(value)
      return (
        (url.protocol === 'http:' || url.protocol === 'https:') &&
        url.origin === value &&
        !url.username &&
        !url.password
      )
    },
    { message: `${name} must be an exact HTTP origin without path, query, or fragment` },
  )
}

const envSchema = z.object({
  APP_ENV: z.enum(['local', 'test', 'staging', 'production']).default('local'),
  DATABASE_URL: z
    .string()
    .url({ error: 'DATABASE_URL must be a valid URL' })
    .refine((value) => value.startsWith('postgres://') || value.startsWith('postgresql://'), {
      message: 'DATABASE_URL must use the postgres or postgresql protocol',
    }),
  DATABASE_MAX_CONNECTIONS: z.coerce.number().int().min(1).max(50).default(10),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  BETTER_AUTH_URL: z.string().url().default('http://127.0.0.1:3100'),
  BETTER_AUTH_SECRET: z.string().min(32),
  PROVIDER_SECRET_ENCRYPTION_KEY: z
    .string()
    .refine((value) => Buffer.from(value, 'base64').length === 32, {
      message: 'PROVIDER_SECRET_ENCRYPTION_KEY must be a 32-byte Base64 value',
    })
    .optional(),
  LEARNER_IDENTITY_SECRET_KEY: z
    .string()
    .refine((value) => Buffer.from(value, 'base64').length === 32, {
      message: 'LEARNER_IDENTITY_SECRET_KEY must be a 32-byte Base64 value',
    })
    .optional(),
  CLIENT_API_ORIGIN: httpOriginSchema('CLIENT_API_ORIGIN').optional(),
  CLIENT_H5_ORIGIN: httpOriginSchema('CLIENT_H5_ORIGIN').optional(),
  CLIENT_H5_QQ_CALLBACK_URL: z.url().optional(),
  WECHAT_MINI_APP_ID: z.string().trim().min(1).optional(),
  WECHAT_MINI_APP_SECRET: z.string().trim().min(1).optional(),
  WECHAT_VIRTUAL_PAYMENT_ENABLED: z.boolean().default(false),
  WECHAT_VIRTUAL_PAYMENT_ENVIRONMENT: z.enum(['sandbox', 'production']).default('sandbox'),
  WECHAT_VIRTUAL_PAYMENT_OFFER_ID: z.string().trim().min(1).optional(),
  WECHAT_VIRTUAL_PAYMENT_SANDBOX_APP_KEY: z.string().min(1).optional(),
  WECHAT_VIRTUAL_PAYMENT_PRODUCTION_APP_KEY: z.string().min(1).optional(),
  WECHAT_MESSAGE_TOKEN: z.string().min(1).optional(),
  WECHAT_MESSAGE_ENCODING_AES_KEY: z
    .string()
    .regex(/^[A-Za-z0-9+/]{43}$/)
    .optional(),
  QQ_CONNECT_APP_ID: z.string().trim().min(1).optional(),
  QQ_CONNECT_APP_KEY: z.string().trim().min(1).optional(),
  QQ_OAUTH_CALLBACK_URL: z.url().optional(),
  CONTENT_GENERATION_MOCK: z.coerce.boolean().default(true),
  // Makes every audio task use mock audio instead of the active voice service (ADR 0077).
  TTS_FAKE_AUDIO_ENABLED: z.boolean().default(false),
  // Opens learner avatar uploads once a Client that reads custom avatars is out (ADR 0076).
  LEARNER_AVATAR_UPLOAD_ENABLED: z.boolean().default(false),
  BADGE_ASSETS_LOCAL_ROOT: z.string().trim().min(1).default('.local/badge-assets'),
  // ip2region xdb files for login locations (ADR 0072); missing files leave locations empty.
  IP_REGION_DATA_DIR: z.string().trim().min(1).default('.local/ip2region'),
  OBJECT_STORAGE_BACKEND: z.enum(['local', 's3', 'fake']),
  OBJECT_STORAGE_LOCAL_ROOT: z.string().trim().min(1).default('.local/object-storage'),
  OBJECT_STORAGE_ENDPOINT: httpOriginSchema('OBJECT_STORAGE_ENDPOINT').optional(),
  // Backend-network origin for server-side object calls (e.g. http://contexta-garage:3900).
  OBJECT_STORAGE_INTERNAL_ENDPOINT: httpOriginSchema('OBJECT_STORAGE_INTERNAL_ENDPOINT').optional(),
  OBJECT_STORAGE_REGION: z.string().trim().min(1).optional(),
  OBJECT_STORAGE_MEDIA_BUCKET: z.string().trim().min(1).optional(),
  OBJECT_STORAGE_MEDIA_ACCESS_KEY_ID: z.string().trim().min(1).optional(),
  OBJECT_STORAGE_MEDIA_SECRET_ACCESS_KEY: z.string().trim().min(1).optional(),
  OBJECT_STORAGE_TRANSFER_BUCKET: z.string().trim().min(1).optional(),
  OBJECT_STORAGE_TRANSFER_ACCESS_KEY_ID: z.string().trim().min(1).optional(),
  OBJECT_STORAGE_TRANSFER_SECRET_ACCESS_KEY: z.string().trim().min(1).optional(),
  OBJECT_STORAGE_GET_URL_TTL_SECONDS: z.coerce.number().int().min(1).max(3_600).default(300),
  OBJECT_STORAGE_PUT_URL_TTL_SECONDS: z.coerce.number().int().min(1).max(3_600).default(300),
  OBJECT_STORAGE_WRITE_STATE_FILE: z.string().trim().min(1).optional(),
})

export type ServerEnvironment = z.infer<typeof envSchema>

let cachedEnvironment: ServerEnvironment | undefined

export function getServerEnvironment(): ServerEnvironment {
  if (cachedEnvironment) return cachedEnvironment

  const appEnvironment = process.env.APP_ENV ?? 'local'
  const databaseUrl = process.env.DATABASE_URL

  cachedEnvironment = envSchema.parse({
    ...process.env,
    APP_ENV: appEnvironment,
    DATABASE_URL: databaseUrl,
    BETTER_AUTH_URL: process.env.BETTER_AUTH_URL ?? 'http://127.0.0.1:3100',
    BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
    CONTENT_GENERATION_MOCK:
      process.env.CONTENT_GENERATION_MOCK === undefined
        ? appEnvironment !== 'production'
        : process.env.CONTENT_GENERATION_MOCK === 'true',
    TTS_FAKE_AUDIO_ENABLED: process.env.TTS_FAKE_AUDIO_ENABLED === 'true',
    LEARNER_AVATAR_UPLOAD_ENABLED: process.env.LEARNER_AVATAR_UPLOAD_ENABLED === 'true',
    WECHAT_VIRTUAL_PAYMENT_ENABLED: process.env.WECHAT_VIRTUAL_PAYMENT_ENABLED === 'true',
    OBJECT_STORAGE_BACKEND:
      process.env.OBJECT_STORAGE_BACKEND ??
      (appEnvironment === 'test' ? 'fake' : appEnvironment === 'local' ? 'local' : 's3'),
  })
  const isDeployedEnvironment =
    cachedEnvironment.APP_ENV === 'staging' || cachedEnvironment.APP_ENV === 'production'
  if (
    isDeployedEnvironment &&
    (!process.env.BADGE_ASSETS_LOCAL_ROOT ||
      !cachedEnvironment.BADGE_ASSETS_LOCAL_ROOT.startsWith('/'))
  ) {
    throw new Error(
      'BADGE_ASSETS_LOCAL_ROOT must be an explicit absolute persistent mount path in deployed environments',
    )
  }
  if (isDeployedEnvironment && cachedEnvironment.CONTENT_GENERATION_MOCK) {
    throw new Error(`CONTENT_GENERATION_MOCK must be false in ${cachedEnvironment.APP_ENV}`)
  }
  if (cachedEnvironment.APP_ENV === 'production' && cachedEnvironment.TTS_FAKE_AUDIO_ENABLED) {
    throw new Error('TTS_FAKE_AUDIO_ENABLED must be false in production')
  }
  if (
    isDeployedEnvironment &&
    (!process.env.OBJECT_STORAGE_LOCAL_ROOT ||
      !isAbsolute(cachedEnvironment.OBJECT_STORAGE_LOCAL_ROOT))
  ) {
    throw new Error(
      `OBJECT_STORAGE_LOCAL_ROOT must be an explicit absolute persistent mount in ${cachedEnvironment.APP_ENV}`,
    )
  }
  if (cachedEnvironment.OBJECT_STORAGE_BACKEND === 'fake' && cachedEnvironment.APP_ENV !== 'test') {
    throw new Error('OBJECT_STORAGE_BACKEND=fake is restricted to test')
  }
  if (isDeployedEnvironment) {
    const requiredObjectStorageKeys = [
      'OBJECT_STORAGE_ENDPOINT',
      'OBJECT_STORAGE_REGION',
      'OBJECT_STORAGE_MEDIA_BUCKET',
      'OBJECT_STORAGE_MEDIA_ACCESS_KEY_ID',
      'OBJECT_STORAGE_MEDIA_SECRET_ACCESS_KEY',
      'OBJECT_STORAGE_TRANSFER_BUCKET',
      'OBJECT_STORAGE_TRANSFER_ACCESS_KEY_ID',
      'OBJECT_STORAGE_TRANSFER_SECRET_ACCESS_KEY',
    ] as const
    const missing = requiredObjectStorageKeys.filter((key) => !cachedEnvironment?.[key])
    if (missing.length > 0) {
      throw new Error(`Missing required object storage configuration: ${missing.join(', ')}`)
    }
    if (
      isDeployedEnvironment &&
      new URL(cachedEnvironment.OBJECT_STORAGE_ENDPOINT ?? '').protocol !== 'https:'
    ) {
      throw new Error(`OBJECT_STORAGE_ENDPOINT must use HTTPS in ${cachedEnvironment.APP_ENV}`)
    }
    if (isDeployedEnvironment && !cachedEnvironment.OBJECT_STORAGE_WRITE_STATE_FILE) {
      throw new Error(`OBJECT_STORAGE_WRITE_STATE_FILE is required in ${cachedEnvironment.APP_ENV}`)
    }
  }
  if (isDeployedEnvironment) {
    const requiredClientAuthKeys = [
      'PROVIDER_SECRET_ENCRYPTION_KEY',
      'LEARNER_IDENTITY_SECRET_KEY',
      'CLIENT_API_ORIGIN',
      'WECHAT_MINI_APP_ID',
      'WECHAT_MINI_APP_SECRET',
    ] as const
    const missing = requiredClientAuthKeys.filter((key) => !cachedEnvironment?.[key])
    if (missing.length > 0) {
      throw new Error(
        `Missing required ${cachedEnvironment.APP_ENV} configuration: ${missing.join(', ')}`,
      )
    }

    const optionalH5QqKeys = [
      'CLIENT_H5_ORIGIN',
      'CLIENT_H5_QQ_CALLBACK_URL',
      'QQ_CONNECT_APP_ID',
      'QQ_CONNECT_APP_KEY',
      'QQ_OAUTH_CALLBACK_URL',
    ] as const
    const configuredH5QqKeys = optionalH5QqKeys.filter((key) => cachedEnvironment?.[key])
    if (configuredH5QqKeys.length > 0 && configuredH5QqKeys.length !== optionalH5QqKeys.length) {
      const missingH5QqKeys = optionalH5QqKeys.filter((key) => !cachedEnvironment?.[key])
      throw new Error(
        `Incomplete ${cachedEnvironment.APP_ENV} H5/QQ authentication configuration: ${missingH5QqKeys.join(', ')}`,
      )
    }

    for (const key of [
      'BETTER_AUTH_URL',
      'CLIENT_H5_ORIGIN',
      'CLIENT_API_ORIGIN',
      'CLIENT_H5_QQ_CALLBACK_URL',
      'QQ_OAUTH_CALLBACK_URL',
    ] as const) {
      const value = cachedEnvironment[key]
      if (value && new URL(value).protocol !== 'https:') {
        throw new Error(`${key} must use HTTPS in ${cachedEnvironment.APP_ENV}`)
      }
    }
  }
  if (
    cachedEnvironment.CLIENT_API_ORIGIN &&
    cachedEnvironment.QQ_OAUTH_CALLBACK_URL &&
    new URL(cachedEnvironment.QQ_OAUTH_CALLBACK_URL).origin !== cachedEnvironment.CLIENT_API_ORIGIN
  ) {
    throw new Error('QQ_OAUTH_CALLBACK_URL must use CLIENT_API_ORIGIN')
  }
  if (cachedEnvironment.QQ_OAUTH_CALLBACK_URL) {
    const callback = new URL(cachedEnvironment.QQ_OAUTH_CALLBACK_URL)
    if (
      callback.pathname !== '/api/v1/auth/qq/callback' ||
      callback.search ||
      callback.hash ||
      callback.username ||
      callback.password
    ) {
      throw new Error('QQ_OAUTH_CALLBACK_URL must be the fixed Client API callback route')
    }
  }
  if (
    cachedEnvironment.CLIENT_H5_ORIGIN &&
    cachedEnvironment.CLIENT_H5_QQ_CALLBACK_URL &&
    new URL(cachedEnvironment.CLIENT_H5_QQ_CALLBACK_URL).origin !==
      cachedEnvironment.CLIENT_H5_ORIGIN
  ) {
    throw new Error('CLIENT_H5_QQ_CALLBACK_URL must use CLIENT_H5_ORIGIN')
  }
  if (cachedEnvironment.CLIENT_H5_QQ_CALLBACK_URL) {
    const callback = new URL(cachedEnvironment.CLIENT_H5_QQ_CALLBACK_URL)
    if (callback.search || callback.hash || callback.username || callback.password) {
      throw new Error('CLIENT_H5_QQ_CALLBACK_URL must not contain credentials, query, or fragment')
    }
  }
  return cachedEnvironment
}
