import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DbHandle } from '@/modules/audit/service'
import type { QualityFinding } from '@/modules/content/quality/contracts'
import { QUALITY_RULESET_VERSION } from '@/modules/content/quality/contracts'
import {
  bindQualityReport,
  downgradeReason,
  presentQualityReport,
  type QualityScope,
  qualityEvidenceHref,
  qualityReportReturnHref,
  qualityTarget,
} from '@/modules/content/quality/report-view'

vi.mock('@/db/client', () => ({ db: {} }))
vi.mock('@/app/dashboard/actions/content-quality', () => ({
  readContentQualityReportAction: vi.fn(),
}))
const navigation = vi.hoisted(() => ({ query: '', pathname: '/dashboard/words/word-1' }))
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(navigation.query),
  usePathname: () => navigation.pathname,
}))
beforeEach(() => {
  navigation.query = ''
  navigation.pathname = '/dashboard/words/word-1'
})

import { QualityEvidence, QualityEvidenceText } from '@/components/content-quality-evidence'
import {
  ContentQualityReportBody,
  ContentQualityReportProvider,
  ContentQualitySummary,
} from '@/components/content-quality-report'
import { Sheet } from '@/components/ui/sheet'
import { loadRevisionQualityReport } from '@/modules/content/quality/report-service'

const scope: QualityScope = {
  wordId: 'word-1',
  lemma: 'hydrogen',
  revisionId: 'revision-1',
  revisionNumber: 1,
  purposeId: 'purpose-1',
  purposeName: '学习用途',
  themeId: 'theme-1',
  themeName: '内容主题',
}
const finding: QualityFinding = {
  ruleId: 'AN-ANSWER-LETTER',
  dimension: 'analysis',
  kind: 'determinate',
  severity: 'major',
  locator: {
    moduleKey: 'analysis-main',
    questionKey: 'q2',
    field: 'distractorComparison.conclusionZh',
  },
  evidence: '应选 B。',
  messageZh: '当前答案是 C，解析明确认定的答案是 B',
  penalty: 12,
}
const stored = {
  id: 'report-1',
  contentHash: 'current-hash',
  rulesetVersion: QUALITY_RULESET_VERSION,
  createdAt: new Date('2026-11-18T00:00:00Z'),
  grade: 'C' as const,
  action: 'local_edit' as const,
  findings: [finding],
  score: 98,
  statistics: { secret: 'internal' },
}
function html(view: ReturnType<typeof presentQualityReport> | { status: 'error' }) {
  return renderToStaticMarkup(
    <ContentQualityReportProvider wordId={scope.wordId} revisionId={scope.revisionId}>
      {/* The page sits beside the report Sheet; the body itself always renders inside it. */}
      <Sheet>
        <ContentQualityReportBody view={view} onRetry={() => {}} />
      </Sheet>
    </ContentQualityReportProvider>,
  )
}
describe('stored quality report presentation', () => {
  it('strips scores, penalties and statistics before crossing the client boundary', () => {
    const view = presentQualityReport(scope, 'current-hash', stored)
    expect(view.status).toBe('ready')
    expect(JSON.stringify(view)).not.toMatch(/"score"|"penalty"|"statistics"/u)
    expect(downgradeReason(view)).toContain('确定性重大问题，等级最高为 C')
    const rendered = html(view)
    for (const copy of ['降级原因', '原文证据', '应选 B。', '处理建议', '定位原文'])
      expect(rendered).toContain(copy)
    expect(rendered).not.toContain('98')
  })
  it.each(['rules', 'content', 'both'] as const)(
    'invalidates stale %s reports and suppresses evidence actions',
    (kind) => {
      const view = presentQualityReport(scope, 'current-hash', {
        ...stored,
        contentHash: kind === 'rules' ? 'current-hash' : 'old-hash',
        rulesetVersion: kind === 'content' ? QUALITY_RULESET_VERSION : 'quality-ruleset.v3',
      })
      expect(view.status).toBe('stale')
      expect(view.report?.findings[0]?.target).toBeNull()
      expect(
        qualityEvidenceHref(
          view,
          view.report?.findings[0] as NonNullable<typeof view.report>['findings'][number],
        ),
      ).toBeNull()
      const rendered = html(view)
      expect(rendered).toContain('等待重算')
      expect(rendered).not.toContain('href=')
      expect(rendered).not.toContain('应选 B。')
      expect(rendered).not.toContain('处理建议')
    },
  )
  it('blocks highlighting if a concurrent edit made the report newer than rendered text', () => {
    const view = presentQualityReport(scope, 'current-hash', stored)
    const bound = bindQualityReport(view, 'previous-page-hash')
    expect(bound.status).toBe('stale')
    expect(bound).toMatchObject({ contentChanged: true })
    expect(bindQualityReport(view, 'current-hash')).toBe(view)
  })
  it.each(['A', 'B'] as const)('allows %s reports and findings to be read', (grade) => {
    const view = presentQualityReport(scope, 'current-hash', { ...stored, grade, findings: [] })
    expect(html(view)).toContain('本次未发现规则问题')
    expect(html(view)).toContain('检查信息')
  })
  it('distinguishes not graded from failed reads without fabricating findings', () => {
    const empty = html(presentQualityReport(scope, 'current-hash', null))
    expect(empty).toContain('等待首次评级')
    expect(empty).not.toContain('问题列表')
    const error = html({ status: 'error' })
    expect(error).toContain('重试读取')
    expect(error).not.toContain('定位原文')
  })
  it('binds a location to exact scope, report, question and finding; accepts only local list returns', () => {
    const view = presentQualityReport(scope, 'current-hash', stored)
    const f = view.report?.findings[0]
    expect(f).toBeDefined()
    if (!f) return
    const href = qualityEvidenceHref(view, f, '/dashboard/words?grade=C')
    const url = new URL(href as string, 'http://localhost')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      purpose: 'purpose-1',
      theme: 'theme-1',
      revision: 'revision-1',
      tab: 'questions',
      qualityReport: 'report-1',
      qualityFinding: '0',
      question: 'q2',
      returnTo: '/dashboard/words?grade=C',
    })
    expect(qualityEvidenceHref(view, f, 'https://external.example')).not.toContain('returnTo=')
  })
  it('preserves task filters and the open batch when locating a historical task Revision', () => {
    const view = presentQualityReport(scope, 'current-hash', stored)
    const f = view.report?.findings[0]
    if (!f) throw new Error('Expected a locatable finding')
    const returnTo = '/dashboard/tasks?batch=batch-1&view=all&runPage=2&runGrade=C'
    const href = qualityEvidenceHref(view, f, returnTo)
    const query = new URL(href as string, 'http://localhost').searchParams
    expect(query.get('returnTo')).toBe(returnTo)
    expect(query.get('revision')).toBe(scope.revisionId)
    expect(query.get('qualityReport')).toBe(stored.id)
    expect(qualityReportReturnHref(returnTo)).toBe(returnTo)
    expect(qualityReportReturnHref('/dashboard/tasks')).toBe('/dashboard/tasks')
    for (const invalid of ['//external.example', '/dashboard/tasks/other', '/dashboard/tasks-evil'])
      expect(qualityReportReturnHref(invalid)).toBeUndefined()
  })
  it('sorts by severity while preserving stable stored finding indices', () => {
    const view = presentQualityReport(scope, 'current-hash', {
      ...stored,
      findings: [{ ...finding, severity: 'hint' }, finding, { ...finding, severity: 'blocker' }],
    })
    expect(view.report?.findings.map((f) => f.index)).toEqual([2, 1, 0])
  })
  it('keeps an accessible summary available for all states', () => {
    for (const view of [
      presentQualityReport(scope, 'current-hash', stored),
      presentQualityReport(scope, 'current-hash', null),
      { status: 'error' } as const,
    ]) {
      const rendered = renderToStaticMarkup(
        <ContentQualityReportProvider
          wordId={scope.wordId}
          revisionId={scope.revisionId}
          initialView={view}
        >
          <ContentQualitySummary />
        </ContentQualityReportProvider>,
      )
      expect(rendered).toContain('查看质检报告')
      expect(rendered).toContain('<button')
    }
  })
  it.each([
    'valid',
    'revision',
    'purpose',
    'theme',
    'report',
    'finding',
    'question',
    'word',
    'stale',
  ])('guards original evidence against mismatched %s links', (kind) => {
    const view = presentQualityReport(scope, 'current-hash', stored)
    const f = view.report?.findings[0]
    if (!f?.target) throw new Error('Expected a locatable finding')
    const href = qualityEvidenceHref(view, f)
    if (!href) throw new Error('Expected an evidence link')
    const query = new URL(href, 'http://localhost').searchParams
    const key =
      ({ report: 'qualityReport', finding: 'qualityFinding' } as Record<string, string>)[kind] ??
      kind
    if (!['valid', 'stale', 'word'].includes(kind)) query.set(key, 'wrong-value')
    navigation.query = query.toString()
    if (kind === 'word') navigation.pathname = '/dashboard/words/another-word'
    const rendered = renderToStaticMarkup(
      <ContentQualityReportProvider
        wordId={scope.wordId}
        revisionId={scope.revisionId}
        initialView={view}
        renderedHash={kind === 'stale' ? 'old-hash' : 'current-hash'}
      >
        <QualityEvidence target={f.target.id}>
          <QualityEvidenceText target={f.target.id} text={finding.evidence ?? ''} />
        </QualityEvidence>
      </ContentQualityReportProvider>,
    )
    expect(rendered.includes('data-quality-evidence=')).toBe(kind === 'valid')
    expect(rendered.includes('<mark')).toBe(kind === 'valid')
    expect(rendered.includes('返回质检报告')).toBe(kind === 'valid')
  })
  it('maps section locators without guessing a missing question key', () => {
    for (const dimension of ['pronunciation', 'lexical', 'related', 'reading'] as const)
      expect(qualityTarget({ ...finding, dimension, locator: { moduleKey: 'main' } })?.tab).toBe(
        'reading',
      )
    expect(
      qualityTarget({ ...finding, dimension: 'gate', locator: { moduleKey: 'unknown' } }),
    ).toBeNull()
    expect(
      qualityTarget({ ...finding, dimension: 'exercise', locator: { field: 'questions' } })?.id,
    ).toBe('question-index')
  })
})

describe('quality report reads', () => {
  function reader(results: unknown[][]) {
    const limit = vi.fn(async () => results.shift() ?? [])
    const chain = {
      from: () => chain,
      innerJoin: () => chain,
      where: () => chain,
      orderBy: () => chain,
      limit,
    }
    const handle = {
      select: vi.fn(() => chain),
      insert: vi.fn(() => {
        throw new Error('Must not write')
      }),
      transaction: vi.fn(() => {
        throw new Error('Must not grade')
      }),
    }
    return { handle: handle as unknown as DbHandle, limit, spies: handle }
  }
  const actor = { adminUserId: 'admin-1', role: 'admin' as const }
  it('reads stored findings without grading or writing', async () => {
    const { handle, spies } = reader([[{ ...scope, contentHash: 'current-hash' }], [stored]])
    const report = await loadRevisionQualityReport(scope.wordId, scope.revisionId, actor, handle)
    expect(report.status).toBe('ready')
    expect(spies.select).toHaveBeenCalledTimes(2)
    expect(spies.insert).not.toHaveBeenCalled()
    expect(spies.transaction).not.toHaveBeenCalled()
  })
  it('returns unrated without calculating a report', async () => {
    const { handle, spies } = reader([[{ ...scope, contentHash: 'current-hash' }], []])
    expect(
      (await loadRevisionQualityReport(scope.wordId, scope.revisionId, actor, handle)).status,
    ).toBe('unrated')
    expect(spies.insert).not.toHaveBeenCalled()
  })
  it('rejects a revision outside the requested word before reading its report', async () => {
    const { handle, spies } = reader([[]])
    await expect(
      loadRevisionQualityReport('other-word', scope.revisionId, actor, handle),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(spies.select).toHaveBeenCalledTimes(1)
  })
})
