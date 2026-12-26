import type { FindingDraft } from '../rule-catalog'
import { hanCount } from '../text'
import type { QualityRuleContext } from './context'

const verdictSubject =
  '(?:说法|表述|陈述|命题|该句|判断|改述|改写|理解|题干|解释)(?:是|为|因此|所以|应为|应|判)*'
const saysFalse = new RegExp(
  `${verdictSubject}(?:错误|不正确|不成立|不对|有误)|(?:为|是)假|判断为错|(?:^|[。；])(?:错误|不正确|不是)[。，]|与(?:原文|原句|语境)(?:不符|相反|矛盾)`,
  'u',
)
const saysTrue = new RegExp(
  `${verdictSubject}(?:正确|成立|准确)|(?:为|是)真|判断为对|(?:^|[。；])(?:正确|是的)[。，]|与(?:原文|原句|语境|原意)(?:一致|相符)`,
  'u',
)
const verdictOpening = /^陈述(正确|错误)。/u
const turn = /但|却|不过|然而/u

/** The verdict a true/false explanation states, or null when it states none or both. */
function statedVerdict(explanation: string): boolean | null {
  const opening = verdictOpening.exec(explanation.trim())
  if (opening) return opening[1] === '正确'
  const saysItIsTrue = saysTrue.test(explanation)
  if (saysItIsTrue === saysFalse.test(explanation)) return null
  // "陈述正确理解了词义，但颠倒了顺序" grants one part and still rejects the statement.
  if (saysItIsTrue && turn.test(explanation)) return null
  return saysItIsTrue
}

const minimumExplanationHan = 12

const optionSubject = String.raw`(?<![A-Za-z])(?<subject>[A-D])(?![A-Za-z])\s*(?:选项|项)?\s*`
const comparisonObject = String.raw`[^A-D，,。；;！？!?\n]{0,60}?[A-D](?![A-Za-z])\s*(?:选项|项)?\s*`
const preferredPredicate = '更(?:准确|合适|恰当)'
const comparisons = [
  new RegExp(`${optionSubject}比\\s*${comparisonObject}${preferredPredicate}`, 'gu'),
  new RegExp(
    `(?:相比(?:于)?|相较(?:于)?)\\s*${comparisonObject}[，,]\\s*${optionSubject}${preferredPredicate}`,
    'gu',
  ),
]
// An action and its letter form one assertion; no comparison object is scanned a second time.
const explicitAnswer =
  /(?:应该?选|应当选|故选|所以选|因此选|选择|指向|支持|正确答案(?:应)?(?:是|为)?|答案(?:应)?(?:是|为)|正确选项(?:是|为)?)\s*(?:选项\s*)?([A-D])(?![A-Za-z])/gu
const standaloneAnswer =
  /(?<![A-Za-z])([A-D])(?![A-Za-z])\s*(?:选项|项)?\s*(?:正确|才是答案|是正确答案|为正确答案|[更最](?:准确|合适|恰当))/gu
const localBoundary = /[，。；！？,;!?\n]|但是|然而|而是|而应|不过|但|却|仍然|因此|所以/gu
const localNegation =
  /(?:不|没|无法|难以|别|勿|无需|而非|并非)(?:能|够|可|以|足以|要|应|该|当|是|有|仅|只|再|直接|轻易|随意|随便|一味|盲目|认为|认定|确定|证明|说明|表明|排除|支持|选择|说|\s)*$/u
const negatedReason = /(?:而不是|并非|而非)(?:只|仅)?(?:依据|根据|凭)[^，。；！？,;!?\n]*$/u
// A rejected reason may be arbitrarily long, but cannot cross a clause boundary or the
// previous answer assertion. E.g. "不能仅凭雪和跳跃选择 B，应选 C" rejects only B.
const prohibitedReason = /不能\s*(?:仅|只)?(?:凭|根据|依据|据此|因)[^，。；！？,;!?\n]*$/u
const ambiguousSubject = /(?:或(?:者)?|还是|和|与|以及|、)\s*$/u
const uncertainClaim =
  /(?:是否|能否|可能|也许|或许|未必|不一定|不见得|无论|无法判断|难以判断|不能确定|无法确定)\s*(?:认为|认定|说明|证明)?\s*$/u
const unresolvedComparisonObject = /(?:相比(?:于)?|相较(?:于)?)[^，,。；;！？!?\n]*[，,]/gu
const unresolvedComparison = /比(?!较)[^，,。；;！？!?\n]*?更(?:准确|合适|恰当)/gu

function localPrefix(text: string, start: number, previousEnd = 0): string {
  const prefix = text.slice(previousEnd, start)
  const boundary = [...prefix.matchAll(localBoundary)].at(-1)
  return boundary ? prefix.slice(boundary.index + boundary[0].length) : prefix
}

function isNegated(prefix: string): boolean {
  return localNegation.test(prefix) || negatedReason.test(prefix) || prohibitedReason.test(prefix)
}

function isAssertion(prefix: string): boolean {
  return !isNegated(prefix) && !ambiguousSubject.test(prefix) && !uncertainClaim.test(prefix)
}

function claimedLetters(text: string): string[] {
  const letters: string[] = []
  let remaining = text.normalize('NFKC')
  // Parse whole comparisons before splitting at commas: "相比……A，C 更准确" spans two clauses.
  // Mask even negated comparisons so their object can never become a standalone answer claim.
  for (const pattern of comparisons) {
    remaining = remaining.replace(pattern, (match: string, subject: string, start: number) => {
      if (isAssertion(localPrefix(remaining, start))) letters.push(subject)
      return '；'.padEnd(match.length, ' ')
    })
  }
  // Unsupported comparison shapes cannot establish a subject. Suppress the whole relation,
  // including answer-looking words inside its object; independent assertions outside it survive.
  remaining = remaining.replace(unresolvedComparisonObject, (match) =>
    '；'.padEnd(match.length, ' '),
  )
  remaining = remaining.replace(unresolvedComparison, (match) => '；'.padEnd(match.length, ' '))
  for (const clause of remaining.split(/[。；！？;!?\n]/u)) {
    let previousEnd = 0
    for (const match of clause.matchAll(explicitAnswer)) {
      if (isAssertion(localPrefix(clause, match.index, previousEnd))) {
        letters.push(match[1] ?? '')
      }
      previousEnd = match.index + match[0].length
    }
    previousEnd = 0
    const remainingClause = clause.replace(explicitAnswer, (match) =>
      '；'.padEnd(match.length, ' '),
    )
    for (const match of remainingClause.matchAll(standaloneAnswer)) {
      const prefix = localPrefix(remainingClause, match.index, previousEnd)
      if (isAssertion(prefix)) letters.push(match[1] ?? '')
      previousEnd = match.index + match[0].length
    }
  }
  return letters
}

export function analysisRules(context: QualityRuleContext): FindingDraft[] {
  const module = context.analysis
  if (!module) return []
  const questions = new Map(
    (context.practice?.payload.questions ?? []).map((question) => [question.questionKey, question]),
  )
  const findings: FindingDraft[] = []
  for (const item of module.payload.questionAnalyses) {
    const locator = { moduleKey: module.moduleKey, questionKey: item.questionKey }
    const question = questions.get(item.questionKey)
    if (question?.questionType === 'true-false.v1') {
      const explanation = item.answerExplanationZh
      const verdict = statedVerdict(explanation)
      if (verdict !== null && verdict !== question.answer.value) {
        findings.push({
          ruleId: 'AN-TF-CONFLICT',
          locator: { ...locator, field: 'answerExplanationZh' },
          evidence: explanation,
          messageZh: `答案为“${question.answer.value ? '正确' : '错误'}”，解析的结论却相反`,
        })
      }
    }
    if (question?.questionType === 'single-choice.v1') {
      // Options are reordered before saving (ADR 0092 §7a); an explanation that still names the
      // old letter now points at another option.
      const answerPosition = question.options.find(
        (option) => option.optionKey === question.answer.optionKey,
      )?.position
      const answerLetter = answerPosition ? 'ABCD'[answerPosition - 1] : undefined
      const comparison = item.distractorComparison
      const claims = [
        { field: 'answerExplanationZh', text: item.answerExplanationZh },
        { field: 'coreAnalysisZh', text: item.coreAnalysisZh },
        ...(comparison
          ? [
              { field: 'distractorComparison.conclusionZh', text: comparison.conclusionZh },
              { field: 'distractorComparison.correctPointZh', text: comparison.correctPointZh },
            ]
          : []),
      ]
      const wrong = answerLetter
        ? claims
            .map((claim) => ({
              ...claim,
              letter: claimedLetters(claim.text).find((letter) => letter !== answerLetter),
            }))
            .find((claim) => claim.letter)
        : undefined
      if (wrong) {
        findings.push({
          ruleId: 'AN-ANSWER-LETTER',
          locator: { ...locator, field: wrong.field },
          evidence: wrong.text,
          messageZh: `当前答案是 ${answerLetter}，解析明确认定的答案是 ${wrong.letter}`,
        })
      }
    }
    // The generation adapter fills coreAnalysisZh from the same explanation, so only length is a signal.
    if (hanCount(item.answerExplanationZh) < minimumExplanationHan) {
      findings.push({
        ruleId: 'AN-THIN',
        locator: { ...locator, field: 'answerExplanationZh' },
        evidence: item.answerExplanationZh,
        messageZh: '答案解析过短，没有说明为什么',
      })
    }
  }
  return findings
}
