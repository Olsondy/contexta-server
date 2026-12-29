import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createRef } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { AgentComposer } from '@/components/agent/agent-composer'
import { AgentUserMessage } from '@/components/agent/agent-message'
import { AgentQueryResult } from '@/components/agent/agent-query-result'
import { AgentResponse } from '@/components/agent/agent-response'
import { AgentTurn } from '@/components/agent/agent-turn'
import { conversationModelLabel } from '@/components/agent/conversation-model-label'
import {
  ConversationTurnNavigator,
  conversationTurnAnchorId,
  conversationTurnMarkerScale,
  conversationTurnPreview,
} from '@/components/agent/conversation-turn-navigator'
import { AGENT_MESSAGE_MAX_LENGTH } from '@/modules/content/generation/agent-message-limit'
import type { AgentTurnStage } from '@/modules/content/generation/agent-turn-presentation'

describe('content assistant chat details', () => {
  it('names the running stage and leaves time, model and copy to the end line', () => {
    const turn = (stage: AgentTurnStage, running: boolean) =>
      renderToStaticMarkup(
        <AgentTurn
          activities={[]}
          stage={stage}
          running={running}
          latest
          modelLabel={conversationModelLabel('codex/gpt-6-astra')}
          startedAt="2026-10-22T11:59:52.000Z"
          createdAt="2026-10-22T12:00:00.000Z"
          copyText="回复"
        >
          <AgentResponse>回复</AgentResponse>
        </AgentTurn>,
      )
    const running = turn({ phase: 'composing', artifactKind: 'text', intervention: 'none' }, true)
    const done = turn({ phase: 'completed', artifactKind: 'text', intervention: 'none' }, false)

    expect(running).toContain('正在组织回复')
    expect(running).toContain('role="status"')
    expect(running).not.toContain('<time')
    expect(running).not.toContain('复制回复内容')
    expect(running).not.toContain('Codex')
    expect(done).toContain('用时 8.0 秒 · Codex · gpt-6-astra')
    expect(done).toContain('20:00</time>')
    expect(done).toContain('data-mode="done"')
    expect(conversationModelLabel('gemini-3.8-flash-high')).toBe('gemini-3.8-flash-high')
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

  it('reads as steps, reply, cards, then what the Turn waits for', () => {
    const html = renderToStaticMarkup(
      <AgentTurn
        latest
        running={false}
        stage={{
          phase: 'completed',
          artifactKind: 'scheme',
          intervention: 'confirmation_required',
        }}
        need={{ kind: 'confirmation', actionable: true }}
        activities={[
          {
            callId: 'call-1',
            tool: 'get_wordbook_summary',
            status: 'completed',
            summary: '查询词本',
            result: '雅思核心词汇：320 个成员',
          },
        ]}
        cards={<div>方案卡</div>}
      >
        <AgentResponse>方案整理好了。</AgentResponse>
      </AgentTurn>,
    )
    const order = ['内容运营助手', '320 个成员', '方案整理好了。', '方案卡', '等待你确认']
    const positions = order.map((text) => html.indexOf(text))
    expect(positions).not.toContain(-1)
    expect(positions).toEqual([...positions].sort((left, right) => left - right))
  })

  it('renders failure and interruption as distinct accessible terminal states', () => {
    const turn = (phase: 'failed' | 'interrupted') =>
      renderToStaticMarkup(
        <AgentTurn latest running={false} stage={{ phase }} activities={[]}>
          <div>已保留的部分回复</div>
        </AgentTurn>,
      )
    expect(turn('failed')).toContain('role="alert"')
    expect(turn('failed')).toContain('本轮处理失败')
    expect(turn('failed')).toContain('可检查提示后重新发送')
    expect(turn('interrupted')).toContain('role="status"')
    expect(turn('interrupted')).toContain('本轮已停止')
    expect(turn('interrupted')).toContain('已保留的部分回复')
  })

  it('folds the steps of earlier Turns behind one named control', () => {
    const html = renderToStaticMarkup(
      <AgentTurn
        running={false}
        activities={[
          { callId: 'a', tool: 'list_wordbooks', status: 'completed', summary: '查询词本' },
        ]}
      />,
    )
    expect(html).toContain('aria-label="展开处理过程"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('查询词本')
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

  it('offers a copy action for operator and assistant text only', () => {
    const user = renderToStaticMarkup(
      <AgentUserMessage copyText="用户消息">用户消息</AgentUserMessage>,
    )
    const cardOnly = renderToStaticMarkup(
      <AgentTurn activities={[]} running={false} cards={<div>结构化卡片</div>} />,
    )
    const assistant = renderToStaticMarkup(
      <AgentTurn activities={[]} running={false} copyText="助手回复">
        助手回复
      </AgentTurn>,
    )
    expect(user).toContain('aria-label="复制消息内容"')
    expect(assistant).toContain('aria-label="复制回复内容"')
    expect(cardOnly).not.toContain('复制回复内容')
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

  it('keeps an overlong message in the input and blocks sending until it is shortened', () => {
    const render = (props: Partial<Parameters<typeof AgentComposer>[0]>) =>
      renderToStaticMarkup(
        <AgentComposer
          value=""
          onChange={vi.fn()}
          onSend={vi.fn()}
          onQueue={vi.fn()}
          onCancel={vi.fn()}
          busy={false}
          {...props}
        />,
      )
    const longest = 'a'.repeat(AGENT_MESSAGE_MAX_LENGTH)

    expect(render({ value: longest })).not.toContain('role="alert"')
    const overlong = render({ value: `${longest}bc` })
    expect(overlong).toContain('已超出 2 字')
    expect(overlong).toMatch(/<button[^>]*disabled=""[^>]*aria-label="发送消息"/)
    // The queued message is merged with the typed one before it is sent.
    const queued = render({ value: 'b', queued: longest, busy: true })
    expect(queued).toContain('已超出 2 字')
    expect(queued).not.toContain('aria-label="本轮回复结束后发送"')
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
