import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomUuid } from '@/lib/client-uuid'

const v4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

afterEach(() => vi.unstubAllGlobals())

describe('randomUuid', () => {
  it('builds a v4 UUID where crypto.randomUUID is missing, as on plain-HTTP LAN addresses', () => {
    const real = globalThis.crypto
    vi.stubGlobal('crypto', { getRandomValues: real.getRandomValues.bind(real) })
    const first = randomUuid()
    expect(first).toMatch(v4)
    expect(randomUuid()).not.toBe(first)
  })
})
