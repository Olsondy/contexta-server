import {
  containsCompleteTerm,
  contentSimilarity,
  normalizedContent,
  sentences,
} from '@/modules/content/generation/validation'

export { containsCompleteTerm, contentSimilarity, normalizedContent, sentences }

export function tokens(value: string): string[] {
  return normalizedContent(value).split(' ').filter(Boolean)
}

export function englishWordCount(value: string): number {
  return value.trim().split(/\s+/u).filter(Boolean).length
}

export function hanCount(value: string): number {
  return value.match(/\p{Script=Han}/gu)?.length ?? 0
}

export function latinLetterCount(value: string): number {
  return value.match(/[A-Za-z]/gu)?.length ?? 0
}

/** True when a word token is the lemma or a regular inflection of it (s, ed, ing, er, ly …). */
export function isTargetForm(token: string, lemma: string): boolean {
  const word = token.toLocaleLowerCase('en')
  const base = lemma.toLocaleLowerCase('en')
  if (word === base) return true
  const stem = base.length > 3 ? base.replace(/(e|y)$/u, '') : base
  return word.startsWith(stem) && word.length - stem.length <= 4 && word.length > stem.length
}

const verdictTagEn =
  /(?<=[.!?,;:”"’)])\s*(?:true or false|is (?:this|that|it)\b[^.?!]*\b(?:true|false|correct|accurate|right|supported)\b[^.?!]*)\?$/iu
const verdictTagZh =
  /(?<=[。！？?，；：”」])\s*[^。！？?，]{0,10}(?:正确|准确|属实|成立|支持|对还是错)[^。！？?，]{0,8}[？?]$/u
const openWordEn = /\b(?:what|which|why|how|who|whom|whose|when|where)\b/iu
/** A clause that opens with an auxiliary, as in "Does it …?" or "When it rained, did they …?". */
const yesNoClauseEn =
  /(?:^|,\s*)(?:do|does|did|is|are|was|were|can|could|will|would|should|has|have|had|may|might|must)\b/iu
const openWordZh = /什么|为何|哪|谁|如何|怎样|怎么|多少/u
const yesNoZh = /吗[？?]$|是否/u

/**
 * How a true/false statement asks instead of stating: `open` cannot be judged true or false,
 * `yes_no` can. A full statement followed by "True or false?" still states something.
 */
export function statementQuestionForm(value: string, language: 'en' | 'zh') {
  const text = value
    .trim()
    .replace(language === 'en' ? verdictTagEn : verdictTagZh, '')
    .trim()
  if (!/[?？]$/u.test(text)) return null
  const question = text.split(/(?<=[.!?。！？])\s*/u).at(-1) || text
  const open =
    language === 'en'
      ? openWordEn.test(question) && !yesNoClauseEn.test(question)
      : openWordZh.test(question) && !yesNoZh.test(question)
  return open ? ('open' as const) : ('yes_no' as const)
}

/** Whether the text contains the target term; multi-word lemmas must match as a whole phrase. */
export function containsTargetForm(text: string, lemma: string): boolean {
  const lemmaTokens = tokens(lemma)
  if (lemmaTokens.length === 0) return false
  if (lemmaTokens.length > 1) return containsCompleteTerm(text, lemma)
  const target = lemmaTokens[0] ?? ''
  return tokens(text).some((token) => isTargetForm(token, target))
}

export function nearDuplicate(
  left: string,
  right: string,
  threshold = 0.9,
  minTokens = 4,
): boolean {
  const leftNormalized = normalizedContent(left)
  const rightNormalized = normalizedContent(right)
  if (leftNormalized.length > 0 && leftNormalized === rightNormalized) return true
  const shortest = Math.min(tokens(left).length, tokens(right).length)
  return shortest >= minTokens && contentSimilarity(left, right) >= threshold
}

export function commonPrefixLength(left: string, right: string): number {
  const max = Math.min(left.length, right.length)
  let index = 0
  while (index < max && left[index] === right[index]) index += 1
  return index
}

const optionLetter = /[A-DＡ-Ｄ]/gu
const latinOrDigit = /[A-Za-zＡ-Ｚａ-ｚ0-9０-９]/u
// Han characters, CJK punctuation and full-width forms: the letter sits inside Chinese prose.
const chineseSide = /[\p{Script=Han}　-〿！-／：-＠]/u

/**
 * The first option letter used as a reference in Chinese prose ("应选 A", "B 项", "A、C"), or
 * null. A letter beside other Latin letters or digits ("Plan A", "A judge") is not a reference.
 */
export function optionLetterReference(value: string): string | null {
  for (const match of value.matchAll(optionLetter)) {
    const before = value.slice(0, match.index).trimEnd().at(-1) ?? ''
    const after = value.slice(match.index + match[0].length).trimStart()[0] ?? ''
    if (latinOrDigit.test(before) || latinOrDigit.test(after)) continue
    if (chineseSide.test(before) || chineseSide.test(after)) {
      return value.slice(Math.max(0, match.index - 12), match.index + 13)
    }
  }
  return null
}
