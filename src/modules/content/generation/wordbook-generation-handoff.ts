/** Shared by the member toolbar and the server-side handoff validation. */
export const WORDBOOK_GENERATION_LIMIT = 100

export type WordbookGenerationWord = { wordId: string; lemma: string }

export type WordbookGenerationPreview = {
  unreadyWordIds: string[]
  generatingWordIds: string[]
  eligibleCount: number
  /** First eligible members in wordbook order, independent of filters and paging. */
  words: WordbookGenerationWord[]
}

export function selectWordbookGeneration(
  preview: WordbookGenerationPreview,
  selected: Array<WordbookGenerationWord & { eligible: boolean }>,
  archived: boolean,
) {
  const words = selected.length ? selected.filter((word) => word.eligible) : preview.words
  const skipped = selected.length
    ? selected.length - words.length
    : preview.unreadyWordIds.length - preview.eligibleCount
  const remaining = selected.length ? 0 : Math.max(preview.eligibleCount - words.length, 0)
  const disabledReason = archived
    ? '词本已归档，恢复后才能生成内容。'
    : words.length > WORDBOOK_GENERATION_LIMIT
      ? `一次最多支持 ${WORDBOOK_GENERATION_LIMIT} 个词条，请减少选择。`
      : words.length === 0
        ? '没有可发起生成的未生成词条。'
        : null
  return { words, skipped, remaining, disabledReason }
}

export function buildWordbookGenerationPrefill(input: {
  wordbookName: string
  purposeName: string
  themeName: string
  scenes: readonly string[]
  words: readonly WordbookGenerationWord[]
}): string {
  return [
    `请为已有词本「${input.wordbookName}」中的 ${input.words.length} 个未生成词条制定内容生成方案。`,
    '',
    `学习用途：${input.purposeName}。`,
    `目标词本：加入已有词本「${input.wordbookName}」，不要新建词本。`,
    `内容主题：沿用「${input.themeName}」。`,
    `内容场景：限定在该主题已登记的场景范围：${input.scenes.join('、')}。`,
    '',
    `指定单词（共 ${input.words.length} 个）：`,
    input.words.map((word) => word.lemma).join('\n'),
    '',
    '请直接使用以上完整词表，不要推荐、增加或替换其他单词。',
    '请根据以上信息整理方案；如还需确认学习目标、语言难度、每词题数、题型分配、阅读长度或解析程度，请直接给出建议供我确认。',
  ].join('\n')
}
