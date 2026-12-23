import type { SubscriptionVendor } from './subscription-vendors'

export const thinkingLevels = ['low', 'medium', 'high'] as const
/** What a model version can store besides `default`, which leaves the choice to the model. */
export const thinkingOverrides = ['disabled', ...thinkingLevels] as const
export const thinkingModes = ['default', ...thinkingOverrides] as const

export type ThinkingLevel = (typeof thinkingLevels)[number]
export type ThinkingOverride = (typeof thinkingOverrides)[number]
export type ThinkingMode = (typeof thinkingModes)[number]

export const thinkingModeLabels: Record<ThinkingMode, string> = {
  default: '默认',
  disabled: '关闭',
  low: '低',
  medium: '中',
  high: '高',
}

export function isThinkingLevel(mode: ThinkingMode): mode is ThinkingLevel {
  return (thinkingLevels as readonly ThinkingMode[]).includes(mode)
}

/**
 * The modes a model service can carry out; empty when there is nothing to choose. Codex models
 * advertise no way to turn thinking off, and Antigravity carries the level in its model IDs.
 */
export function selectableThinkingModes(
  protocol: string,
  vendor: SubscriptionVendor | undefined,
): readonly ThinkingMode[] {
  if (protocol === 'openai-compatible' || protocol === 'openai-responses') return thinkingModes
  if (protocol === 'cli-bridge' && vendor === 'codex') return ['default', ...thinkingLevels]
  return []
}
