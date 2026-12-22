import type { ApprovedSchemePurpose } from './approved-scheme-contracts'

export type PurposeDifficulty = ApprovedSchemePurpose['difficulty']

/**
 * What each frozen level means for the generated text (ADR 0121). The bare level let every model
 * apply its own reading of it. Descriptions carry no English samples: models copy them into every
 * word of a book.
 */
const COMMON_GUIDE =
  '以下难度要求约束主阅读、例句、题目语境、题干和选项的英文。除目标词和少数绕不开的场景词外，用词和句式都要符合当前级别；超出级别的词要有上下文线索。正式体裁和专业场景只影响语气和格式，不提高难度。词条的英文释义用简单常用的词；中文解析始终清楚易懂。'

const LEVEL_GUIDES: Record<PurposeDifficulty, string> = {
  B1: '以日常、学习和工作中的高频词为主，表达具体，少用正式书面词和抽象概念。以简单句和带一个从句的句子为主，保持自然连贯，不拆成过短的碎句。事实、因果和态度直接交代；需要推断的题，只设一步就能得出的推断。',
  B2: '以常用词为基础，自然使用常见的书面表达和抽象概念，但不在一句里堆叠；常用词能说清的，不换成更生僻的词。简单句与带一两个从句的复合句交替；能用动词说清谁做了什么，就不改写成长串抽象名词。观点、理由和让步关系清楚，阅读题可以要求综合两处信息。',
  C1: '在体裁合适时，使用精确的书面词和抽象表达来区分细微含义，不堆砌生僻词。用多层复合句承载较密的信息，但不写绕口长句。部分态度和逻辑关系通过措辞和结构体现，可以考查较深的推断；线索仍须能在文中定位，答案唯一，不依赖专业知识。',
}

export function renderDifficultyGuide(difficulty: PurposeDifficulty): string {
  return [
    '难度要求：',
    `- 通用：${COMMON_GUIDE}`,
    `- ${difficulty}：${LEVEL_GUIDES[difficulty]}`,
  ].join('\n')
}
