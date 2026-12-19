import { describe, expect, it } from 'vitest'
import {
  presentTtsFailure,
  ttsDatabaseErrorDetails,
  ttsDatabaseFailureMessage,
} from '@/modules/content/tts/failure-presentation'

describe('TTS database failure presentation', () => {
  it('extracts only the SQL state and constraint from a nested database exception', () => {
    const cause = Object.assign(new Error('private database details'), {
      code: '23505',
      constraint_name: 'tts_provider_calls_item_attempt_idx',
      detail: 'private parameters',
    })
    const error = new Error('Failed query: insert private SQL\nparams: private values', { cause })
    expect(ttsDatabaseErrorDetails(error)).toEqual({
      sqlState: '23505',
      constraint: 'tts_provider_calls_item_attempt_idx',
    })
  })

  it('does not classify ordinary provider or business errors as database errors', () => {
    expect(ttsDatabaseErrorDetails(new Error('语音服务连接失败'))).toBeNull()
    expect(ttsDatabaseErrorDetails(null)).toBeNull()
  })

  it('bounds traversal even when errors have circular causes', () => {
    const error: { message: string; cause?: unknown } = { message: 'Failed query: private SQL' }
    error.cause = error
    expect(ttsDatabaseErrorDetails(error)).toEqual({ sqlState: 'unknown' })
  })

  it('replaces previously persisted SQL failures while keeping useful provider messages', () => {
    expect(
      presentTtsFailure('TTS_EXECUTION_FAILED', 'TTS_EXECUTION_FAILED: Failed query: private SQL'),
    ).toBe(ttsDatabaseFailureMessage)
    expect(presentTtsFailure('TTS_DATABASE_ERROR', 'private details')).toBe(
      ttsDatabaseFailureMessage,
    )
    expect(presentTtsFailure(null, 'Failed query: private SQL')).toBe(ttsDatabaseFailureMessage)
    expect(presentTtsFailure('TTS_PROVIDER_UNREACHABLE', '无法连接本地语音服务')).toBe(
      '无法连接本地语音服务',
    )
    expect(presentTtsFailure(null, null)).toBeNull()
  })
})
