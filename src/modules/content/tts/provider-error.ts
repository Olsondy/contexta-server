export type TtsProviderErrorCategory =
  | 'authentication'
  | 'cancelled'
  | 'invalid_request'
  | 'invalid_response'
  | 'quota_exhausted'
  | 'rate_limited'
  | 'timeout'
  | 'unavailable'
  | 'unknown'

export class TtsProviderError extends Error {
  readonly category: TtsProviderErrorCategory
  readonly code: string
  readonly retryable: boolean
  readonly supplierRequestId: string | null

  constructor(input: {
    message: string
    category: TtsProviderErrorCategory
    code: string
    retryable: boolean
    supplierRequestId?: string | null
  }) {
    super(input.message)
    this.name = 'TtsProviderError'
    this.category = input.category
    this.code = input.code
    this.retryable = input.retryable
    this.supplierRequestId = input.supplierRequestId ?? null
  }
}
