import { CircleAlert, CircleDashed, MessageSquareWarning } from 'lucide-react'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { SlidingHighlight } from '@/components/ui/sliding-highlight'
import type { DashboardResult } from '@/modules/operational-overview/service'
import { OverviewError, OverviewSection, OverviewUpdated } from './dashboard'
import styles from './overview.module.css'

const grades = ['A', 'B', 'C', 'D', 'F'] as const
const wordsHref = (filter: string) => `/dashboard/words?${filter}`

/**
 * Overview "内容质量" section (ADR 0092 §9, ADR 0094): low-quality, unrated and open-feedback
 * cards plus the grade distribution, each linking to content management with its filter.
 */
export function OverviewQualitySection({
  quality,
  feedback,
  number,
}: {
  quality: DashboardResult['quality']
  feedback: DashboardResult['feedback']
  number: (value: number | undefined) => ReactNode
}) {
  const summary = quality.status === 'ready' ? quality.data : undefined
  const reports = feedback.status === 'ready' ? feedback.data : undefined
  return (
    <div className={styles.taskSection}>
      <OverviewSection
        id="quality"
        title="内容质量"
        href="/dashboard/words"
        link="内容管理"
        description="按每条内容的最新版本统计"
      >
        {!summary || !reports ? (
          <OverviewError />
        ) : (
          <>
            <div className={styles.taskSummary}>
              <SlidingHighlight className={styles.taskHighlight} />
              <Link
                data-highlight-item=""
                href={wordsHref('grade=low')}
                className={`${styles.taskCard} ${summary.low ? styles.needsAttention : ''}`}
              >
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <CircleAlert aria-hidden="true" className="size-4" />
                  低质量内容
                </span>
                <strong className={`${styles.taskValue} ${summary.low ? 'text-destructive' : ''}`}>
                  {number(summary.low)}
                </strong>
                <small className="text-xs text-muted-foreground">D、F 需修复或重新生成</small>
              </Link>
              <Link
                data-highlight-item=""
                href={wordsHref('grade=unrated')}
                className={styles.taskCard}
              >
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <CircleDashed aria-hidden="true" className="size-4" />
                  未评级
                </span>
                <strong className={styles.taskValue}>{number(summary.unrated)}</strong>
                <small className="text-xs text-muted-foreground">等待质检</small>
              </Link>
              <Link
                data-highlight-item=""
                href={wordsHref('feedback=open')}
                className={styles.taskCard}
              >
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <MessageSquareWarning aria-hidden="true" className="size-4" />
                  待处理反馈
                </span>
                <strong className={styles.taskValue}>{number(reports.open)}</strong>
                <small className="text-xs text-muted-foreground">
                  {reports.recent ? `近 7 天新增 ${reports.recent}` : '学习者报告的题目问题'}
                </small>
              </Link>
            </div>
            {summary.total ? (
              <nav className={styles.grades} aria-label="内容质量等级分布">
                <span className={styles.gradesLabel}>等级分布</span>
                {grades.map((grade) => {
                  const value = summary.grades[grade]
                  const low = (grade === 'D' || grade === 'F') && value > 0
                  return (
                    <Link
                      key={grade}
                      href={wordsHref(`grade=${grade}`)}
                      className={`${styles.grade} ${low ? styles.gradeLow : ''}`}
                      aria-label={`${grade} 级 ${value} 条`}
                    >
                      <b>{grade}</b>
                      <span>{value}</span>
                    </Link>
                  )
                })}
                <Link
                  href={wordsHref('grade=unrated')}
                  className={styles.grade}
                  aria-label={`未评级 ${summary.unrated} 条`}
                >
                  <b className="font-medium text-muted-foreground">未评级</b>
                  <span>{summary.unrated}</span>
                </Link>
                <span className={styles.gradesTotal}>共 {summary.total} 条内容</span>
              </nav>
            ) : (
              <p className="py-9 text-center text-sm text-muted-foreground">暂无已生成的内容</p>
            )}
            <OverviewUpdated block={quality} />
          </>
        )}
      </OverviewSection>
    </div>
  )
}
