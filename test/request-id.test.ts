import { describe, expect, it } from 'vitest'
import { createRequestId } from '@/lib/request-id'

describe('createRequestId', () => {
  it('creates unique request identifiers with the expected prefix', () => {
    const first = createRequestId()
    const second = createRequestId()

    expect(first).toMatch(/^req_[0-9a-f-]{36}$/)
    expect(second).toMatch(/^req_[0-9a-f-]{36}$/)
    expect(first).not.toBe(second)
  })
})
