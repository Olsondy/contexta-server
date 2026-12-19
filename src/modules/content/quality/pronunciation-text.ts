/**
 * One definition of "this pronunciation field is not a single IPA transcription", shared by the
 * generation validation (which asks the model to repair) and the quality rules (which grade).
 */

/** IPA letters and marks that never occur in ordinary English spelling. */
export const ipaSymbol = /[ɑɐɒæɔəɚɛɜɝɞɪʊʌθðʃʒŋɹɾɡɫʔʧʤˈˌːˑ]|̃/u
/** English broad transcription never needs upper case, digits or the letters c, q, x and y. */
const nonIpaLetters = /[A-Z0-9cqxy]/u
/** Lower-case respelling such as “pree-vee-uhs” or “ih-MURJ”. */
const hyphenatedLetters = /[A-Za-z]+-[A-Za-z]+/u
/** Two transcriptions in one field, such as “/ˈrekɔːd/; /rɪˈkɔːd/” or “/a/ or /b/”. */
const multipleReadings = /\/[^/]+\/[^/]*\/[^/]+\/|\][^[\]]*\[/u

const hanCharacter = /\p{Script=Han}/u

/** Upper-case respelling such as “MAT-er”; never true once the text carries IPA symbols. */
export function looksLikeRespelling(value: string): boolean {
  const text = value.trim()
  if (!text || /[ɐ-˿ᴀ-᷿]/u.test(text)) return false
  return /\b[A-Z][A-Za-z]*(?:-[A-Za-z]+)+\b/u.test(text)
}

export function ipaLetters(value: string): string {
  return value.replace(/[/[\]\s.,;()ˈˌː-]/gu, '')
}

export type PronunciationTextIssue = 'contains-han' | 'not-ipa' | 'multiple-readings'

/** Problems that make a field unusable as one IPA transcription; empty when it looks fine. */
export function pronunciationTextIssues(value: string): PronunciationTextIssue[] {
  if (hanCharacter.test(value)) return ['contains-han']
  const issues: PronunciationTextIssue[] = []
  const respelled = !ipaSymbol.test(value) && hyphenatedLetters.test(value)
  if (looksLikeRespelling(value) || respelled || nonIpaLetters.test(ipaLetters(value))) {
    issues.push('not-ipa')
  }
  if (multipleReadings.test(value)) issues.push('multiple-readings')
  return issues
}
