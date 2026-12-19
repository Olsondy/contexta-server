import { describe, expect, it } from 'vitest'
import { contentScopeSearchParams } from '@/components/word-detail-navigation'

const revisions = [
  { id: 'campus-v3', purposeId: 'ielts', themeId: 'campus' },
  { id: 'campus-v1', purposeId: 'ielts', themeId: 'campus' },
  { id: 'data-v2', purposeId: 'ielts', themeId: 'data' },
  { id: 'toefl-v1', purposeId: 'toefl', themeId: 'general' },
  { purposeId: 'toefl', themeId: 'pending' },
]
const current =
  'purpose=ielts&theme=campus&revision=campus-v1&question=q2&tab=questions&returnTo=%2Fdashboard%2Fwords%3Fpage%3D3'

describe('content detail scope navigation', () => {
  it('changing purpose picks its own latest content and clears the former question pointer', () => {
    const next = contentScopeSearchParams(current, revisions, 'toefl')
    expect(next.get('theme')).toBe('general')
    expect(next.get('revision')).toBe('toefl-v1')
    expect(next.has('question')).toBe(false)
    expect(next.get('tab')).toBe('questions')
    expect(next.get('returnTo')).toBe('/dashboard/words?page=3')
  })
  it('changing theme selects the latest exact version, never the former theme', () => {
    const next = contentScopeSearchParams(current, revisions, 'ielts', 'data')
    expect(next.get('revision')).toBe('data-v2')
    expect(next.get('theme')).toBe('data')
  })
  it('keeps a pending membership empty instead of carrying another theme revision', () => {
    const next = contentScopeSearchParams(current, revisions, 'toefl', 'pending')
    expect(next.get('theme')).toBe('pending')
    expect(next.has('revision')).toBe(false)
    expect(next.has('question')).toBe(false)
  })
})
