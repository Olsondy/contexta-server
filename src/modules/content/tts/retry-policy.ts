/** Wait before a job whose speech service or storage is unavailable is claimed again. */
export const TTS_UNAVAILABLE_RETRY_MS = 30_000

/** Backoff after an attempt that left retryable audio items. */
export function ttsRetryDelayMs(attempt: number): number {
  return Math.min(30_000, 2 ** Math.max(1, attempt) * 1_000)
}
