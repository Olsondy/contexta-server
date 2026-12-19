import type { ContentModule } from '@/modules/content/generation/content-modules/registry'
import type { ContentStandardDefinition } from './contracts'
import { shortTrainingV2Definition } from './short-training-v2'

export const contentStandardRegistry = {
  'short-training.v2': shortTrainingV2Definition,
} as const satisfies Record<string, ContentStandardDefinition>

export type ContentStandardVersion = keyof typeof contentStandardRegistry

export function getContentStandard(version: string): ContentStandardDefinition {
  const definition = contentStandardRegistry[version as ContentStandardVersion]
  if (!definition) throw new TypeError(`内容标准未注册：${version}`)
  return definition
}

export function validateContentStandard(version: string, modules: readonly ContentModule[]) {
  return getContentStandard(version).validate(modules)
}
