import { execFileSync } from 'node:child_process'
import { it } from 'vitest'

it('enforces the release builder asset retention rules', () => {
  execFileSync(process.execPath, ['--test', 'test/release-asset-retention.test.mjs'], {
    stdio: 'pipe',
  })
})
