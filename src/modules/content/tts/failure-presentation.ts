export const ttsDatabaseFailureMessage = '音频任务数据处理失败，请重试；若仍失败，请联系管理员'

/** Only identifiers needed to diagnose a database failure; never SQL, values, or details. */
export function ttsDatabaseErrorDetails(error: unknown) {
  let current = error
  let queryFailed = false
  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth += 1) {
    const value = current as Record<string, unknown>
    if (typeof value.message === 'string' && /Failed query:/iu.test(value.message))
      queryFailed = true
    if (typeof value.code === 'string' && /^[0-9A-Z]{5}$/u.test(value.code)) {
      return {
        sqlState: value.code,
        ...(typeof value.constraint_name === 'string' &&
        /^[a-zA-Z0-9_]+$/u.test(value.constraint_name)
          ? { constraint: value.constraint_name }
          : {}),
      }
    }
    current = value.cause
  }
  return queryFailed ? { sqlState: 'unknown' } : null
}

/** Also masks historical query errors already persisted before error handling was fixed. */
export function presentTtsFailure(errorCode: string | null, lastError: string | null) {
  return errorCode === 'TTS_DATABASE_ERROR' || (lastError && /Failed query:/iu.test(lastError))
    ? ttsDatabaseFailureMessage
    : lastError
}
