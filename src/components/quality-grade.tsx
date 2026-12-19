import { cn } from '@/lib/utils'
import { isLowQualityGrade, qualityActionLabel } from '@/modules/content/quality/presentation'
import type { ContentQualityBadge } from '@/modules/content/quality/report-service'

/**
 * A content quality grade (ADR 0092) is an assessment, not a lifecycle status, so it reads as
 * plain text: only D and F stand out, in the destructive colour with their suggested action.
 */
export function QualityGrade({ quality }: { quality: ContentQualityBadge | null }) {
  if (!quality) return <span className="text-muted-foreground">未评级</span>
  const low = isLowQualityGrade(quality.grade)
  return (
    <span
      title={qualityActionLabel[quality.action]}
      className={cn(
        'inline-flex items-baseline gap-1.5 whitespace-nowrap',
        low && 'font-semibold text-destructive',
      )}
    >
      <span className="sr-only">内容质量等级</span>
      {quality.grade}
      {low && <span>{qualityActionLabel[quality.action]}</span>}
    </span>
  )
}
