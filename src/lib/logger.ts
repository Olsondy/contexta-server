import pino from 'pino'

const level = process.env.LOG_LEVEL ?? 'info'

export const logger = pino({
  level,
  base: {
    service: 'contexta-server',
    environment: process.env.APP_ENV ?? 'local',
  },
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      '*.accessToken',
      '*.refreshToken',
      '*.code',
      '*.verificationCode',
    ],
    censor: '[REDACTED]',
  },
})
