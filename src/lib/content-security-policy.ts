import type { ServerEnvironment } from '@/config/env'

export function createContentSecurityPolicy(
  environment: Pick<ServerEnvironment, 'APP_ENV' | 'OBJECT_STORAGE_ENDPOINT'>,
  isDevelopment: boolean,
): string {
  const isSecureDeployment =
    environment.APP_ENV === 'staging' || environment.APP_ENV === 'production'
  // The endpoint is an exact HTTP origin validated by getServerEnvironment.
  const mediaOrigin = environment.OBJECT_STORAGE_ENDPOINT

  return [
    "default-src 'self'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "object-src 'none'",
    `script-src 'self' 'unsafe-inline'${isDevelopment ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    // Cloned-voice previews use browser object URLs for the returned audio bytes.
    `media-src 'self' blob:${mediaOrigin ? ` ${mediaOrigin}` : ''}`,
    `connect-src 'self'${isSecureDeployment ? '' : ' ws:'}${mediaOrigin ? ` ${mediaOrigin}` : ''}`,
    ...(isSecureDeployment ? ['upgrade-insecure-requests'] : []),
  ].join('; ')
}
