/** Long-lived sources new scheme words go to when the operator keeps the default (ADR 0079). */
export const SHARED_SELECTION_SOURCES = {
  agent_recommendation: {
    name: 'Agent 建议选词',
    licenseNote: 'Agent 建议、运营确认：在内容方案中确认的选词清单，仅登记词形，不含第三方内容。',
  },
  operator_list: {
    name: '运营提供选词',
    licenseNote: '运营提供并确认：在内容方案中确认的选词清单，仅登记词形，不含第三方内容。',
  },
} as const

/**
 * Agent-recommended words share one source; every other list, including a stated third-party list
 * the operator did not map to an existing source, shares the operator source.
 */
export function sharedSelectionSource(
  provenance: 'agent_recommendation' | 'operator_list' | 'third_party_list',
) {
  return provenance === 'agent_recommendation'
    ? SHARED_SELECTION_SOURCES.agent_recommendation
    : SHARED_SELECTION_SOURCES.operator_list
}
