import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import { defineConfig } from 'vitest/config'
import { LOCAL_DATABASE_ENV_FILE, readLocalDatabaseEnv } from './scripts/db/local-database-env'

const projectRoot = path.dirname(fileURLToPath(import.meta.url))

/**
 * Integration tests write and delete real rows, so they only run against the dedicated test
 * database created by `pnpm db:bootstrap:test`, never against the development database.
 */
function integrationTestEnvironment(): Record<string, string> {
  const testEnvPath = path.resolve(projectRoot, '.env.test.local')
  if (!existsSync(testEnvPath)) {
    throw new Error('Integration tests need .env.test.local; run `pnpm db:bootstrap:test` first.')
  }
  const testEnv = dotenv.parse(readFileSync(testEnvPath))
  const developmentEnvPath = path.resolve(projectRoot, '.env')
  const developmentUrl = existsSync(developmentEnvPath)
    ? dotenv.parse(readFileSync(developmentEnvPath)).DATABASE_URL
    : undefined
  const developmentDatabase =
    readLocalDatabaseEnv(path.resolve(projectRoot, LOCAL_DATABASE_ENV_FILE))
      .CONTEXTA_DATABASE_NAME ??
    (developmentUrl ? new URL(developmentUrl).pathname.slice(1) : undefined)
  if (!testEnv.CONTEXTA_DATABASE_NAME || !testEnv.DATABASE_URL) {
    throw new Error('.env.test.local is incomplete; rerun `pnpm db:bootstrap:test`.')
  }
  if (testEnv.CONTEXTA_DATABASE_NAME === developmentDatabase) {
    throw new Error('.env.test.local points at the development database; refusing to run.')
  }
  return testEnv
}

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(projectRoot, 'src'),
      'server-only': path.resolve(projectRoot, 'node_modules/server-only/empty.js'),
    },
  },
  test: {
    environment: 'node',
    setupFiles: [
      'test/setup-isolated-database.ts',
      'test/setup-business-calendar.ts',
      'test/setup-render-fonts.ts',
    ],
    include: ['test/**/*.integration.test.ts'],
    // Injected before test files load; test files use only these database credentials.
    // Manual audio jobs in these tests run on mock audio rather than a governed voice service.
    env: {
      ...integrationTestEnvironment(),
      PROVIDER_SECRET_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
      TTS_FAKE_AUDIO_ENABLED: 'true',
      TZ: 'Asia/Shanghai',
    },
    // Each integration file creates its own least-privilege PostgreSQL clients.
    // Keep files serial so the role connection limit remains representative of
    // production instead of being exhausted by Vitest worker pools.
    fileParallelism: false,
    sequence: {
      concurrent: false,
    },
    // Real-database tests do ordinary work that takes seconds (an audio job writes about 22
    // slots), so Vitest's 5 s unit-test default fails them on slower machines (#293).
    testTimeout: 30_000,
  },
})
