import { describe, expect, it } from 'vitest'
import { containsForbiddenOfficialExamMaterial } from '@/modules/content/generation/official-content-policy'

describe('official exam material policy', () => {
  it.each([
    '雅思词汇',
    '面向雅思备考学习者生成原创、非官方的学术词汇练习',
    'TOEFL learners need original academic reading practice.',
    '不得复制雅思官方真题，也不能声称机构背书。',
    'Never reproduce official IELTS questions or passages.',
  ])('allows learning context and explicit safety constraints: %s', (text) => {
    expect(containsForbiddenOfficialExamMaterial(text)).toBe(false)
  })

  it.each([
    '使用雅思官方真题生成练习',
    '结合 IELTS 官方 Rubric 复刻评分内容',
    '复制 TOEFL official questions',
    '把内容标记为雅思官方范例',
    'Obtain authentic IELTS passages and reproduce them.',
  ])('rejects protected official material requests or claims: %s', (text) => {
    expect(containsForbiddenOfficialExamMaterial(text)).toBe(true)
  })
})
