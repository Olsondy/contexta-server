import { Children, type ComponentProps, isValidElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReviewQueue } from '@/components/review-queue'
import { WordReviewSection } from '@/components/word-review-section'
import type { AdminGeneratedContent } from '@/modules/content/generation/admin-service'
import {
  projectContentPackageV2ToAdminDto,
  projectContentPackageV2ToAdminReadModel,
} from '@/modules/content/generation/content-package-v2-adapter'
import { MockAgentContentGenerationProvider } from '@/modules/content/generation/mock-agent-provider'
import { runGenerationStages } from '@/modules/content/generation/stage-runner'
import type { ReviewQueueItem } from '@/modules/content/service'
import { validGenerationInput } from './fixtures/generation-input'

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  queue: vi.fn(),
  content: vi.fn(),
  approve: vi.fn(),
  bulk: vi.fn(),
  returnRevision: vi.fn(),
  bulkReturn: vi.fn(),
  audio: vi.fn(async () => ({
    configured: false,
    autoGenerateByDefault: false,
    items: [],
    latestJob: null,
  })),
}))
vi.mock('@/modules/auth/service', () => ({ requireAdminPermission: mocks.session }))
vi.mock('@/modules/content/service', () => ({ listReviewQueue: mocks.queue }))
vi.mock('@/modules/content/generation/admin-service', () => ({
  getAdminGeneratedContentForRevision: mocks.content,
}))
vi.mock('@/modules/content/tts/admin-query', () => ({ getRevisionTtsState: mocks.audio }))
vi.mock('@/app/dashboard/actions/content', () => ({
  approveWordRevisionAction: mocks.approve,
  approveWordRevisionsAction: mocks.bulk,
  returnWordRevisionAction: mocks.returnRevision,
  returnWordRevisionsAction: mocks.bulkReturn,
}))
vi.mock('@/modules/content/generation/wordbook-service', () => ({
  listWordbookAssociationOptions: async () => [
    {
      id: 'book-1',
      name: '学术阅读词汇',
      themeId: 'theme',
      purposeCode: 'purpose-1',
      purposeName: '学术阅读',
    },
  ],
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/dashboard/review',
  useSearchParams: () => new URLSearchParams(),
}))

let content: AdminGeneratedContent
const item: ReviewQueueItem = {
  themeId: 'theme',
  themeName: '综合语境',
  revisionId: 'review-revision',
  wordId: 'word-1',
  lemma: 'ubiquitous',
  revisionNumber: 3,
  purposeName: '学术阅读',
  note: '检查语境是否自然',
  operatorNote: '保留全部例句',
  submittedByName: '审核员',
  submittedByAdminUserId: 'admin-1',
  submittedAt: new Date('2026-10-01T01:00:00Z'),
  contentHash: 'a'.repeat(64),
  wordbooks: [{ id: 'book-1', name: '学术阅读词汇' }],
  readiness: {
    revisionId: 'review-revision',
    ready: true,
    hasGeneratedContent: true,
    contentHash: 'a'.repeat(64),
    reasons: [],
  },
}

beforeAll(async () => {
  const result = await runGenerationStages(
    validGenerationInput(),
    new MockAgentContentGenerationProvider(),
  )
  if (result.status !== 'succeeded') throw new Error('Expected valid mock content')
  content = {
    wordId: item.wordId,
    lemma: item.lemma,
    revisionId: item.revisionId,
    revisionNumber: item.revisionNumber,
    revisionStatus: 'in_review',
    revisionNote: item.note,
    createdAt: item.submittedAt,
    updatedAt: item.submittedAt,
    contentHash: 'a'.repeat(64),
    contentCompatibility: 'current',
    package: projectContentPackageV2ToAdminReadModel(result.package),
    readingTitleZh: projectContentPackageV2ToAdminDto(result.package).exercise.anchorReading
      .titleZh,
    questionDetails: projectContentPackageV2ToAdminDto(result.package).exercise.questions,
    scheme: { title: 'Scheme', conversationId: 'conversation' },
    run: {
      runId: 'run',
      jobId: 'job',
      status: 'succeeded',
      jobStatus: 'succeeded',
      approvedSchemeId: 'scheme',
      inputSchemaVersion: 'generation-input.v1',
      regenerationKey: 'initial',
      provider: 'mock',
      model: 'mock',
      trigger: 'initial',
      revisionId: item.revisionId,
      errorMessage: null,
      createdAt: item.submittedAt,
      startedAt: null,
      completedAt: item.submittedAt,
    },
  }
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.session.mockResolvedValue({ user: { id: 'admin-1', role: 'publisher' } })
  mocks.queue.mockResolvedValue({ items: [item], page: 1, pageSize: 20, total: 1 })
  mocks.content.mockResolvedValue(content)
})

const purposeOption = { id: 'purpose-id', code: 'purpose-1', name: '学术阅读' }
const wordbookOption = {
  id: 'book-1',
  name: '学术阅读词汇',
  themeId: 'theme',
  purposeCode: 'purpose-1',
  purposeName: '学术阅读',
}

async function reviewSection(
  input: {
    page?: number
    purpose?: boolean
    wordbookId?: string
    openedRevisionId?: string
    query?: string
  } = {},
) {
  const session = await mocks.session()
  return WordReviewSection({
    actor: { adminUserId: session.user.id, role: session.user.role },
    page: input.page ?? 1,
    query: input.query ?? '',
    themeId: undefined,
    themes: [{ id: 'theme', name: '综合语境' }],
    version: undefined,
    openedRevisionId: input.openedRevisionId,
    purpose: input.purpose ? purposeOption : null,
    purposes: [purposeOption],
    wordbookId: input.wordbookId,
    wordbooks: [wordbookOption],
  })
}

async function queueProps(input: Parameters<typeof reviewSection>[0] = {}) {
  const page = await reviewSection(input)
  const queue = Children.toArray(page.props.children).find(
    (child) => isValidElement(child) && child.type === ReviewQueue,
  )
  if (!isValidElement<ComponentProps<typeof ReviewQueue>>(queue))
    throw new Error('Expected review queue')
  return queue.props
}

function textContent(markup: string) {
  return markup
    .replace(/<[^>]*>/g, '')
    .replaceAll('&#x27;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
}

describe('review page', () => {
  it('reads and acts on the queued revision, including a version submitted by the reviewer', async () => {
    const props = await queueProps({ page: 2, purpose: true, wordbookId: 'book-1' })
    const row = props.rows[0]
    if (!row) throw new Error('Expected a row')
    expect(mocks.queue).toHaveBeenCalledWith(
      { page: 2, wordbookId: 'book-1', purposeId: 'purpose-id', query: '' },
      { adminUserId: 'admin-1', role: 'publisher' },
    )
    // Full content is only assembled for the revision whose sheet is open.
    expect(mocks.content).not.toHaveBeenCalled()
    expect(props.opened).toBeNull()
    expect(row.wordHref).toBe('/dashboard/words/word-1?revision=review-revision')
    expect(row.submittedByYou).toBe(true)
    expect(row.approveAction).not.toBeNull()
    const html = renderToStaticMarkup(<ReviewQueue {...props} />)
    expect(html).toContain('>刷新<')
    // Bulk approval joins the toolbar only after a selection.
    expect(html).not.toContain('批准所选版本')
    expect(html.indexOf('>批准<')).toBeGreaterThan(-1)
    expect(html.indexOf('查看内容')).toBeLessThan(html.indexOf('>批准<'))
    expect(html.indexOf('>批准<')).toBeLessThan(html.indexOf('>退回<'))
    const data = new FormData()
    await row.approveAction?.({}, data)
    expect(mocks.approve).toHaveBeenCalledWith(item.revisionId, item.wordId, {}, data)
    data.set('note', '请修订例句')
    await row.returnAction?.({}, data)
    expect(mocks.returnRevision).toHaveBeenCalledWith(item.revisionId, item.wordId, {}, data)
    // Bulk return from the queue is not scoped to a wordbook.
    await props.returnSelectedAction({}, data)
    expect(mocks.bulkReturn).toHaveBeenCalledWith(null, {}, data)
  })

  it('keeps editors read-only while preserving the content preview', async () => {
    mocks.session.mockResolvedValue({ user: { id: 'editor-1', role: 'editor' } })
    const props = await queueProps()
    expect(props.canApprove).toBe(false)
    expect(props.rows[0]?.approveAction).toBeNull()
    expect(props.rows[0]?.returnAction).toBeNull()
    const html = renderToStaticMarkup(<ReviewQueue {...props} />)
    expect(html).toContain('查看内容')
    expect(html).toContain('当前角色仅可查看')
    expect(html).not.toContain('role="checkbox"')
    expect(html).not.toContain('批准所选')
    expect(html).not.toContain('>退回<')
  })

  it('retains blocked versions for inspection and lets them leave the queue by return only', async () => {
    mocks.queue.mockResolvedValue({
      items: [
        {
          ...item,
          readiness: {
            ...item.readiness,
            ready: false,
            reasons: ['revision_not_latest', 'content_hash_mismatch'],
          },
        },
      ],
      page: 1,
      pageSize: 20,
      total: 1,
    })
    const props = await queueProps()
    expect(props.rows[0]?.approveAction).toBeNull()
    expect(props.rows[0]?.returnAction).not.toBeNull()
    const html = renderToStaticMarkup(<ReviewQueue {...props} />)
    expect(html).toContain('>退回<')
    expect(html).not.toContain('>批准<')
    // It can still be selected, for bulk return.
    expect(html).not.toContain('data-disabled')
    expect(html).toContain('已有更新的内容版本')
    expect(html).toContain('内容校验不一致')
    expect(html).not.toContain('revision_not_latest')
    expect(html).toContain('查看内容')
    expect(html).not.toContain('>通过<')
  })

  it('keeps missing content visible as a record and preserves existing action eligibility', async () => {
    mocks.queue.mockResolvedValue({
      items: [
        {
          ...item,
          readiness: {
            ...item.readiness,
            ready: false,
            hasGeneratedContent: false,
            reasons: ['content_missing'],
          },
        },
      ],
      page: 1,
      pageSize: 20,
      total: 1,
    })
    mocks.content.mockResolvedValue(null)
    const props = await queueProps({ openedRevisionId: item.revisionId })
    expect(props.opened?.content).toBeNull()
    expect(props.rows[0]?.approveAction).toBeNull()
    expect(props.rows[0]?.returnAction).not.toBeNull()
    expect(renderToStaticMarkup(<ReviewQueue {...props} />)).toContain('查看记录')
  })

  it('keeps table headers in both empty states without adding an empty-state action', async () => {
    mocks.queue.mockResolvedValue({ items: [], page: 1, pageSize: 20, total: 0 })
    const props = await queueProps()
    const empty = renderToStaticMarkup(<ReviewQueue {...props} />)
    expect(empty).toContain('data-slot="table-head"')
    expect(empty).toContain('暂无待审核词条')
    const emptyCell = empty.slice(empty.indexOf('<td'), empty.indexOf('</td>'))
    expect(emptyCell).not.toContain('<button')
    expect(renderToStaticMarkup(<ReviewQueue {...props} total={20} />)).toContain('请切换到其他页')
    expect(mocks.content).not.toHaveBeenCalled()
    const filtered = await queueProps({ query: 'boost, poll' })
    expect(renderToStaticMarkup(<ReviewQueue {...filtered} />)).toContain(
      '没有符合条件的待审核版本',
    )
  })

  it('ignores an opened revision that is not in the current queue page', async () => {
    const props = await queueProps({ openedRevisionId: '00000000-0000-4000-8000-000000000000' })
    expect(props.opened).toBeNull()
    expect(mocks.content).not.toHaveBeenCalled()
  })

  it('preserves all reading and question content without inventing an audio state', async () => {
    const props = await queueProps({ openedRevisionId: item.revisionId })
    const opened = props.opened
    if (!opened) throw new Error('Expected opened content')
    expect(mocks.content).toHaveBeenCalledOnce()
    expect(opened.mock).toBe(true)
    const html = renderToStaticMarkup(opened.content)
    const text = textContent(html)
    for (const sense of content.package.lexical.senses) {
      expect(text).toContain(sense.definitionZh)
      for (const example of sense.examples) expect(text).toContain(example.sentence)
    }
    for (const paragraph of content.package.exercise.anchorReading.paragraphs)
      expect(text).toContain(paragraph)
    for (const question of content.package.exercise.questions) {
      expect(text).toContain(question.context.text)
      expect(text).toContain(question.prompt)
      expect(text).toContain(question.explanationZh)
      if (question.format === 'single_choice')
        for (const option of question.options) expect(text).toContain(option.text)
    }
    expect(html).toContain('/dashboard/questions/word-1?revision=review-revision')
    expect(html).not.toContain('尚未生成')
    expect(html).not.toContain('再提交审核')
    const metadata = renderToStaticMarkup(opened.generationDetails)
    expect(metadata).toContain('mock/mock')
  })
})
