const fallbackMessage = '消息发送失败，请稍后重试；已保存的会话内容不会丢失。'

export function agentTransportErrorMessage(error: Error | null | undefined) {
  const rawMessage = error?.message.trim()
  if (!rawMessage) return fallbackMessage

  try {
    const body = JSON.parse(rawMessage) as unknown
    if (
      body &&
      typeof body === 'object' &&
      'message' in body &&
      typeof body.message === 'string' &&
      body.message.trim()
    ) {
      return body.message.trim()
    }
  } catch {
    // Non-API transport errors are already safe SDK/browser messages.
  }

  return fallbackMessage
}
