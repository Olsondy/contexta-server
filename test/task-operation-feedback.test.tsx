import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  TaskOperationFeedback,
  type TaskOperationResult,
} from '@/components/agent/task-operation-feedback'
import { taskCenterQuerySchema } from '@/modules/content/generation/task-center-presentation'

const batchId = '55555555-5555-4555-8555-555555555555'
function render(items: NonNullable<TaskOperationResult['state']['items']>) {
  return renderToStaticMarkup(
    <TaskOperationFeedback
      result={{
        batchId,
        batchName: '内容生成方案 · 04',
        names: { failed: 'quality' },
        state: { items },
      }}
      query={taskCenterQuerySchema.parse({ view: 'attention', runStatus: 'failed', q: 'old' })}
      onDismiss={() => {}}
    />,
  )
}

describe('task submission feedback', () => {
  it('summarizes 20 accepted runs with one scoped retry link and no repeated word list', () => {
    const html = render(
      Array.from({ length: 20 }, (_, i) => ({ sourceRunId: `word-${i}`, runId: `retry-${i}` })),
    )
    expect(html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')).toContain(
      '已提交 内容生成方案 · 04 · 20 项生成',
    )
    expect(html).toMatch(/<strong[^>]*data-tone="success"[^>]*>.*已提交<\/strong>/)
    expect(html).toContain('role="status"')
    expect(html).toContain('bg-card text-card-foreground')
    expect(html).not.toContain('bg-success/10')
    expect(html.match(/查看重试记录/g)).toHaveLength(1)
    expect(html).toContain(`batch=${batchId}`)
    expect(html).toContain('view=retries')
    expect(html).toContain('retryScope=latest')
    expect(html).not.toContain('runStatus=failed')
    expect(html).not.toContain('q=old')
    expect(html).not.toContain('0 项未提交')
    expect(html).not.toContain('word-0')
    expect(html).not.toContain('<ul')
    expect(html).toContain('关闭操作结果提示')
    expect(html).not.toContain('生成成功')
  })

  it('opens only rejected items and retains the link for accepted runs', () => {
    const html = render([
      { sourceRunId: 'accepted', runId: 'retry' },
      { sourceRunId: 'failed', error: '已有正在执行的任务' },
    ])
    expect(html).toContain('已提交 1 项生成，1 项未提交')
    expect(html).toMatch(/<strong[^>]*data-tone="warning"[^>]*>.*部分提交<\/strong>/)
    expect(html).toContain('role="alert"')
    expect(html).toContain('bg-card text-card-foreground')
    expect(html).toContain('<details open=""')
    expect(html).toContain('quality')
    expect(html).toContain('已有正在执行的任务')
    expect(html).not.toContain('accepted')
    expect(html).toContain('查看重试记录')
  })

  it('offers reasons rather than a retry-record link when nothing was accepted', () => {
    const html = render([{ sourceRunId: 'failed', error: '词条已归档' }])
    expect(html).toContain('本次生成未提交')
    expect(html).toMatch(/<strong[^>]*data-tone="destructive"[^>]*>.*错误<\/strong>/)
    expect(html).toContain('role="alert"')
    expect(html).toContain('未提交项（1）')
    expect(html).not.toContain('查看重试记录')
  })
})
