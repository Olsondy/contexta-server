import { execFileSync } from 'node:child_process'
import { it } from 'vitest'

it('enforces the release builder image retention rules', () => {
  execFileSync(process.execPath, ['--test', 'test/release-image-retention.test.mjs'], {
    stdio: 'pipe',
  })
})
