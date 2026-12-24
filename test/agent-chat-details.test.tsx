import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createRef } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { AgentActivity } from '@/components/agent/agent-activity'
import { AgentComposer } from '@/components/agent/agent-composer'
import { AgentMessage } from '@/components/agent/agent-message'
import { AgentQueryResult } from '@/components/agent/agent-query-result'
import { AgentResponse } from '@/components/agent/agent-response'
import { AgentTurnStage } from '@/components/agent/agent-turn-stage'
import { conversationModelLabel } from '@/components/agent/conversation-model-label'
import {
  ConversationTurnNavigator,
  conversationTurnAnchorId,
  conversationTurnMarkerScale,
  conversationTurnPreview,
} from '@/components/agent/conversation-turn-navigator'

describe('content assistant chat details', () => {
  it('keeps busy stages readable without a redundant completion receipt', () => {
    const understanding = renderToStaticMarkup(
      <AgentTurnStage stage={{ phase: 'understanding' }} live />,
    )
    const composing = renderToStaticMarkup(
      <AgentTurnStage stage={{ phase: 'composing', artifactKind: 'text', intervention: 'none' }} />,
    )
    const completed = renderToStaticMarkup(
      <AgentTurnStage stage={{ phase: 'completed', artifactKind: 'text', intervention: 'none' }} />,
    )

    expect(understanding).toContain('正在理解你的需求')
    expect(understanding).toContain('aria-live="polite"')
    expect(composing).toContain('正在组织回复')
    expect(composing).not.toContain('即将输出')
    expect(composing).not.toContain('bg-accent-muted/30')
    expect(completed).toBe('')

    const busyMessage = renderToStaticMarkup(
      <AgentMessage
        messageRole="assistant"
        stage={{ phase: 'understanding' }}
        stageLive
        modelLabel={conversationModelLabel('codex/gpt-6-astra')}
      />,
    )
    const header = busyMessage.slice(
      busyMessage.indexOf('<header'),
      busyMessage.indexOf('</header>'),
    )
    expect(busyMessage).not.toContain('<time')
    expect(busyMessage).not.toContain('<footer')
    expect(busyMessage).not.toContain('刚刚')
    expect(header.indexOf('正在理解你的需求')).toBeLessThan(header.indexOf('Codex · gpt-6-astra'))
    expect(conversationModelLabel('gemini-3.8-flash-high')).toBe('gemini-3.8-flash-high')
  })

  it('shows the timestamp only after the reply has finished displaying', () => {
    const message = (pending: boolean, createdAt?: string) =>
      renderToStaticMarkup(
        <AgentMessage
          messageRole="assistant"
          stage={{ phase: 'completed', artifactKind: 'text', intervention: 'none' }}
          pending={pending}
          createdAt={createdAt}
        >
          <AgentResponse>正在逐步展示的回复</AgentResponse>
        </AgentMessage>,
      )
    expect(message(true)).not.toContain('<time')
    expect(message(true, '2026-10-22T12:00:00.000Z')).not.toContain('<time')
    expect(message(false)).toContain('刚刚</time>')
    expect(message(false, '2026-10-22T12:00:00.000Z')).toContain('20:00</time>')
  })

  it('renders structured query metrics as the approved completion artifact', () => {
    const html = renderToStaticMarkup(
      <AgentQueryResult
        result={{
          schemaVersion: 'agent-query-result.v1',
          variant: 'metric_summary',
          title: '当前内容准备状态',
          summary: '统计来自当前授权范围，不需要进一步确认。',
          sourceActivityCallIds: ['get_content_statistics:1'],
          scope: '当前环境全部未归档基础词条',
          metrics: [
            { key: 'words', label: '基础词条', value: 1284 },
            { key: 'draft', label: '内容草稿', value: 218 },
            { key: 'inReview', label: '待审核', value: 46 },
          ],
        }}
      />,
    )

    expect(html).toContain('当前内容准备状态')
    expect(html).not.toContain('查询完成')
    expect(html).not.toContain('统计摘要')
    expect(html).toContain('基础词条')
    expect(html).toContain('1,284')
    expect(html).toContain('grid-cols-1')
    expect(html).toContain('sm:grid-cols-2')
    expect(html).toContain('lg:grid-cols-3')
  })

  it('leaves intervention to the artifact card instead of the reply text', () => {
    const opening = '已按日常英语整理了内容要求。请再确认阅读篇幅。'
    const clarification = renderToStaticMarkup(
      <AgentMessage
        messageRole="assistant"
        stage={{
          phase: 'completed',
          artifactKind: 'clarification',
          intervention: 'input_required',
        }}
      >
        <AgentResponse>{opening}</AgentResponse>
      </AgentMessage>,
    )
    const composing = renderToStaticMarkup(
      <AgentTurnStage
        stage={{
          phase: 'composing',
          artifactKind: 'scheme',
          intervention: 'confirmation_required',
        }}
      />,
    )

    expect(clarification).toContain(opening)
    expect(clarification.indexOf('内容运营助手')).toBeLessThan(clarification.indexOf(opening))
    expect(clarification).not.toContain('需要补充信息')
    expect(clarification).not.toContain('本轮已完成')
    expect(composing).toContain('正在整理方案')
    expect(composing).not.toContain('等待确认')
  })

  it('renders failure and interruption as distinct accessible terminal states', () => {
    const failed = renderToStaticMarkup(<AgentTurnStage stage={{ phase: 'failed' }} live />)
    const interrupted = renderToStaticMarkup(
      <AgentTurnStage stage={{ phase: 'interrupted' }} live />,
    )
    const interruptedMessage = renderToStaticMarkup(
      <AgentMessage
        messageRole="assistant"
        stage={{ phase: 'interrupted' }}
        activity={{
          activities: [
            {
              tool: 'get_scheme_context',
              status: 'completed',
              summary: '已读取方案事实。',
            },
          ],
        }}
      >
        <div>已保留的部分回复</div>
      </AgentMessage>,
    )

    expect(failed).toContain('aria-live="assertive"')
    expect(failed).toContain('本轮处理失败')
    expect(failed).not.toContain('本轮已完成')
    expect(failed).not.toContain('runtime failed')
    expect(interrupted).toContain('本轮已停止')
    expect(interrupted).toContain('wrap-break-word')
    expect(interruptedMessage.indexOf('处理过程')).toBeLessThan(
      interruptedMessage.indexOf('本轮已停止'),
    )
    expect(interruptedMessage.indexOf('本轮已停止')).toBeLessThan(
      interruptedMessage.indexOf('已保留的部分回复'),
    )
  })

  it('keeps scheme artifacts available without opening them automatically', () => {
    const workbench = readFileSync(
      resolve(process.cwd(), 'src/components/agent/agent-workbench.tsx'),
      'utf8',
    )
    const artifactPanel = readFileSync(
      resolve(process.cwd(), 'src/components/agent/conversation-artifact-panel.tsx'),
      'utf8',
    )

    expect(workbench).toContain(
      'const [artifactPanelOpen, setArtifactPanelOpen] = useState(Boolean(focusSchemeId))',
    )
    expect(workbench).toContain("'展开产物面板'")
    expect(workbench).toContain('setArtifactPanelOpen(false)')
    expect(workbench).not.toContain('useDesktopTaskPanel')
    expect(workbench).toContain('<h1 className="sr-only">内容运营助手</h1>')
    expect(workbench).toContain('const id = randomUuid()')
    expect(workbench).toContain('idempotencyKey: latest?.id')
    expect(artifactPanel).toContain('aria-label="打开任务中心"')
    expect(artifactPanel).not.toContain('在任务中心查看')
  })

  it('places copy actions in message metadata for user and assistant text', () => {
    const user = renderToStaticMarkup(
      <AgentMessage messageRole="user" copyText="用户消息">
        用户消息
      </AgentMessage>,
    )
    const assistant = renderToStaticMarkup(
      <AgentMessage messageRole="assistant" copyText="助手回复">
        助手回复
      </AgentMessage>,
    )
    const cardOnly = renderToStaticMarkup(
      <AgentMessage messageRole="assistant">
        <div>结构化卡片</div>
      </AgentMessage>,
    )
    const withProcess = renderToStaticMarkup(
      <AgentMessage
        messageRole="assistant"
        modelLabel="DeepSeek V4 Flash"
        activity={{
          busy: true,
          activities: [
            {
              callId: 'call-1',
              tool: 'get_wordbook_summary',
              status: 'completed',
              summary: '查询词本',
              result: '雅思核心词汇：320 个成员',
            },
          ],
        }}
      >
        助手回复正文
      </AgentMessage>,
    )

    expect(user).toContain('aria-label="复制消息内容"')
    expect(user).toContain('bg-accent-muted ')
    expect(user).toContain('text-foreground')
    expect(user).not.toContain('px-4 py-2.5 text-accent-muted-foreground')
    expect(assistant).toContain('aria-label="复制回复内容"')
    expect(assistant).toContain('<span class="sr-only">内容运营助手</span>')
    expect(assistant).not.toContain('size-8 shrink-0')
    expect(cardOnly).not.toContain('复制回复内容')
    expect(withProcess).toContain('思考中')
    expect(withProcess).toContain('查询词本 · 雅思核心词汇：320 个成员')
    expect(withProcess).not.toContain('真实操作')
    expect(withProcess).not.toContain('bg-muted/60')
    expect(withProcess).toContain('aria-expanded:bg-transparent')
    expect(withProcess.indexOf('正在执行')).toBeLessThan(withProcess.indexOf('内容运营助手'))
    expect(withProcess).toContain('雅思核心词汇：320 个成员')
    expect(withProcess.indexOf('雅思核心词汇：320 个成员')).toBeLessThan(
      withProcess.indexOf('内容运营助手'),
    )
    expect(withProcess.indexOf('内容运营助手')).toBeLessThan(withProcess.indexOf('助手回复正文'))
  })

  it('distinguishes unfinished activity and does not repeat an existing failure label', () => {
    const activitySource = readFileSync(
      resolve(process.cwd(), 'src/components/agent/agent-activity.tsx'),
      'utf8',
    )
    const failed = renderToStaticMarkup(
      <AgentActivity
        busy
        activities={[
          {
            callId: 'call-1',
            tool: 'get_wordbook_summary',
            status: 'failed',
            summary: '查询词本失败。',
          },
        ]}
      />,
    )

    expect(activitySource).toContain('CircleDashed')
    expect(activitySource).toContain("if (status === 'started')")
    expect(failed).toContain('查询词本失败。')
    expect(failed).not.toContain('查询词本失败。（失败）')
  })

  it('keeps the composer compact with one accessible icon action', () => {
    const html = renderToStaticMarkup(
      <AgentComposer
        value="继续调整阅读篇幅"
        onChange={vi.fn()}
        onSend={vi.fn()}
        onCancel={vi.fn()}
        busy={false}
      />,
    )

    expect(html).toContain('rows="2"')
    expect(html).toContain('focus-within:border-ring')
    expect(html).not.toContain('focus-within:border-accent-foreground')
    expect(html).toContain('aria-label="发送消息"')
    expect(html).toContain('title="发送"')
    expect(html).not.toContain('只采用你确认的信息')
    expect(html.match(/<button/g)).toHaveLength(1)
  })

  it('offers to queue the next message while a reply is running and shows it until sent', () => {
    const typing = renderToStaticMarkup(
      <AgentComposer
        value="再补充一个场景"
        onChange={vi.fn()}
        onSend={vi.fn()}
        onQueue={vi.fn()}
        onCancel={vi.fn()}
        busy
      />,
    )
    const queued = renderToStaticMarkup(
      <AgentComposer
        value=""
        queued="再补充一个场景"
        onChange={vi.fn()}
        onSend={vi.fn()}
        onQueue={vi.fn()}
        onWithdrawQueued={vi.fn()}
        onCancel={vi.fn()}
        busy
      />,
    )
    const stopping = renderToStaticMarkup(
      <AgentComposer
        value="再补充一个场景"
        onChange={vi.fn()}
        onSend={vi.fn()}
        onQueue={vi.fn()}
        onCancel={vi.fn()}
        busy
        stopping
      />,
    )

    expect(typing).toContain('aria-label="本轮回复结束后发送"')
    expect(typing).toContain('aria-label="停止生成回复"')
    expect(queued).toContain('再补充一个场景')
    expect(queued).toContain('aria-label="撤回待发送消息"')
    expect(queued).not.toContain('aria-label="本轮回复结束后发送"')
    expect(stopping).not.toContain('aria-label="本轮回复结束后发送"')
  })

  it('hides the minimap before a second user turn and exposes dense previews afterward', () => {
    const scrollContainerRef = createRef<HTMLDivElement>()
    const empty = renderToStaticMarkup(
      <ConversationTurnNavigator turns={[]} scrollContainerRef={scrollContainerRef} />,
    )
    const single = renderToStaticMarkup(
      <ConversationTurnNavigator
        turns={[{ id: 'message-1', text: '设置阅读篇幅为 180–220 词' }]}
        scrollContainerRef={scrollContainerRef}
      />,
    )
    const populated = renderToStaticMarkup(
      <ConversationTurnNavigator
        turns={[
          { id: 'message-1', text: '  设置阅读篇幅\n为 180–220 词  ' },
          { id: 'message-2', text: '题型保持词义辨析和语境选择' },
          { id: 'message-3', text: '先使用本周新增的核心词条' },
          { id: 'message-4', text: '难度调整到雅思 6.5 左右' },
          { id: 'message-5', text: '每个词条生成一套练习' },
        ]}
        scrollContainerRef={scrollContainerRef}
      />,
    )

    expect(empty).toBe('')
    expect(single).toBe('')
    expect(populated).toContain('aria-label="当前会话的用户轮次"')
    expect(populated).toContain('@3xl/chat:flex')
    expect(populated).toContain('height:min(100%, 100px)')
    expect(populated).toContain('data-turn-index="0"')
    expect(populated).toContain('line-clamp-2')
    expect(populated).toContain('第 1 轮')
    expect(populated).toContain('设置阅读篇幅 为 180–220 词')
    expect(conversationTurnAnchorId('message-1')).toBe('conversation-turn-message-1')
    expect(conversationTurnPreview('  设置阅读篇幅\n为 180–220 词  ')).toBe(
      '设置阅读篇幅 为 180–220 词',
    )
  })

  it('keeps markers equal at rest and applies the approved proximity falloff on preview', () => {
    expect(conversationTurnMarkerScale(3, null)).toBe(0.2857)
    expect(conversationTurnMarkerScale(3, 3)).toBe(1)
    expect(conversationTurnMarkerScale(2, 3)).toBe(0.7)
    expect(conversationTurnMarkerScale(1, 3)).toBe(0.46)
    expect(conversationTurnMarkerScale(0, 3)).toBe(0.2857)
  })
})
