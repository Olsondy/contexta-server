import { ContentServiceError } from '@/modules/content/service-contracts'
import type { ApprovedGenerationScheme } from './approved-scheme-contracts'
import { stableGenerationHash } from './stable-hash'

export const LEGACY_RULE_2 =
  '2. 当前词条、合法来源和已审核上下文只作为允许使用的事实。不能杜撰来源，不能把用途或语境描述成内容出处或权威背书。'
export const SOURCE_FREE_RULE_2 =
  '2. 当前词条和已审核上下文只作为允许使用的事实。不能杜撰来源，不能把用途或语境描述成内容出处或权威背书。'
export const LEGACY_SOURCES_LINE = '合法来源：{{sources}}'

const SOURCES_PLACEHOLDER = /\{\{\s*sources\s*\}\}/u
const SOURCES_PLACEHOLDERS = /\{\{\s*sources\s*\}\}/gu
const SOURCE_FREE_VERSION_SUFFIX = ':source-free'

function refuse(): never {
  throw new ContentServiceError(
    '该任务冻结的 Prompt 无法自动去除来源，请通过新方案重新生成',
    'INVALID_STATE',
  )
}

/**
 * ADR 0113: execution prompts no longer receive a source. A template frozen before the change is
 * rewritten with exactly the two confirmed edits; anything that still mentions the source input in
 * another form is refused rather than guessed. Source-free templates are returned unchanged.
 */
export function removeSourceFromFrozenTaskTemplate(template: string): string {
  const placeholders = template.match(SOURCES_PLACEHOLDERS)?.length ?? 0
  if (placeholders === 0 && !template.includes('合法来源')) return template
  const lines = [...template.matchAll(/[^\r\n]*(?:\r\n|\n|\r|$)/gu)]
  const sourceLines = lines.filter(
    ([line]) => line.replace(/(?:\r\n|\n|\r)$/u, '') === LEGACY_SOURCES_LINE,
  )
  const sourceLine = sourceLines[0]
  if (
    placeholders !== 1 ||
    sourceLines.length !== 1 ||
    !sourceLine ||
    template.split(LEGACY_RULE_2).length !== 2
  )
    refuse()
  const result = (
    template.slice(0, sourceLine.index) + template.slice(sourceLine.index + sourceLine[0].length)
  ).replace(LEGACY_RULE_2, SOURCE_FREE_RULE_2)
  if (SOURCES_PLACEHOLDER.test(result) || result.includes('合法来源')) refuse()
  return result
}

type PromptArtifact = ApprovedGenerationScheme['promptArtifacts'][number]

/** The content artifact as it is rendered; unchanged when its template is already source-free. */
export function sourceFreePromptArtifact(artifact: PromptArtifact): PromptArtifact {
  if (artifact.stage !== 'content') return artifact
  const taskPromptTemplate = removeSourceFromFrozenTaskTemplate(artifact.taskPromptTemplate)
  if (taskPromptTemplate === artifact.taskPromptTemplate) return artifact
  return {
    ...artifact,
    taskPromptTemplate,
    taskPromptHash: stableGenerationHash(taskPromptTemplate),
    taskPromptVersionId: `${artifact.taskPromptVersionId}${SOURCE_FREE_VERSION_SUFFIX}`,
  }
}
