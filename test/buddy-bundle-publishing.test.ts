import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import reference from './fixtures/buddy-wall-peek.json'

const python = process.platform === 'win32' ? 'python' : 'python3'

describe('generic buddy bundle publishing', () => {
  it('publishes immutable advanced forms and rejects invalid masters and derived layers', () => {
    const output = execFileSync(python, ['test/fixtures/check-buddy-publishing.py'], {
      encoding: 'utf8',
      timeout: 120_000,
    })
    expect(output).toContain('Published 16 buddy bundles')
    expect(output).toContain('Checked 16 buddy bundles')
    expect(output).toContain('Rejected all invalid master and bundle mutations')
  }, 120_000)

  it('matches prototype-produced wall geometry for both natural corners', async () => {
    const registry = JSON.parse(
      await readFile('src/modules/buddy-assets/registry.generated.json', 'utf8'),
    )
    function compare(actual: unknown, expected: unknown) {
      if (typeof expected === 'number') {
        expect(actual).toBeTypeOf('number')
        expect(Math.abs(Number(actual) - expected)).toBeLessThan(0.001)
      } else if (expected && typeof expected === 'object') {
        expect(Object.keys(actual as object).sort()).toEqual(Object.keys(expected).sort())
        for (const [key, value] of Object.entries(expected)) {
          compare((actual as Record<string, unknown>)[key], value)
        }
      } else {
        expect(actual).toBe(expected)
      }
    }
    for (const [id, entrance] of Object.entries(reference.bundles)) {
      const [buddyId, form] = id.split('/')
      const bundle = registry.bundles.find(
        (candidate: { buddyId: string; form: string }) =>
          candidate.buddyId === buddyId && candidate.form === form,
      )
      const published = JSON.parse(
        await readFile(
          `public/buddy-assets/${buddyId}/${form}/${bundle.version}/manifest.json`,
          'utf8',
        ),
      )
      compare(published.entrance, entrance)
    }
  })
})
