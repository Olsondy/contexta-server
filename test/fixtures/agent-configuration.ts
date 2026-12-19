import { resolveAgentConfiguration } from '@/modules/content/generation/agent-configuration-resolver'

/** Default resolved configuration as frozen on a new Conversation without operator copy. */
export function defaultResolvedAgentConfiguration() {
  const { configuration, configurationHash } = resolveAgentConfiguration()
  return { configuration, configurationHash }
}
