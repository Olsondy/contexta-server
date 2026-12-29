const phonemeReplacements: ReadonlyArray<readonly [RegExp, string]> = [
  [/\([^)]*\)/g, ''],
  [/[/[\]"'“”.\sː‿]|\u032C/g, ''],
  [/ɡ/g, 'g'],
  [/[ɹɻ]/g, 'r'],
  [/ɫ/g, 'l'],
  [/ɾ/g, 't'],
  [/ɐ/g, 'ə'],
  [/ʤ/g, 'dʒ'],
  [/ʧ/g, 'tʃ'],
  [/ɝ/g, 'ɜr'],
  [/ɚ/g, 'ər'],
  [/rr/g, 'r'],
  [/ɛ/g, 'e'],
  [/eɪ/g, 'A'],
  [/aɪ/g, 'I'],
  [/ɔɪ/g, 'Y'],
  [/aʊ/g, 'W'],
  [/[oə]ʊ/g, 'O'],
  [/o/g, 'O'],
  [/eə/g, 'e'],
  [/[ɒɔ]/g, 'ɑ'],
  [/ɜ/g, 'ə'],
  [/u/g, 'ʊ'],
]

const unstressedReplacements: ReadonlyArray<readonly [RegExp, string]> = [
  [/[ˈˌ]/g, ''],
  [/ntʃ/g, 'nʃ'],
  [/er|ær/g, 'ær'],
  [/[əɪi]+/g, 'ə'],
  [/ə([lnm])/g, '$1'],
]

/** ADR 0124. Changing these rules requires recomputing the stored reading keys. */
export function readingKey(phonetic: string | null | undefined): string {
  let key = phonetic?.normalize('NFD').replace(/\u0329/g, '') ?? ''
  for (const [pattern, replacement] of phonemeReplacements) {
    key = key.replace(pattern, replacement)
  }
  const stress = key.indexOf('ˈ')
  const syllablesBeforeStress =
    stress > 0 ? (key.slice(0, stress).match(/[AIYWOaeiæɑəɪʊʌ]+/g) ?? []).length : 0
  for (const [pattern, replacement] of unstressedReplacements) {
    key = key.replace(pattern, replacement)
  }
  return /[A-Za-zÀ-ÖØ-öø-ʯ]/u.test(key) ? `${syllablesBeforeStress}:${key}` : ''
}
