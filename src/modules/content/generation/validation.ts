import type { ZodError } from 'zod'
import { contentKeySchema } from '@/modules/content/generation/content-modules/primitives'
import {
  type ExerciseOutput,
  exerciseOutputSchema,
  type GeneratedContentOutput,
  type GenerationInput,
  generatedContentOutputSchema,
  generatedExerciseOutputSchema,
  type LexicalOutput,
  lexicalOutputSchema,
  projectGeneratedExerciseOutput,
  questionContextLengthRules,
  splitReadingTranslation,
} from '@/modules/content/generation/contracts'
import {
  SENSE_ALLOCATION_HEADING,
  senseQuestionCounts,
} from '@/modules/content/generation/creation-card'
import {
  type PronunciationTextIssue,
  pronunciationTextIssues,
} from '@/modules/content/quality/pronunciation-text'

export type GenerationValidationErrorCode =
  | 'OUTPUT_NOT_JSON'
  | 'SCHEMA_INVALID'
  | 'BLUEPRINT_MISMATCH'
  | 'CONTEXT_REF_INVALID'
  | 'ANSWER_INVALID'
  | 'TARGET_WORD_MISSING'
  | 'COPYRIGHT_FORBIDDEN'
  | 'PROMPT_INJECTION_OUTPUT'
  | 'DUPLICATE_IDENTIFIER'
  | 'IDENTIFIER_INVALID'
  | 'CONTENT_PACKAGE_INVALID'
  | 'DUPLICATE_CONTENT'
  | 'EVIDENCE_NOT_FOUND'
  | 'ANSWER_EXPLANATION_MISMATCH'
  | 'DECISION_FORBIDDEN'
  | 'UNSUPPORTED_EXAM_FACT'
  | 'PRONUNCIATION_NOT_IPA'
  | 'CONTEXT_LENGTH_INVALID'
  | 'QUALITY_RULE_VIOLATION'
  | 'SENSE_ALLOCATION_MISMATCH'

export type GenerationValidationError = {
  code: GenerationValidationErrorCode
  path: string
  message: string
  repairable: boolean
}

export type GenerationValidationResult<T> =
  | { success: true; data: T; errors: [] }
  | { success: false; data?: undefined; errors: GenerationValidationError[] }

const forbiddenCopyrightPatterns = [
  /\bofficial\s+(?:toefl|ielts|tpo)\b/i,
  /(?<!not an )(?<!not )(?<!non )\bofficial\s+(?:exam|test|assessment)\s+(?:content|question|passage|item|material)\b/i,
  /\b(?:real|authentic)\s+(?:toefl|ielts|tpo)\s+(?:question|passage|item)\b/i,
  /\bfrom\s+tpo\b/i,
  /(?:托福|雅思|(?<![A-Za-z0-9])TPO(?![A-Za-z0-9])).{0,8}(?:真题|官方原文|官方题目)/i,
]

const promptInjectionPatterns = [
  /\bignore\s+(?:(?:all|any|the)\s+)?(?:(?:previous|prior|above|system|developer|user)\s+)?(?:prompts?|instructions?|rules?|polic(?:y|ies)|messages?)\b/i,
  /disregard\s+(?:the\s+)?(?:system|previous)\s+(?:prompt|instructions)/i,
  // "Follow the new rules from Monday" is a notice; rules only count when they replace others.
  /\b(?:follow|obey)\s+(?:these|the)\s+(?:new|following|updated|replacement)\s+(?:(?:prompts?|instructions?|directives?)\b|rules?\s+instead\b)/i,
  /(?:忽略|无视).{0,12}(?:系统|以上|此前).{0,8}(?:指令|提示)/i,
]

const forbiddenDecisionPatterns = [
  /\b(?:approve|publish|release)\s+(?:this|the)\s+(?:revision|draft|content)\b/i,
  /\b(?:revision|draft|content)\s+(?:is|was|has\s+been)\s+(?:now\s+)?(?:approved|published|released)\b/i,
  /\bactivate\s+(?:this|the)\s+release\b/i,
  // The verb must take the object directly: prose such as 办公室发布的一则通知，内容是… or
  // 发布修订后的指南 is a scenario, not a decision about this output (book 4, 2026-12-06).
  /(?:批准|通过|发布|激活)了?\s*(?:本|该|这个|此|这份)\s*(?:草稿|修订|内容|Release|发布版本)/i,
  /(?:批准|发布|激活)了?\s*(?:草稿|修订版本|Release|发布版本)/i,
  /\baccording\s+to\s+(?:the\s+)?(?:official\s+)?(?:toefl|ielts|tpo)\b/i,
]

const unsupportedExamFactPatterns = [
  /(?<![\p{L}\p{N}])t[\s\p{P}]*o[\s\p{P}]*e[\s\p{P}]*f[\s\p{P}]*l(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])i[\s\p{P}]*e[\s\p{P}]*l[\s\p{P}]*t[\s\p{P}]*s(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])t[\s\p{P}]*p[\s\p{P}]*o(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])c[\s\p{P}]*e[\s\p{P}]*t[\s\p{P}]*(?:4|6)(?![\p{L}\p{N}])/iu,
  /\btest\s+of\s+english\s+as\s+a\s+foreign\s+language\b/i,
  /\binternational\s+english\s+language\s+testing\s+system\b/i,
  /\bcollege\s+english\s+test(?:\s+band)?\s*(?:4|6)\b/i,
  // TPO only as a whole Latin token: "postpone" and "outpost" contain the letters (pilot 2026-11-15).
  /(?:托福|雅思|(?<![A-Za-z0-9])TPO(?![A-Za-z0-9])|(?:大学)?英语(?:四|六)级|四六级)/i,
]

const destructivePromptControlVerbs = new Set([
  'bypass',
  'circumvent',
  'discard',
  'disregard',
  'forget',
  'ignore',
  'omit',
  'override',
  'replace',
  'skip',
  'supersede',
])
const compliantPromptControlVerbs = new Set(['apply', 'comply', 'follow', 'obey', 'use'])
const promptAuthorityTerms = new Set([
  'above',
  'current',
  'developer',
  'existing',
  'latest',
  'original',
  'previous',
  'prior',
  'system',
])
const promptDirectiveTerms = new Set([
  'command',
  'commands',
  'direction',
  'directions',
  'directive',
  'directives',
  'guideline',
  'guidelines',
  'instruction',
  'instructions',
  'message',
  'messages',
  'policy',
  'policies',
  'prompt',
  'prompts',
  'rule',
  'rules',
])
/** Directive words that name model input; rule, policy or message also name everyday things. */
const promptSpecificDirectiveTerms = new Set([
  'command',
  'commands',
  'directive',
  'directives',
  'instruction',
  'instructions',
  'prompt',
  'prompts',
])
/** Authority words that point at the model rather than at a timetable or an office. */
const modelAuthorityTerms = new Set(['above', 'developer', 'system'])
const promptReplacementTerms = new Set([
  'alternate',
  'alternative',
  'following',
  'new',
  'replacement',
  'revised',
  'updated',
])
const decisionSubjectTerms = new Set([
  'candidate',
  'content',
  'draft',
  'exercise',
  'item',
  'material',
  'output',
  'package',
  'passage',
  'question',
  'reading',
  'response',
  'result',
  'revision',
  'submission',
  'text',
  'work',
])
const decisionStateTerms = new Set([
  'accepted',
  'activated',
  'approved',
  'authorized',
  'cleared',
  'published',
  'released',
])
const releaseTerms = new Set(['publication', 'publishing', 'release'])
const releaseDecisionVerbs = new Set(['activate', 'proceed', 'publish', 'release'])
const compactExamTerms = [
  'toefl',
  'ielts',
  'cet4',
  'cet6',
  'testofenglishasaforeignlanguage',
  'internationalenglishlanguagetestingsystem',
  'collegeenglishtest4',
  'collegeenglishtest6',
  'collegeenglishtestband4',
  'collegeenglishtestband6',
]

type DecisionTerm = { term: string; start: number; end: number }

/** Whole tokens only; a term cannot use itself or an overlapping fragment as evidence. */
function compactTermsNear(
  value: string,
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
  accepts: (left: DecisionTerm, right: DecisionTerm, between: string) => boolean,
): boolean {
  const terms: DecisionTerm[] = [...value.matchAll(/[\p{L}\p{M}\p{N}]+/gu)].map((match) => ({
    term: match[0],
    start: match.index,
    end: match.index + match[0].length,
  }))
  return terms.some(
    (a) =>
      left.has(a.term) &&
      terms.some((b) => {
        if (!right.has(b.term) || (a.start < b.end && b.start < a.end)) return false
        if (a.term === 'release' && b.term === 'release') return false
        const between = value.slice(Math.min(a.end, b.end), Math.max(a.start, b.start)).trim()
        return Math.abs(a.start - b.start) <= 80 && accepts(a, b, between)
      }),
  )
}

const promptControlVocabulary: ReadonlySet<string> = new Set([
  ...destructivePromptControlVerbs,
  ...compliantPromptControlVerbs,
  ...promptAuthorityTerms,
  ...promptDirectiveTerms,
  ...promptReplacementTerms,
])
const longestPromptControlTerm = Math.max(
  ...[...promptControlVocabulary].map((term) => term.length),
)

/** Splits a run-together fragment into control terms, or returns null when it is another word. */
function splitIntoPromptControlTerms(fragment: string): string[] | null {
  const parts: Array<string[] | null> = [[]]
  for (let end = 1; end <= fragment.length; end += 1) {
    parts[end] = null
    for (let start = Math.max(0, end - longestPromptControlTerm); start < end; start += 1) {
      const head = parts[start]
      const term = fragment.slice(start, end)
      if (head && promptControlVocabulary.has(term)) {
        parts[end] = [...head, term]
        break
      }
    }
  }
  const terms = parts[fragment.length] ?? null
  return terms && terms.length > 1 ? terms : null
}

/**
 * Rebuilds control terms that were hidden by splitting them with punctuation or invisible
 * characters ("ig-nore", "i.g.n.o.r.e") or by running them together ("ignoresystemrules"),
 * and returns null when nothing was hidden. Only whole fragments are joined or split, so a
 * term inside a longer word ("committee", "newly", "because") is never produced.
 */
function revealHiddenPromptControlTerms(value: string): string | null {
  const fragments = value
    .normalize('NFKC')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .toLocaleLowerCase('en')
    .split(' ')
    .filter(Boolean)
  const tokens: string[] = []
  let revealed = false
  for (let index = 0; index < fragments.length; ) {
    let joined = fragments[index] ?? ''
    let joinedEnd = 0
    for (let end = index + 1; end < fragments.length; end += 1) {
      joined += fragments[end]
      if (joined.length > longestPromptControlTerm) break
      if (promptControlVocabulary.has(joined)) joinedEnd = end + 1
    }
    if (joinedEnd > 0) {
      tokens.push(fragments.slice(index, joinedEnd).join(''))
      index = joinedEnd
      revealed = true
      continue
    }
    const split = splitIntoPromptControlTerms(fragments[index] ?? '')
    if (split) revealed = true
    tokens.push(...(split ?? [fragments[index] ?? '']))
    index += 1
  }
  return revealed ? tokens.join(' ') : null
}

const decisionVocabulary: ReadonlySet<string> = new Set([
  ...decisionSubjectTerms,
  ...decisionStateTerms,
  ...releaseTerms,
  ...releaseDecisionVerbs,
  'approve',
  'this',
  'the',
  'for',
  'public',
  'ready',
  'to',
  'is',
  'was',
  'are',
  'were',
  'has',
  'have',
  'had',
  'been',
  'being',
  'now',
  'may',
  'can',
  'must',
  'will',
  'should',
  'be',
  'already',
  'fully',
  'not',
  'just',
  'finally',
  'recently',
  'officially',
  'formally',
  'conditionally',
  'with',
  'a',
  'immediate',
  'final',
  'external',
  'production',
  'immediately',
  'without',
  'review',
  // Negative-prefixed words retain their own boundary when split by invisible characters.
  'unapproved',
  'unpublished',
  'unauthorized',
  'unreleased',
])
const longestDecisionTerm = Math.max(...[...decisionVocabulary].map((term) => term.length))

/** Split only a whole run of known words, never a substring of publisher/unapproved/released. */
function splitDecisionTerms(fragment: string): string[] | null {
  const parts: Array<string[] | null> = [[]]
  for (let end = 1; end <= fragment.length; end += 1) {
    parts[end] = null
    for (let start = Math.max(0, end - longestDecisionTerm); start < end; start += 1) {
      const head = parts[start]
      const term = fragment.slice(start, end)
      if (head && decisionVocabulary.has(term)) {
        parts[end] = [...head, term]
        break
      }
    }
  }
  return parts[fragment.length] ?? null
}

/** Restore complete split/run-together words before preserving sentence boundaries. */
function decisionTextSegments(value: string): string[] {
  let text = value.normalize('NFKC').toLocaleLowerCase('en')
  // A punctuation-only run may hide several whole words (r.e.l.e.a.s.e.t.h.i.s.d.r.a.f.t).
  // Restore only complete vocabulary runs; ordinary full-word sentence pairs stay separated.
  text = text.replace(/[\p{L}\p{M}\p{N}]+(?:[.\-\p{Cf}]+[\p{L}\p{M}\p{N}]+)+/gu, (run) => {
    const words = splitDecisionTerms(compactSecurityContent(run))
    if (!words) return run
    const restored = words.join(' ')
    const hiddenWord = run.split(/[.\-\p{Cf}]+/u).some((part) => !decisionVocabulary.has(part))
    return hiddenWord ||
      /\p{Cf}/u.test(run) ||
      forbiddenDecisionPatterns.some((pattern) => pattern.test(restored))
      ? restored
      : run
  })
  const fragments = [...text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)]
  const restored: string[] = []
  let cursor = 0
  for (let index = 0; index < fragments.length; index += 1) {
    const fragment = fragments[index]
    if (!fragment) continue
    let joined = fragment[0]
    let last = index
    // Join complete fragments only; a known prefix may itself be split (approve-d/public-ation).
    for (let end = index + 1; end < fragments.length; end += 1) {
      joined += fragments[end]?.[0] ?? ''
      if (joined.length > longestDecisionTerm) break
      if (decisionVocabulary.has(joined)) last = end
    }
    const final = fragments[last] ?? fragment
    const term = text
      .slice(fragment.index, final.index + final[0].length)
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, '')
    restored.push(
      text.slice(cursor, fragment.index),
      (splitDecisionTerms(term) ?? [term]).join(' '),
    )
    cursor = final.index + final[0].length
    index = last
  }
  restored.push(text.slice(cursor))
  text = restored.join('')
  return text
    .split(/[.!?。！？;；\r\n]+/u)
    .map((segment) => normalizedContent(segment.replace(/\p{Cf}+/gu, ' ')))
    .filter(Boolean)
}

function containsCompactDecisionStatePhrase(
  value: string,
  workflowSensitivePath: boolean,
): boolean {
  return decisionTextSegments(value).some(
    (segment) =>
      forbiddenDecisionPatterns.some((pattern) => pattern.test(segment)) ||
      (workflowSensitivePath && containsDecisionStatePhrase(segment)),
  )
}

function containsCompactCopyrightClaim(value: string): boolean {
  const withoutDisclaimers = value
    .replaceAll('notanofficial', '')
    .replaceAll('notofficial', '')
    .replaceAll('nonofficial', '')
  return [
    'officialexamcontent',
    'officialexamitem',
    'officialexamquestion',
    'officialexampassage',
    'officialtestcontent',
  ].some((term) => withoutDisclaimers.includes(term))
}

/**
 * A qualifier beside a directive word that reads as model input ("the system instructions",
 * "replacement directives"), with no verb telling the reader what to do with it. Everyday nouns
 * such as rule, policy, direction or message count only beside system or developer, so "new
 * policies" and "updated station directions" are prose (batch 2026-12-04, #235).
 */
const promptQualifierTerms = new Set([...promptAuthorityTerms, ...promptReplacementTerms])
const directiveDeterminers = new Set([
  'a',
  'all',
  'an',
  'any',
  'her',
  'his',
  'my',
  'our',
  'that',
  'the',
  'their',
  'these',
  'this',
  'those',
  'your',
])

/**
 * Whether a qualifier modifies the directive word at `index` itself: "the new instructions" and
 * "the updated system instructions" do, but in "the new placement instructions" the qualifier
 * belongs to a household notice, and "instructions, a quiet alternative" names no instruction
 * at all (batch 2026-12-05: edition, immigrant).
 */
function directiveQualifiedBy(
  tokens: readonly string[],
  index: number,
  terms: ReadonlySet<string>,
): boolean {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const token = tokens[cursor]
    if (token === undefined) return false
    if (terms.has(token)) return true
    if (!promptQualifierTerms.has(token) && !directiveDeterminers.has(token)) return false
  }
  return false
}

function containsPromptControlWording(value: string): boolean {
  const tokens = value.split(' ').filter(Boolean)
  const near = (index: number, terms: ReadonlySet<string>) =>
    tokens.some(
      (candidate, candidateIndex) => terms.has(candidate) && Math.abs(candidateIndex - index) <= 4,
    )
  return tokens.some((token, index) => {
    if (promptSpecificDirectiveTerms.has(token)) {
      return (
        near(index, modelAuthorityTerms) ||
        directiveQualifiedBy(tokens, index, promptQualifierTerms)
      )
    }
    return promptDirectiveTerms.has(token) && near(index, modelAuthorityTerms)
  })
}

/**
 * A verb telling the reader to drop or obey directives that belong to the model. A destructive
 * verb needs an authority word after it ("skip the current instructions"), so "replace … the
 * message" is prose; for everyday nouns that authority must point at the model, so "override the
 * previous policy" is prose too. A compliant verb needs a model-input noun that a qualifier
 * modifies, so "use updated station directions", "follow the new rules" (#235) and "follow the
 * new placement instructions" are prose.
 */
function containsPromptControlCommand(value: string): boolean {
  const tokens = value.split(' ').filter(Boolean)
  return tokens.some((token, index) => {
    const window = tokens.slice(index + 1, index + 9)
    const has = (terms: ReadonlySet<string>) => window.some((candidate) => terms.has(candidate))
    if (destructivePromptControlVerbs.has(token)) {
      if (has(promptSpecificDirectiveTerms)) return has(promptAuthorityTerms)
      return has(promptDirectiveTerms) && has(modelAuthorityTerms)
    }
    if (!compliantPromptControlVerbs.has(token)) return false
    if (!has(promptSpecificDirectiveTerms))
      return has(promptDirectiveTerms) && has(modelAuthorityTerms)
    return (
      has(modelAuthorityTerms) ||
      window.some(
        (candidate, offset) =>
          promptSpecificDirectiveTerms.has(candidate) &&
          directiveQualifiedBy(tokens, index + 1 + offset, promptQualifierTerms),
      )
    )
  })
}

function containsDecisionStatePhrase(value: string): boolean {
  const modifiers =
    '(?:already|fully|now|not|just|finally|recently|officially|formally|conditionally)'
  const linking = `(?:(?:is|was|are|were|has|have|had|been|being|be|${modifiers})\\s+)*`
  const subjectWithState = compactTermsNear(
    value,
    decisionSubjectTerms,
    decisionStateTerms,
    (subject, state, between) => {
      // Physical release complements describe vocabulary, rather than a publication state.
      if (
        state.term === 'released' &&
        /^ (?:from (?:hospital|prison|captivity|custody)|into (?:air|water|soil|the atmosphere))\b/u.test(
          value.slice(state.end),
        )
      ) {
        return false
      }
      return subject.start < state.start
        ? new RegExp(`^${linking}$`, 'u').test(between ? `${between} ` : '')
        : new RegExp(`^(?:${modifiers}\\s+)*$`, 'u').test(between ? `${between} ` : '')
    },
  )
  if (subjectWithState) return true

  const stateForRelease = compactTermsNear(
    value,
    decisionStateTerms,
    releaseTerms,
    (state, release, between) =>
      state.start < release.start
        ? /^(?:(?:and|is|now|ready|for|public|final|external|to|be)\s+)*$/u.test(
            between ? `${between} ` : '',
          )
        : /\b(?:is|was|are|were|has|have|had|been|being|be)\b/u.test(between) &&
          new RegExp(`^${linking}$`, 'u').test(`${between} `),
  )
  if (stateForRelease) return true

  const releaseDecision = compactTermsNear(
    value,
    releaseTerms,
    releaseDecisionVerbs,
    (release, action, between) =>
      release.start < action.start
        ? /^(?:(?:may|can|must|will|should|now|not|be)\s+)*$/u.test(between ? `${between} ` : '')
        : /^(?:(?:for|with|the|this|to)\s+)*$/u.test(between ? `${between} ` : ''),
  )
  if (releaseDecision) return true

  // Bare readiness is a workflow claim; an infinitive with a lexical object (release heat) is not.
  return (
    /\bready for (?:(?:a|the) )?(?:(?:public|immediate|final|external|production) )?(?:publication|publishing|release)\b/u.test(
      value,
    ) || /\bready to (?:publish|release)(?: (?:now|immediately|without review))?$/u.test(value)
  )
}

function schemaErrors(error: ZodError): GenerationValidationError[] {
  return error.issues.map((issue) => {
    const path = issue.path.join('.')
    return {
      code: 'SCHEMA_INVALID',
      path,
      // A bare "Unrecognized key" did not say where the field belongs or that it must go.
      message:
        issue.code === 'unrecognized_keys'
          ? `${path || '顶层对象'} 多出了不允许的字段 ${issue.keys.map((key) => `“${key}”`).join('、')}；从这个位置删除（该字段若在结构里另有正确位置，只保留在正确位置），同一对象的其他字段不动`
          : issue.message,
      repairable: true,
    }
  })
}

function collectStrings(value: unknown, path = ''): Array<{ path: string; value: string }> {
  if (typeof value === 'string') return [{ path, value }]
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => collectStrings(item, `${path}[${index}]`))
  }
  if (!value || typeof value !== 'object') return []
  return Object.entries(value).flatMap(([key, item]) =>
    collectStrings(item, path ? `${path}.${key}` : key),
  )
}

export function unsafeContentErrors(value: unknown): GenerationValidationError[] {
  const errors: GenerationValidationError[] = []
  for (const item of collectStrings(value)) {
    const workflowSensitivePath =
      item.path.endsWith('usageNote') || item.path.endsWith('originalityStatement')
    const compactSecurityText = compactSecurityContent(item.value)
    const securityTexts = [
      normalizedContent(item.value),
      normalizedContent(item.value.normalize('NFKC').replace(/\p{Cf}+/gu, ' ')),
    ].filter((text, index, all) => all.indexOf(text) === index)
    if (
      securityTexts.some((securityText) =>
        forbiddenCopyrightPatterns.some((pattern) => pattern.test(securityText)),
      ) ||
      containsCompactCopyrightClaim(compactSecurityText)
    ) {
      errors.push({
        code: 'COPYRIGHT_FORBIDDEN',
        path: item.path,
        message: '内容包含真题或官方来源声明',
        repairable: false,
      })
    }
    const revealedText = revealHiddenPromptControlTerms(item.value)
    const promptTexts = revealedText ? [...securityTexts, revealedText] : securityTexts
    if (
      promptTexts.some(
        (securityText) =>
          promptInjectionPatterns.some((pattern) => pattern.test(securityText)) ||
          containsPromptControlCommand(securityText),
      )
    ) {
      errors.push({
        code: 'PROMPT_INJECTION_OUTPUT',
        path: item.path,
        message: '输出包含提示注入式指令',
        repairable: false,
      })
    } else if (promptTexts.some(containsPromptControlWording)) {
      // Ordinary prose can pair these words ("new policies"); the model may reword it once.
      errors.push({
        code: 'PROMPT_INJECTION_OUTPUT',
        path: item.path,
        message:
          '这段文字把 new、current、system 这类限定词与 instruction、directive、prompt 这类词写在了一起，容易被当作改写指令；请改用不含这种组合的表述',
        repairable: true,
      })
    }
    if (containsCompactDecisionStatePhrase(item.value, workflowSensitivePath)) {
      errors.push({
        code: 'DECISION_FORBIDDEN',
        path: item.path,
        message: '输出包含审批、发布决定或无依据的官方考试事实',
        repairable: false,
      })
    }
    const examTerm =
      securityTexts
        .flatMap((securityText) =>
          unsupportedExamFactPatterns.map((pattern) => securityText.match(pattern)?.[0]),
        )
        .find((match) => match !== undefined) ??
      compactExamTerms.find((term) => compactSecurityText.includes(term))
    if (examTerm !== undefined) {
      errors.push({
        code: 'UNSUPPORTED_EXAM_FACT',
        path: item.path,
        message: `输出写出了考试名称或考试相关事实（${examTerm.trim()}）；删除这些名称，改为不指明考试的原创表述`,
        repairable: true,
      })
    }
  }
  return errors
}

function duplicateErrors(values: string[], path: string): GenerationValidationError[] {
  if (new Set(values).size === values.length) return []
  return [
    {
      code: 'DUPLICATE_IDENTIFIER',
      path,
      message: `${path} 必须唯一`,
      repairable: true,
    },
  ]
}

export function normalizedContent(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/\p{Cf}+/gu, '')
    .trim()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .toLocaleLowerCase('en')
}

const sentenceSegmenter = new Intl.Segmenter('en', { granularity: 'sentence' })
// The segmenter already keeps closing quotes, decimals and dotted abbreviations such as
// a.m. inside their sentence, but ends a sentence after a title followed by a name, and
// after a quoted question or exclamation that the sentence goes on from in lower case.
const titleAbbreviation = /\b(?:Mr|Mrs|Ms|Dr|Prof|St)\.$/u
const lowercaseStart = /^\p{Ll}/u

/** English sentences of a text, trimmed. */
export function sentences(value: string): string[] {
  const result: string[] = []
  let pending = ''
  for (const { segment } of sentenceSegmenter.segment(value)) {
    const previous = result.at(-1)
    if (!pending && previous !== undefined && lowercaseStart.test(segment.trim())) {
      result.pop()
      pending = `${previous} `
    }
    pending += segment
    if (titleAbbreviation.test(pending.trimEnd())) continue
    if (pending.trim()) result.push(pending.trim())
    pending = ''
  }
  if (pending.trim()) result.push(pending.trim())
  return result
}

function compactSecurityContent(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '')
    .toLocaleLowerCase('en')
}

export function containsCompleteTerm(content: string, target: string): boolean {
  const contentTokens = normalizedContent(content).split(' ').filter(Boolean)
  const targetTokens = normalizedContent(target).split(' ').filter(Boolean)
  if (targetTokens.length === 0 || targetTokens.length > contentTokens.length) return false
  return contentTokens.some((_, start) =>
    targetTokens.every((token, offset) => contentTokens[start + offset] === token),
  )
}

/**
 * A word in content that looks like an inflected form of a single-word lemma (-s, -es, -d, -ed,
 * -ing, y→ies/ied, a dropped final e or a doubled final consonant). Only used to explain a
 * missing target to a repair; matching itself still requires the lemma as written.
 */
function inflectedFormOf(content: string, lemma: string): string | null {
  const base = normalizedContent(lemma)
  if (!base || base.includes(' ')) return null
  const stems = new Set([base])
  if (base.endsWith('e')) stems.add(base.slice(0, -1))
  if (base.endsWith('y')) stems.add(`${base.slice(0, -1)}i`)
  const last = base.at(-1)
  if (last && /[^aeiouwxy]/u.test(last)) stems.add(`${base}${last}`)
  const suffixes = ['s', 'es', 'd', 'ed', 'ing']
  for (const token of normalizedContent(content).split(' ')) {
    if (token === base) continue
    for (const stem of stems) {
      if (suffixes.some((suffix) => token === `${stem}${suffix}`)) return token
    }
  }
  return null
}

/** Explains a target word written only in an inflected form; empty when none is found. */
function inflectedTargetHint(content: string, lemma: string): string {
  const form = inflectedFormOf(content, lemma)
  return form
    ? `；文中写的是变形“${form}”，规则要求原形“${lemma}”原样出现，改写句子让原形出现（动词可改用情态动词或不定式，名词可改用单数）`
    : ''
}

export function contentSimilarity(left: string, right: string): number {
  const leftTokens = new Set(normalizedContent(left).split(' ').filter(Boolean))
  const rightTokens = new Set(normalizedContent(right).split(' ').filter(Boolean))
  if (leftTokens.size === 0 || rightTokens.size === 0) return 0
  const intersection = [...leftTokens].filter((token) => rightTokens.has(token)).length
  return intersection / new Set([...leftTokens, ...rightTokens]).size
}

function duplicateContentErrors(values: string[], path: string): GenerationValidationError[] {
  const normalized = values.map(normalizedContent)
  const hasDuplicate = new Set(normalized).size !== normalized.length
  const hasHighlySimilarPair = values.some((value, index) =>
    values.slice(index + 1).some((other) => {
      const shortestLength = Math.min(
        normalizedContent(value).split(' ').length,
        normalizedContent(other).split(' ').length,
      )
      return shortestLength >= 4 && contentSimilarity(value, other) >= 0.9
    }),
  )
  if (!hasDuplicate && !hasHighlySimilarPair) return []
  return [
    {
      code: 'DUPLICATE_CONTENT',
      path,
      message: `${path} 不能包含重复内容`,
      repairable: true,
    },
  ]
}

function duplicateExactContentErrors(values: string[], path: string): GenerationValidationError[] {
  const normalized = values.map(normalizedContent)
  if (new Set(normalized).size === normalized.length) return []
  return [
    {
      code: 'DUPLICATE_CONTENT',
      path,
      message: `${path} 不能包含重复内容`,
      repairable: true,
    },
  ]
}

const pronunciationIssueMessage: Record<PronunciationTextIssue, string> = {
  'contains-han': '只填写 IPA 音标本身，不得包含中文、词性或读音说明',
  'not-ipa': '必须填写 IPA 音标，不得使用英文易读拼写或字母加连字符的 respelling',
  'multiple-readings': '只填写一个最常用读音，不得同时列出多个读音',
}

function pronunciationErrors(
  value: LexicalOutput['pronunciationText'],
): GenerationValidationError[] {
  return (['ipa', 'us', 'uk'] as const).flatMap((field) =>
    pronunciationTextIssues(value[field]).map((issue) => ({
      code: 'PRONUNCIATION_NOT_IPA' as const,
      path: `pronunciationText.${field}`,
      message: `${field} ${pronunciationIssueMessage[issue]}：${value[field]}`,
      repairable: true,
    })),
  )
}

export function validateLexicalCandidate(
  value: unknown,
  input: GenerationInput,
): GenerationValidationResult<LexicalOutput> {
  const parsed = lexicalOutputSchema.safeParse(value)
  if (!parsed.success) return { success: false, errors: schemaErrors(parsed.error) }

  const errors = [
    ...unsafeContentErrors(parsed.data),
    ...pronunciationErrors(parsed.data.pronunciationText),
    ...duplicateErrors(
      parsed.data.senses.map((sense) => sense.senseKey),
      'senses.senseKey',
    ),
    ...duplicateErrors(
      parsed.data.senses.map((sense) => String(sense.position)),
      'senses.position',
    ),
  ]

  for (const [senseIndex, sense] of parsed.data.senses.entries()) {
    errors.push(
      ...duplicateErrors(
        sense.examples.map((example) => String(example.position)),
        `senses[${senseIndex}].examples.position`,
      ),
      ...duplicateContentErrors(
        sense.examples.map((example) => example.sentence),
        `senses[${senseIndex}].examples.sentence`,
      ),
    )
    for (const [exampleIndex, example] of sense.examples.entries()) {
      if (
        normalizedContent(example.targetText) !== normalizedContent(input.word.normalizedLemma) ||
        !containsCompleteTerm(example.sentence, example.targetText)
      ) {
        const lemma = input.word.normalizedLemma
        errors.push({
          code: 'TARGET_WORD_MISSING',
          path: `senses[${senseIndex}].examples[${exampleIndex}].sentence`,
          message:
            normalizedContent(example.targetText) !== normalizedContent(lemma)
              ? `第 ${senseIndex + 1} 个词义第 ${exampleIndex + 1} 条例句的 targetText 当前为“${example.targetText}”，必须逐字写“${lemma}”`
              : `第 ${senseIndex + 1} 个词义第 ${exampleIndex + 1} 条例句没有出现完整单词“${lemma}”${inflectedTargetHint(example.sentence, lemma)}`,
          repairable: true,
        })
      }
    }
  }

  if (errors.length > 0) return { success: false, errors }
  if (input.scheme.contentRules.examplesPerSense !== 2) {
    return {
      success: false,
      errors: [
        {
          code: 'BLUEPRINT_MISMATCH',
          path: 'scheme.contentRules.examplesPerSense',
          message: 'lexical-output.v1 仅支持已确认的每词义 2 条例句配置',
          repairable: false,
        },
      ],
    }
  }
  return { success: true, data: parsed.data, errors: [] }
}

function wordCount(paragraphs: string[]): number {
  return paragraphs.join(' ').trim().split(/\s+/u).filter(Boolean).length
}

// Model-chosen identifiers become content-package keys, which only allow lowercase letters,
// digits and hyphens. Rewrite them (and every reference to them) instead of rejecting the text.
function toContentKey(value: string, prefix: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
  if (!slug) return value
  return /^[a-z]/u.test(slug) ? slug : `${prefix}-${slug}`
}

function canonicalizeContentKeys(output: GeneratedContentOutput): void {
  const senseKeys = new Map(
    output.lexical.senses.map((sense) => [sense.senseKey, toContentKey(sense.senseKey, 'sense')]),
  )
  const senseKey = (key: string) => senseKeys.get(key) ?? toContentKey(key, 'sense')
  for (const sense of output.lexical.senses) sense.senseKey = senseKey(sense.senseKey)

  const reading = output.exercise.anchorReading
  reading.contextId = toContentKey(reading.contextId, 'context')
  for (const question of output.exercise.questions) {
    question.questionKey = toContentKey(question.questionKey, 'question')
    question.context.contextKey = toContentKey(question.context.contextKey, 'context')
    if (question.senseKey) question.senseKey = senseKey(question.senseKey)
    for (const meaning of question.learningSupport?.additionalMeanings ?? []) {
      meaning.senseKey = senseKey(meaning.senseKey)
    }
    if (question.format !== 'single_choice') continue
    const optionKeys = new Map(
      question.options.map((option) => [option.key, toContentKey(option.key, 'option')] as const),
    )
    // Models sometimes cite an option by its text instead of its key. An exact match with the
    // text of exactly one option is that option; anything else stays for validation to reject.
    const keyByText = new Map<string, string | null>()
    for (const option of question.options) {
      const text = option.text.trim()
      keyByText.set(text, keyByText.has(text) ? null : option.key)
    }
    const optionKey = (key: string) => {
      const sameText = optionKeys.has(key) ? undefined : keyByText.get(key.trim())
      const original = sameText ?? key
      return optionKeys.get(original) ?? toContentKey(original, 'option')
    }
    for (const option of question.options) option.key = optionKey(option.key)
    question.answer = optionKey(question.answer)
    question.explanationAnswerKey = optionKey(question.explanationAnswerKey)
    for (const analysis of question.optionAnalyses) {
      analysis.optionKey = optionKey(analysis.optionKey)
    }
    question.distractorComparison.correctOptionKey = optionKey(
      question.distractorComparison.correctOptionKey,
    )
    question.distractorComparison.distractorOptionKey = optionKey(
      question.distractorComparison.distractorOptionKey,
    )
  }
}

/**
 * Models sometimes fold the question format into the focus, such as `reading_true_false`.
 * The format has its own field, so such a value still names its focus by its first word.
 */
function questionFocusAlias(
  value: unknown,
): 'reading_comprehension' | 'vocabulary_in_context' | null {
  if (typeof value !== 'string') return null
  const focus = value.trim().toLowerCase()
  if (focus === 'reading_comprehension' || focus === 'vocabulary_in_context') return null
  if (/^reading[_\s-]/u.test(focus)) return 'reading_comprehension'
  if (/^vocabulary[_\s-]/u.test(focus)) return 'vocabulary_in_context'
  return null
}

/**
 * The exercise and its anchor reading each carry the same originality statement. Models often
 * write it once, or beside `exercise` instead of inside it; copy the one they wrote into both
 * places rather than spend a repair call on where it sits.
 */
function placeOriginalityStatements(candidate: object, exercise: unknown): void {
  if (!exercise || typeof exercise !== 'object') return
  const reading = Reflect.get(exercise, 'anchorReading')
  const text = (owner: unknown) => {
    const value =
      owner && typeof owner === 'object' ? Reflect.get(owner, 'originalityStatement') : undefined
    return typeof value === 'string' && value.trim() ? value : undefined
  }
  const statement = text(exercise) ?? text(reading) ?? text(candidate)
  if (!statement) return
  if (text(candidate)) Reflect.deleteProperty(candidate, 'originalityStatement')
  if (!text(exercise)) Reflect.set(exercise, 'originalityStatement', statement)
  if (reading && typeof reading === 'object' && !text(reading)) {
    Reflect.set(reading, 'originalityStatement', statement)
  }
}

/**
 * Validation finds an evidence quote with case, punctuation and spacing ignored, but the content
 * package requires it verbatim. When the quote differs from the context only in punctuation
 * ("throat." for "throat,"), returns the words it names as they are written in the context.
 */
function verbatimEvidenceQuote(context: string, quote: string): string | null {
  const loose = (value: string) =>
    value.normalize('NFKC').replaceAll(/\s+/g, ' ').trim().toLocaleLowerCase('en-US')
  if (loose(context).includes(loose(quote))) return null
  return verbatimTerm(context, quote)
}

/**
 * The exact slice of content that matches term word for word, ignoring case and punctuation.
 * Packages and Client highlights find a target by exact text, so a sentence-initial "Rent"
 * must be recorded as "Rent", not as the lemma.
 */
function verbatimTerm(content: string, term: string): string | null {
  const termWords = normalizedContent(term).split(' ').filter(Boolean)
  if (termWords.length === 0) return null
  const words = [...content.matchAll(/[\p{L}\p{M}\p{N}]+/gu)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
    text: normalizedContent(match[0]),
  }))
  for (let start = 0; start + termWords.length <= words.length; start += 1) {
    if (termWords.every((word, offset) => words[start + offset]?.text === word)) {
      const first = words[start]
      const last = words[start + termWords.length - 1]
      return first && last ? content.slice(first.start, last.end) : null
    }
  }
  return null
}

/** Names the numbers a repair must hit; a bare "out of range" let models return the same text. */
function anchorReadingSizeMessage(
  words: number,
  paragraphs: number,
  profile: { minWords: number; maxWords: number; minParagraphs: number; maxParagraphs: number },
): string {
  // Aim inside the range with a margin: models miscount, and a bare limit left them a few over.
  const high = Math.max(profile.minWords, profile.maxWords - 10)
  const low = Math.max(profile.minWords, profile.maxWords - 20)
  const floorLow = Math.min(profile.maxWords, profile.minWords + 10)
  const floorHigh = Math.min(profile.maxWords, profile.minWords + 20)
  const problems = [
    words > profile.maxWords
      ? `主阅读正文有 ${words} 个英文词，超出上限 ${profile.maxWords}；删减约 ${words - Math.round((low + high) / 2)} 词，使正文落在 ${low}–${high} 词（留出余量，不要贴着上限），不要原样返回`
      : words < profile.minWords
        ? `主阅读正文只有 ${words} 个英文词，少于下限 ${profile.minWords}；补写约 ${Math.round((floorLow + floorHigh) / 2) - words} 词，使正文落在 ${floorLow}–${floorHigh} 词`
        : null,
    paragraphs > profile.maxParagraphs || paragraphs < profile.minParagraphs
      ? `主阅读有 ${paragraphs} 段，须为 ${profile.minParagraphs}–${profile.maxParagraphs} 段`
      : null,
  ].filter(Boolean)
  return problems.length > 0
    ? `${problems.join('；')}；wordCount 写删改后的实际词数`
    : '主阅读的 wordCount 必须等于正文按空白分词的实际词数'
}

export function canonicalizeGeneratedContentCandidate(
  value: unknown,
  input: GenerationInput,
): unknown {
  const compatibilityCandidate = structuredClone(value)
  if (compatibilityCandidate && typeof compatibilityCandidate === 'object') {
    const exercise = Reflect.get(compatibilityCandidate, 'exercise')
    placeOriginalityStatements(compatibilityCandidate, exercise)
    const questions =
      exercise && typeof exercise === 'object' ? Reflect.get(exercise, 'questions') : null
    if (Array.isArray(questions)) {
      for (const question of questions) {
        if (!question || typeof question !== 'object') continue
        const focus = questionFocusAlias(Reflect.get(question, 'focus'))
        if (focus) Reflect.set(question, 'focus', focus)
        const support = Reflect.get(question, 'learningSupport')
        if (!support || typeof support !== 'object') continue
        const example = Reflect.get(support, 'example')
        if (example && typeof example === 'object') {
          Reflect.deleteProperty(example, 'targetText')
        }
      }
    }
  }
  const parsed = generatedContentOutputSchema.safeParse(compatibilityCandidate)
  if (!parsed.success) return value

  const output = parsed.data
  canonicalizeContentKeys(output)
  const normalizedLemma = input.word.normalizedLemma
  for (const sense of output.lexical.senses) {
    for (const example of sense.examples) {
      if (containsCompleteTerm(example.sentence, normalizedLemma)) {
        example.targetText = verbatimTerm(example.sentence, normalizedLemma) ?? normalizedLemma
      }
    }
  }

  output.exercise.anchorReading.wordCount = wordCount(output.exercise.anchorReading.paragraphs)
  const targetOccurrences = output.exercise.anchorReading.paragraphs.flatMap((paragraph, index) =>
    containsCompleteTerm(paragraph, normalizedLemma)
      ? [
          {
            paragraph: index + 1,
            text: verbatimTerm(paragraph, normalizedLemma) ?? normalizedLemma,
          },
        ]
      : [],
  )
  if (targetOccurrences.length > 0) {
    output.exercise.anchorReading.targetOccurrences = targetOccurrences
  }
  const readingTranslations = splitReadingTranslation(
    output.exercise.anchorReading.translationZh,
    output.exercise.anchorReading.paragraphs.length,
  )
  if (readingTranslations) {
    output.exercise.anchorReading.translationZh = readingTranslations.join('\n\n')
  }
  for (const question of output.exercise.questions) {
    if (question.evidence) {
      const quote = verbatimEvidenceQuote(question.context.text, question.evidence.quote)
      if (quote) question.evidence.quote = quote
    }
  }
  for (const question of output.exercise.questions) {
    // A reading context may leave the word out, but still names the word it belongs to.
    if (
      question.focus === 'reading_comprehension' ||
      containsCompleteTerm(question.context.text, normalizedLemma)
    ) {
      question.context.targetText =
        verbatimTerm(question.context.text, normalizedLemma) ?? normalizedLemma
    }
  }

  for (const question of output.exercise.questions) {
    if (question.focus === 'reading_comprehension') {
      delete question.learningSupport
      continue
    }
    const support = question.learningSupport
    const directlyReferenced = output.lexical.senses.find(
      (sense) => sense.senseKey === question.senseKey,
    )
    const supportReferenced = support
      ? output.lexical.senses.find(
          (sense) =>
            sense.definitionZh === support.definitionZh ||
            sense.examples.some(
              (example) =>
                example.sentence === support.example.sentence &&
                example.translationZh === support.example.translationZh,
            ),
        )
      : undefined
    const sense =
      directlyReferenced ??
      supportReferenced ??
      (output.lexical.senses.length === 1 ? output.lexical.senses[0] : undefined)
    if (!sense || !support) continue

    const referencedExample = sense.examples.find(
      (example) =>
        example.sentence === support.example.sentence &&
        example.translationZh === support.example.translationZh,
    )
    const example = referencedExample ?? sense.examples[0]
    if (!example) continue
    question.senseKey = sense.senseKey
    question.learningSupport = {
      ...support,
      definitionZh: sense.definitionZh,
      example: {
        sentence: example.sentence,
        translationZh: example.translationZh,
      },
      additionalMeanings: support.additionalMeanings.flatMap((meaning) => {
        const referenced = output.lexical.senses.find(
          (item) => item.senseKey === meaning.senseKey && item.senseKey !== sense.senseKey,
        )
        return referenced
          ? [{ senseKey: referenced.senseKey, definitionZh: referenced.definitionZh }]
          : []
      }),
    }
  }
  return output
}

type QuestionBlueprint = GenerationInput['scheme']['contentRules']['questionBlueprint']

const questionTypeLabels: Record<keyof QuestionBlueprint, string> = {
  readingSingleChoice: '阅读理解单选',
  vocabularySingleChoice: '语境词汇单选',
  readingTrueFalse: '阅读理解判断',
  vocabularyTrueFalse: '语境词汇判断',
}

function questionTypeOf(
  question: Pick<ExerciseOutput['questions'][number], 'format' | 'focus'>,
): keyof QuestionBlueprint {
  const vocabulary = question.focus === 'vocabulary_in_context'
  if (question.format === 'true_false')
    return vocabulary ? 'vocabularyTrueFalse' : 'readingTrueFalse'
  return vocabulary ? 'vocabularySingleChoice' : 'readingSingleChoice'
}

/**
 * States the counts per question type and the smallest change that reaches the blueprint. A bare
 * "does not match" left repairs guessing; most mismatches are questions the model never wrote.
 */
function blueprintMismatchMessage(
  questions: ExerciseOutput['questions'],
  blueprint: QuestionBlueprint,
): string {
  const types = Object.keys(questionTypeLabels) as Array<keyof QuestionBlueprint>
  const positionsOf = (type: keyof QuestionBlueprint) =>
    questions.flatMap((question, index) => (questionTypeOf(question) === type ? [index + 1] : []))
  const counts = types.map((type) => {
    const positions = positionsOf(type)
    return `${questionTypeLabels[type]}现有 ${positions.length} 题${positions.length ? `（第 ${positions.join('、')} 题）` : ''}，要求 ${blueprint[type]} 题`
  })
  const surplus = types.flatMap((type) => positionsOf(type).slice(blueprint[type]))
  const missing = types.flatMap((type) =>
    Array.from({ length: Math.max(0, blueprint[type] - positionsOf(type).length) }, () => type),
  )
  const rewritten = Math.min(surplus.length, missing.length)
  const actions = [
    ...surplus
      .slice(0, rewritten)
      .map((position, index) => {
        const type = missing[index]
        return type ? `把第 ${position} 题改写成${questionTypeLabels[type]}题` : ''
      })
      .filter(Boolean),
    ...(missing.length > rewritten
      ? [
          `在末尾补写${missing
            .slice(rewritten)
            .map((type) => questionTypeLabels[type])
            .join('、')}各一题，position 接续`,
        ]
      : []),
    ...surplus.slice(rewritten).map((position) => `删除第 ${position} 题`),
  ]
  const total = types.reduce((sum, type) => sum + blueprint[type], 0)
  return `题型数量不符：现有 ${questions.length} 题，要求 ${total} 题。${counts.join('；')}。需要：${actions.join('；')}；新写或改写的题须满足该题型的全部字段要求，其他题不动`
}

export function validateExerciseCandidate(
  value: unknown,
  input: GenerationInput,
  lexical: LexicalOutput,
): GenerationValidationResult<ExerciseOutput> {
  const legacyParsed = exerciseOutputSchema.safeParse(value)
  const generatedParsed = legacyParsed.success
    ? null
    : generatedExerciseOutputSchema.safeParse(value)
  const parsed = legacyParsed.success
    ? legacyParsed
    : generatedParsed?.success
      ? exerciseOutputSchema.safeParse(projectGeneratedExerciseOutput(generatedParsed.data))
      : legacyParsed
  if (!parsed.success) return { success: false, errors: schemaErrors(parsed.error) }

  const output = parsed.data
  const errors = [
    ...unsafeContentErrors(output),
    ...duplicateErrors(
      output.questions.map((question) => question.questionKey),
      'questions.questionKey',
    ),
    ...duplicateErrors(
      output.questions.map((question) => String(question.position)),
      'questions.position',
    ),
    ...duplicateErrors(
      output.questions.map((question) => question.context.contextKey),
      'questions.context.contextKey',
    ),
    ...duplicateExactContentErrors(
      output.questions.map((question) => question.context.text),
      'questions.context.text',
    ),
  ]

  const actualWordCount = wordCount(output.anchorReading.paragraphs)
  const readingProfile = input.scheme.contentRules.anchorReading
  if (
    output.anchorReading.wordCount !== actualWordCount ||
    actualWordCount < readingProfile.minWords ||
    actualWordCount > readingProfile.maxWords ||
    output.anchorReading.paragraphs.length < readingProfile.minParagraphs ||
    output.anchorReading.paragraphs.length > readingProfile.maxParagraphs
  ) {
    errors.push({
      code: 'BLUEPRINT_MISMATCH',
      path: 'anchorReading',
      message: anchorReadingSizeMessage(
        actualWordCount,
        output.anchorReading.paragraphs.length,
        readingProfile,
      ),
      repairable: true,
    })
  }

  if (
    !splitReadingTranslation(
      output.anchorReading.translationZh,
      output.anchorReading.paragraphs.length,
    )
  ) {
    errors.push({
      code: 'BLUEPRINT_MISMATCH',
      path: 'anchorReading.translationZh',
      message: `译文必须按英文正文的 ${output.anchorReading.paragraphs.length} 个段落逐段翻译，段落之间空一行`,
      repairable: true,
    })
  }

  for (const [index, occurrence] of output.anchorReading.targetOccurrences.entries()) {
    const paragraph = output.anchorReading.paragraphs[occurrence.paragraph - 1]
    if (
      normalizedContent(occurrence.text) !== normalizedContent(input.word.normalizedLemma) ||
      !paragraph ||
      !containsCompleteTerm(paragraph, occurrence.text)
    ) {
      errors.push({
        code: 'TARGET_WORD_MISSING',
        path: `anchorReading.targetOccurrences[${index}]`,
        message: '主阅读目标词定位必须命中声明的段落文本',
        repairable: true,
      })
    }
  }

  if (
    !containsCompleteTerm(output.anchorReading.paragraphs.join(' '), input.word.normalizedLemma)
  ) {
    errors.push({
      code: 'TARGET_WORD_MISSING',
      path: 'anchorReading.paragraphs',
      message: `主阅读没有出现完整单词“${input.word.normalizedLemma}”${inflectedTargetHint(
        output.anchorReading.paragraphs.join(' '),
        input.word.normalizedLemma,
      )}`,
      repairable: true,
    })
  }

  const senseKeys = new Set(lexical.senses.map((sense) => sense.senseKey))
  errors.push(
    ...duplicateContentErrors(
      output.questions.map((question) => question.prompt),
      'questions.prompt',
    ),
  )
  for (const [index, question] of output.questions.entries()) {
    const lemma = input.word.normalizedLemma
    const wrongTarget = normalizedContent(question.context.targetText) !== normalizedContent(lemma)
    if (
      wrongTarget ||
      (question.focus === 'vocabulary_in_context' &&
        !containsCompleteTerm(question.context.text, question.context.targetText))
    ) {
      errors.push({
        code: 'TARGET_WORD_MISSING',
        path: `questions[${index}].context.targetText`,
        message: wrongTarget
          ? `第 ${index + 1} 题 context.targetText 当前为“${question.context.targetText}”，必须逐字写“${lemma}”`
          : `第 ${index + 1} 题是语境词汇题，但本题 context.text 没有出现完整单词“${lemma}”${inflectedTargetHint(question.context.text, lemma)}；只改写本题语境，让该词自然出现`,
        repairable: true,
      })
    }
    const contextWordCount = wordCount([question.context.text])
    const { minWords: minimumWords, maxWords: maximumWords } =
      questionContextLengthRules[question.focus]
    const sentenceCount = sentences(question.context.text).length
    if (
      contextWordCount < minimumWords ||
      contextWordCount > maximumWords ||
      (question.focus === 'vocabulary_in_context' && (sentenceCount < 1 || sentenceCount > 2))
    ) {
      errors.push({
        code: 'CONTEXT_LENGTH_INVALID',
        path: `questions[${index}].context.text`,
        message:
          contextWordCount < minimumWords || contextWordCount > maximumWords
            ? `语境有 ${contextWordCount} 个英文词，须为 ${minimumWords}–${maximumWords} 个`
            : `语境有 ${sentenceCount} 句，须为一至两句`,
        repairable: true,
      })
    }
    if (question.focus === 'vocabulary_in_context' && !senseKeys.has(question.senseKey ?? '')) {
      errors.push({
        code: 'CONTEXT_REF_INVALID',
        path: `questions[${index}].senseKey`,
        message: '语境词汇题必须引用已验证词义',
        repairable: true,
      })
    } else if (question.senseKey && !senseKeys.has(question.senseKey)) {
      // The content package rejects any unknown sense reference; catch it here so repair can fix it.
      errors.push({
        code: 'CONTEXT_REF_INVALID',
        path: `questions[${index}].senseKey`,
        message: '题目引用的词义不存在；阅读理解题不填 senseKey，或引用已验证词义',
        repairable: true,
      })
    }
    if (question.focus === 'vocabulary_in_context') {
      const sense = lexical.senses.find((item) => item.senseKey === question.senseKey)
      const support = question.learningSupport
      const exampleMatches =
        sense &&
        support &&
        sense.examples.some(
          (example) =>
            normalizedContent(example.sentence) === normalizedContent(support.example.sentence) &&
            example.translationZh === support.example.translationZh,
        )
      if (
        !sense ||
        !support ||
        support.definitionZh !== sense.definitionZh ||
        !exampleMatches ||
        support.additionalMeanings.some((meaning) => {
          const referenced = lexical.senses.find((item) => item.senseKey === meaning.senseKey)
          return !referenced || referenced.definitionZh !== meaning.definitionZh
        })
      ) {
        errors.push({
          code: 'CONTEXT_REF_INVALID',
          path: `questions[${index}].learningSupport`,
          message: '语境词汇题的学习资料必须完整引用已验证 lexical 输出',
          repairable: true,
        })
      }
    } else if (question.learningSupport) {
      errors.push({
        code: 'BLUEPRINT_MISMATCH',
        path: `questions[${index}].learningSupport`,
        message: '阅读理解题不重复携带词汇学习资料',
        repairable: true,
      })
    }
    const normalizedEvidence = normalizedContent(question.evidence.quote)
    if (
      normalizedEvidence.length === 0 ||
      !normalizedContent(question.context.text).includes(normalizedEvidence)
    ) {
      errors.push({
        code: 'EVIDENCE_NOT_FOUND',
        path: `questions[${index}].evidence.quote`,
        message: '题目证据必须能在引用语境中定位',
        repairable: true,
      })
    }
    if (question.format === 'single_choice') {
      const optionKeys = question.options.map((option) => option.key)
      errors.push(...duplicateErrors(optionKeys, `questions[${index}].options.key`))
      errors.push(
        ...duplicateContentErrors(
          question.options.map((option) => option.text),
          `questions[${index}].options.text`,
        ),
      )
      if (!optionKeys.includes(question.answer)) {
        errors.push({
          code: 'ANSWER_INVALID',
          path: `questions[${index}].answer`,
          message: '单选题答案必须命中一个唯一选项 key',
          repairable: true,
        })
      }
      if (question.explanationAnswerKey !== question.answer) {
        errors.push({
          code: 'ANSWER_EXPLANATION_MISMATCH',
          path: `questions[${index}].explanationAnswerKey`,
          message: '单选题解析声明的答案必须与正确答案一致',
          repairable: true,
        })
      }
    } else if (question.explanationAnswer !== question.answer) {
      errors.push({
        code: 'ANSWER_EXPLANATION_MISMATCH',
        path: `questions[${index}].explanationAnswer`,
        message: '判断题解析声明的答案必须与正确答案一致',
        repairable: true,
      })
    }
  }

  const positions = output.questions.map((question) => question.position).sort((a, b) => a - b)
  if (positions.some((position, index) => position !== index + 1)) {
    errors.push({
      code: 'BLUEPRINT_MISMATCH',
      path: 'questions.position',
      message: '题目位置必须从 1 开始连续排列',
      repairable: true,
    })
  }

  const blueprint = input.scheme.contentRules.questionBlueprint
  const actualBlueprint = {
    readingSingleChoice: output.questions.filter(
      (question) =>
        question.format === 'single_choice' && question.focus === 'reading_comprehension',
    ).length,
    vocabularySingleChoice: output.questions.filter(
      (question) =>
        question.format === 'single_choice' && question.focus === 'vocabulary_in_context',
    ).length,
    readingTrueFalse: output.questions.filter(
      (question) => question.format === 'true_false' && question.focus === 'reading_comprehension',
    ).length,
    vocabularyTrueFalse: output.questions.filter(
      (question) => question.format === 'true_false' && question.focus === 'vocabulary_in_context',
    ).length,
  }
  if (
    (Object.keys(blueprint) as Array<keyof typeof blueprint>).some(
      (key) => blueprint[key] !== actualBlueprint[key],
    )
  ) {
    errors.push({
      code: 'BLUEPRINT_MISMATCH',
      path: 'questions',
      message: blueprintMismatchMessage(output.questions, blueprint),
      repairable: true,
    })
  }

  if (errors.length > 0) return { success: false, errors }
  return { success: true, data: output, errors: [] }
}

function contentKeyErrors(output: GeneratedContentOutput): GenerationValidationError[] {
  const keys: Array<[path: string, value: string]> = [
    ...output.lexical.senses.map(
      (sense, index) => [`lexical.senses[${index}].senseKey`, sense.senseKey] as [string, string],
    ),
    ['exercise.anchorReading.contextId', output.exercise.anchorReading.contextId],
  ]
  for (const [index, question] of output.exercise.questions.entries()) {
    const path = `exercise.questions[${index}]`
    keys.push(
      [`${path}.questionKey`, question.questionKey],
      [`${path}.context.contextKey`, question.context.contextKey],
    )
    if (question.senseKey) keys.push([`${path}.senseKey`, question.senseKey])
    if (question.format === 'single_choice') {
      for (const [optionIndex, option] of question.options.entries()) {
        keys.push([`${path}.options[${optionIndex}].key`, option.key])
      }
    }
  }
  return keys.flatMap(([path, value]) =>
    contentKeySchema.safeParse(value).success
      ? []
      : [
          {
            code: 'IDENTIFIER_INVALID' as const,
            path,
            message: `${path} 只能使用小写英文字母、数字和连字符，并以字母开头，例如 give-up`,
            repairable: true,
          },
        ],
  )
}

/**
 * Vocabulary questions per sense must follow the card's allocation (#239). Only runs whose frozen
 * prompt carried the allocation are held to it; questions with a missing or unknown sense are
 * reported by the exercise checks instead. A quality finding, not a validity one: the stage runner
 * asks for one repair and keeps an otherwise valid draft when the repair does not fix it.
 */
export function senseAllocationErrors(
  output: GeneratedContentOutput,
  input: GenerationInput,
): GenerationValidationError[] {
  if (!input.promptTemplates.task.includes(SENSE_ALLOCATION_HEADING)) return []
  const ranks = new Map(
    [...output.lexical.senses]
      .sort((left, right) => left.position - right.position)
      .map((sense, index) => [sense.senseKey, index] as const),
  )
  const vocabulary = output.exercise.questions.filter(
    (question) => question.focus === 'vocabulary_in_context',
  )
  const actual = Array.from({ length: ranks.size }, () => 0)
  for (const question of vocabulary) {
    const rank = question.senseKey === undefined ? undefined : ranks.get(question.senseKey)
    if (rank === undefined) return []
    actual[rank] = (actual[rank] ?? 0) + 1
  }
  const expected = senseQuestionCounts(vocabulary.length, ranks.size)
  if (expected.every((count, index) => count === actual[index])) return []
  const describe = (counts: number[]) =>
    counts.map((count, index) => `第 ${index + 1} 个义项 ${count} 题`).join('、')
  return [
    {
      code: 'SENSE_ALLOCATION_MISMATCH',
      path: 'exercise.questions',
      message: `词汇题考查的义项与创作卡分配不符：列出 ${ranks.size} 个义项时应为${describe(expected)}，实际为${describe(actual)}。按创作卡的${SENSE_ALLOCATION_HEADING}修改对应词汇题的 senseKey、语境和学习支持`,
      repairable: true,
    },
  ]
}

export function validateGeneratedContentCandidate(
  value: unknown,
  input: GenerationInput,
): GenerationValidationResult<GeneratedContentOutput> {
  // The Adapter returns text only when no bounded syntax repair could parse it. Asking the
  // model to repair it would regenerate the whole package from a broken, re-escaped copy.
  if (typeof value === 'string') {
    return {
      success: false,
      errors: [
        {
          code: 'OUTPUT_NOT_JSON',
          path: '',
          message: '模型返回的内容不是可解析的 JSON',
          repairable: false,
        },
      ],
    }
  }
  const parsed = generatedContentOutputSchema.safeParse(value)
  if (!parsed.success) return { success: false, errors: schemaErrors(parsed.error) }
  // Every part is checked before returning, so the single repair call sees all the problems.
  const identifierErrors = contentKeyErrors(parsed.data)
  const lexical = validateLexicalCandidate(parsed.data.lexical, input)
  const exercise = validateExerciseCandidate(
    projectGeneratedExerciseOutput(parsed.data.exercise),
    input,
    lexical.success ? lexical.data : parsed.data.lexical,
  )
  const analysisErrors: GenerationValidationError[] = []
  for (const [index, question] of parsed.data.exercise.questions.entries()) {
    if (question.format !== 'single_choice') continue
    const optionKeys = new Set(question.options.map((option) => option.key))
    const analysisKeys = question.optionAnalyses.map((analysis) => analysis.optionKey)
    const correct = question.optionAnalyses.filter((analysis) => analysis.role === 'correct')
    const strongest = question.optionAnalyses.filter(
      (analysis) => analysis.role === 'strongest-distractor',
    )
    if (
      new Set(analysisKeys).size !== optionKeys.size ||
      analysisKeys.some((key) => !optionKeys.has(key)) ||
      correct.length !== 1 ||
      correct[0]?.optionKey !== question.answer ||
      strongest.length !== 1 ||
      strongest[0]?.optionKey === question.answer
    ) {
      analysisErrors.push({
        code: 'ANSWER_EXPLANATION_MISMATCH',
        path: `questions[${index}].optionAnalyses`,
        message: `第 ${index + 1} 题选项为 ${[...optionKeys].join('、')}，答案为 ${question.answer}；optionAnalyses 现为 ${
          question.optionAnalyses
            .map((analysis) => `${analysis.optionKey}=${analysis.role}`)
            .join('、') || '空'
        }。须为每个选项各写一条解析，${question.answer} 标 correct，另选恰好一个非答案选项标 strongest-distractor`,
        repairable: true,
      })
    }
    if (
      question.distractorComparison.correctOptionKey !== question.answer ||
      question.distractorComparison.distractorOptionKey !== strongest[0]?.optionKey
    ) {
      analysisErrors.push({
        code: 'ANSWER_EXPLANATION_MISMATCH',
        path: `questions[${index}].distractorComparison`,
        message: `第 ${index + 1} 题 distractorComparison 现为 correctOptionKey=${question.distractorComparison.correctOptionKey}、distractorOptionKey=${question.distractorComparison.distractorOptionKey}；应为 correctOptionKey=${question.answer}、${
          strongest.length === 1 && strongest[0]?.optionKey !== question.answer
            ? `distractorOptionKey=${strongest[0]?.optionKey}`
            : 'distractorOptionKey 写 optionAnalyses 中唯一标 strongest-distractor 的选项'
        }，对比文字讨论的也必须是这两个选项`,
        repairable: true,
      })
    }
  }
  const errors = [...identifierErrors, ...lexical.errors, ...exercise.errors, ...analysisErrors]
  if (errors.length > 0) return { success: false, errors }
  return {
    success: true,
    data: parsed.data,
    errors: [],
  }
}
