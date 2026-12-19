import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

process.env.TZ = 'Asia/Shanghai'

const projectRoot = path.dirname(fileURLToPath(import.meta.url))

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
      'test/setup-unit-environment.ts',
      'test/setup-business-calendar.ts',
      'test/setup-render-fonts.ts',
    ],
    include: ['test/**/*.test.{ts,tsx}'],
    exclude: ['test/**/*.integration.test.ts'],
    passWithNoTests: false,
  },
})
