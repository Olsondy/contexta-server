import { describe, expect, it } from 'vitest'
import {
  CONTENT_DOMAIN_POLICY_VERSION,
  compileAgentSystemPolicy,
  PLATFORM_CORE_POLICY_VERSION,
  resolveAllowedAgentTools,
} from '@/modules/content/generation/agent-policy'
import { createDefaultContentAgentProfile } from '@/modules/content/generation/default-content-agent'

describe('agent policy composition', () => {
  it('fails closed when no profile tool grant exists', () => {
    expect(resolveAllowedAgentTools(undefined)).toEqual([])
    expect(resolveAllowedAgentTools(null)).toEqual([])
  })

  it('returns only the registered tools granted by the profile', () => {
    const profile = createDefaultContentAgentProfile()

    expect(resolveAllowedAgentTools(profile)).toEqual([
      'understand_request',
      'get_content_standard',
      'list_content_capabilities',
      'get_scheme_context',
      'validate_scheme_draft',
      'create_scheme_proposal',
      'list_wordbooks',
      'get_wordbook_summary',
      'get_content_statistics',
      'list_tasks',
      'get_task_summary',
    ])
  })

  it('places code-owned policies before the database profile fragment', () => {
    const compiled = compileAgentSystemPolicy(createDefaultContentAgentProfile())

    expect(compiled.indexOf(PLATFORM_CORE_POLICY_VERSION)).toBeLessThan(
      compiled.indexOf(CONTENT_DOMAIN_POLICY_VERSION),
    )
    expect(compiled.indexOf(CONTENT_DOMAIN_POLICY_VERSION)).toBeLessThan(
      compiled.indexOf('Contexta 内容运营助手'),
    )
  })
})
