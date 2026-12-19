import type { QualityAction, QualityGrade } from './contracts'

export const qualityGrades: readonly QualityGrade[] = ['A', 'B', 'C', 'D', 'F']

export const qualityActionLabel: Record<QualityAction, string> = {
  must_fix: '必须修复',
  regenerate: '建议重新生成',
  regenerate_exercises: '重新生成（重点：练习）',
  local_edit: '局部编辑',
  item_review: '逐项校对',
  quick_review: '快速复核',
  sample_review: '抽样复核',
}

/** D and F need fixing or regeneration before review (ADR 0092). */
export function isLowQualityGrade(grade: QualityGrade): boolean {
  return grade === 'D' || grade === 'F'
}
