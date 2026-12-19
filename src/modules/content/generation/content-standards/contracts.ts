import type {
  ContentModule,
  ContentModuleSchemaVersion,
  ContentModuleType,
} from '@/modules/content/generation/content-modules/registry'

export type ContentStandardModuleRequirement = {
  moduleType: ContentModuleType
  schemaVersion: ContentModuleSchemaVersion
  required: boolean
  min: number
  max: number
}

export type ContentStandardManifest = {
  standardKey: string
  standardVersion: string
  titleZh: string
  descriptionZh: string
  modules: readonly ContentStandardModuleRequirement[]
}

export type ContentStandardIssue = {
  code: string
  path: string
  messageZh: string
}

export type ContentStandardValidationResult =
  | { success: true; issues: [] }
  | { success: false; issues: ContentStandardIssue[] }

export type ContentStandardDefinition = {
  manifest: ContentStandardManifest
  validate: (modules: readonly ContentModule[]) => ContentStandardValidationResult
}
