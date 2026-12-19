import { execFileSync } from 'node:child_process'
import { it } from 'vitest'

it('enforces the commit message rules', () => {
  execFileSync(process.execPath, ['--test', 'test/commit-message-check.test.mjs'], {
    stdio: 'pipe',
  })
})
