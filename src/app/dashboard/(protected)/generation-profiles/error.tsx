'use client'

import { GenerationConfigError } from '@/components/generation-config-error'

export default function GenerationProfilesError({ reset }: { reset: () => void }) {
  return <GenerationConfigError label="Agent 工作台" reset={reset} />
}
