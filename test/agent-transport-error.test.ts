import { describe, expect, it } from 'vitest'
import { agentTransportErrorMessage } from '@/components/agent/agent-transport-error'

describe('agent transport error message', () => {
  it('extracts the stable API message without rendering the JSON envelope', () => {
    expect(
      agentTransportErrorMessage(
        new Error(
          JSON.stringify({
            code: 'VALIDATION_FAILED',
            message: '提交的信息不完整或格式不正确，请检查后重试。',
            requestId: 'req_test',
          }),
        ),
      ),
    ).toBe('提交的信息不完整或格式不正确，请检查后重试。')
  })

  it('does not expose raw transport errors and has a recovery fallback', () => {
    const fallback = '消息发送失败，请稍后重试；已保存的会话内容不会丢失。'
    expect(agentTransportErrorMessage(new Error('Network unavailable'))).toBe(fallback)
    expect(agentTransportErrorMessage(undefined)).toBe(fallback)
  })
})
