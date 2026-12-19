/**
 * Adapters whose provider returns a different result in the same voice for a
 * later take. Other providers give identical audio for identical text and voice,
 * so replacing a slot with them only helps when another voice is chosen.
 */
const takeAwareTtsAdapters: ReadonlySet<string> = new Set([
  'contexta-tts-provider',
  'qwen-audio-tts',
  'fish-audio-tts',
])

export function isTakeAwareTtsAdapter(adapterKey: string): boolean {
  return takeAwareTtsAdapters.has(adapterKey)
}
