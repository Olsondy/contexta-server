// Pure helpers shared by the copy service and the configuration page.

import {
  type ContentOperationsPromptOperationKey,
  contentOperationsPromptOperationLabels,
} from './content-operations-keys'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

export type CopyDiffEntry = { path: string; before: unknown; after: unknown }

/** Sections older versions may hold that are no longer editable; never reported as changes. */
const retiredCopySections = new Set(['requirementGroups', 'parameters'])

/**
 * Leaf values that differ between two copy documents; arrays compare as a whole. Keys may
 * contain dots (prompt operation keys), so values travel with the path instead of being
 * looked up from it.
 */
export function copyDiffEntries(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  prefix = '',
): CopyDiffEntry[] {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => prefix || !retiredCopySections.has(key))
    .sort()
  return keys.flatMap((key) => {
    const path = prefix ? `${prefix}.${key}` : key
    const left = before[key]
    const right = after[key]
    const leftRecord = isRecord(left) || left === undefined
    const rightRecord = isRecord(right) || right === undefined
    if (leftRecord && rightRecord && (isRecord(left) || isRecord(right))) {
      return copyDiffEntries(isRecord(left) ? left : {}, isRecord(right) ? right : {}, path)
    }
    return stableJson(left) === stableJson(right) ? [] : [{ path, before: left, after: right }]
  })
}

export function changedCopyPaths(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): string[] {
  return copyDiffEntries(before, after).map((entry) => entry.path)
}

const copyFieldLabels: Readonly<Record<string, string>> = {
  'identity.roleName': '角色名称',
  'identity.businessGoal': '业务目标',
  'identity.interactionGuidelines': '交互准则',
  'identity.systemPromptFragment': '身份说明',
}

export type CopyPathLabelContext = {
  factNames?: Readonly<Record<string, string>>
}

const factFieldLabels: Readonly<Record<string, string>> = {
  displayName: '名称',
  description: '说明',
  suggestPrompt: '建议提示语',
  range: '取值范围',
}

const candidateFieldLabels: Readonly<Record<string, string>> = {
  label: '展示名',
  description: '说明',
  enabled: '启用状态',
}

export function copyPathLabel(path: string, context: CopyPathLabelContext = {}): string {
  if (copyFieldLabels[path]) return copyFieldLabels[path]
  const candidate = /^facts\.([^.]+)\.candidates\.([^.]+)\.([^.]+)$/u.exec(path)
  if (candidate?.[1] && candidate[2] && candidate[3]) {
    const name = context.factNames?.[candidate[1]] ?? candidate[1]
    return `${name} · 候选 ${candidate[2]} · ${candidateFieldLabels[candidate[3]] ?? candidate[3]}`
  }
  const fact = /^facts\.([^.]+)\.([^.]+)$/u.exec(path)
  if (fact?.[1] && fact[2]) {
    const name = context.factNames?.[fact[1]] ?? fact[1]
    return `${name} · ${factFieldLabels[fact[2]] ?? fact[2]}`
  }
  const prompt = /^prompts\.(.+)\.(taskPromptTemplate|repairPromptTemplate)$/u.exec(path)
  if (prompt?.[1]) {
    const label =
      contentOperationsPromptOperationLabels[prompt[1] as ContentOperationsPromptOperationKey] ??
      prompt[1]
    return `${label} · ${prompt[2] === 'taskPromptTemplate' ? '主模板' : '修复模板'}`
  }
  const guideline = /^identity\.interactionGuidelines\.(\d+)$/u.exec(path)
  if (guideline) return `交互准则第 ${Number(guideline[1]) + 1} 条`
  return path
}

/**
 * Keeps only the leaf values that differ from the code defaults, so untouched fields keep
 * following the defaults shipped with each release.
 */
export function pruneCopyOverrides(
  draft: Record<string, unknown>,
  defaults: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(draft)) {
    const fallback = defaults[key]
    if (isRecord(value) && isRecord(fallback)) {
      const nested = pruneCopyOverrides(value, fallback)
      if (Object.keys(nested).length) result[key] = nested
    } else if (stableJson(value) !== stableJson(fallback)) {
      result[key] = value
    }
  }
  return result
}
