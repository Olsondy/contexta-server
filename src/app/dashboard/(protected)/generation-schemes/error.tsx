'use client'

import { GenerationConfigError } from '@/components/generation-config-error'

export default function GenerationSchemesError({ reset }: { reset: () => void }) {
  return <GenerationConfigError label="生成方案" reset={reset} />
}
