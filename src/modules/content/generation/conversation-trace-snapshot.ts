import { Buffer } from 'node:buffer'
import { redactSensitiveData } from '@/lib/redaction'
import { stableGenerationHash } from './stable-hash'

export const CONVERSATION_TRACE_SCHEMA_VERSION = 'conversation-trace.v1'
export const CONVERSATION_TRACE_PAYLOAD_LIMIT_BYTES = 512 * 1024
const TRACE_PREVIEW_CHARACTERS = 24_000

export type ConversationTraceSnapshot = {
  value: unknown
  hash: string
  originalBytes: number
  storedBytes: number
  state: 'available' | 'truncated'
  redactions: string[]
}

export function createTraceSnapshot(value: unknown): ConversationTraceSnapshot {
  const { value: sanitized, redactions } = redactSensitiveData(value)
  const serialized = JSON.stringify(sanitized)
  const originalBytes = Buffer.byteLength(serialized, 'utf8')
  const hash = stableGenerationHash(sanitized)
  if (originalBytes <= CONVERSATION_TRACE_PAYLOAD_LIMIT_BYTES) {
    return {
      value: sanitized,
      hash,
      originalBytes,
      storedBytes: originalBytes,
      state: 'available',
      redactions,
    }
  }
  const valuePreview = {
    truncated: true,
    originalHash: hash,
    originalBytes,
    preview: serialized.slice(0, TRACE_PREVIEW_CHARACTERS),
  }
  return {
    value: valuePreview,
    hash,
    originalBytes,
    storedBytes: Buffer.byteLength(JSON.stringify(valuePreview), 'utf8'),
    state: 'truncated',
    redactions: [...new Set(redactions)],
  }
}
