import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAgentInkSession } from '@/components/agent/agent-ink-reveal'
import { AgentResponse } from '@/components/agent/agent-response'

afterEach(() => vi.restoreAllMocks())

describe('assistant Markdown replies', () => {
  it('renders headings, emphasis, nested lists and quotations as semantic content', () => {
    const html = renderToStaticMarkup(
      <AgentResponse>
        {
          '# 内容要求\n\n选择**学术词汇**训练，保留 *B2* 难度。\n\n1. 研究方法\n   - 校园项目\n\n> 请确认选词。'
        }
      </AgentResponse>,
    )

    expect(html).toMatch(/<h2[^>]*>内容要求<\/h2>/u)
    expect(html).not.toContain('<h1')
    expect(html).toMatch(/<strong[^>]*>学术词汇<\/strong>/u)
    expect(html).toContain('<em>B2</em>')
    expect(html).toMatch(/<ol[^>]*>[\s\S]*<ul[^>]*>[\s\S]*校园项目/u)
    expect(html).toMatch(/<blockquote[^>]*>[\s\S]*请确认选词。/u)
  })

  it('renders GFM tables, strikethrough and read-only task lists', () => {
    const html = renderToStaticMarkup(
      <AgentResponse>
        {
          '| 单词 | 词义 |\n| --- | --- |\n| methodology | 方法论 |\n\n~~待调整~~\n\n- [x] 已确认词表\n- [ ] 待确认方案'
        }
      </AgentResponse>,
    )

    expect(html).toMatch(/<section[^>]*aria-label="回复中的表格" tabindex="0"/u)
    expect(html).toContain('<table')
    expect(html).toMatch(/<th[^>]*scope="col"[^>]*>单词<\/th>/u)
    expect(html).toMatch(/<td[^>]*>methodology<\/td>/u)
    expect(html).toContain('<del>待调整</del>')
    expect(html).toContain('aria-label="已完成"')
    expect(html).toContain('aria-label="未完成"')
    expect(html.match(/disabled=""/gu)).toHaveLength(2)
  })

  it('keeps code literal while formatting inline and fenced code', () => {
    const html = renderToStaticMarkup(
      <AgentResponse>
        {'使用 `methodology`。\n\n```html\n<strong>保留原文</strong>\n```'}
      </AgentResponse>,
    )

    expect(html).toMatch(/<code[^>]*>methodology<\/code>/u)
    expect(html).toMatch(/<pre[^>]*><code[^>]*class="[^"]*language-html/u)
    expect(html).toContain('&lt;strong&gt;保留原文&lt;/strong&gt;')
    expect(html).not.toContain('<strong>保留原文</strong>')
  })

  it('formats unfinished streamed and interrupted replies without retaining a live caret', () => {
    const partial = '**推荐词表'
    const streaming = renderToStaticMarkup(
      <AgentResponse streaming ink={createAgentInkSession()}>
        {partial}
      </AgentResponse>,
    )
    const interrupted = renderToStaticMarkup(
      <AgentResponse interrupted ink={createAgentInkSession()}>
        {partial}
      </AgentResponse>,
    )
    const bypassed = renderToStaticMarkup(<AgentResponse streaming>{partial}</AgentResponse>)
    const complete = renderToStaticMarkup(<AgentResponse>{'**推荐词表**'}</AgentResponse>)

    for (const html of [streaming, interrupted, complete]) {
      expect(html.replace(/<\/?span\b[^>]*>/gu, '')).toMatch(/<strong[^>]*>推荐词表<\/strong>/u)
      expect(html).not.toContain('**推荐词表')
      expect(html).not.toContain('--streamdown-caret')
    }
    expect(streaming).toContain('data-slot="agent-ink"')
    expect(interrupted).not.toContain('data-slot="agent-ink"')
    expect(complete).not.toContain('data-slot="agent-ink"')
    expect(bypassed).not.toContain('data-slot="agent-ink"')
    expect(interrupted).toContain('响应已中断，可继续发送消息恢复。')
  })

  it('keeps graphemes intact and code literal during ink presentation', () => {
    const html = renderToStaticMarkup(
      <AgentResponse streaming ink={createAgentInkSession()}>
        {'中文 e\u0301 👨‍👩‍👧‍👦 🇨🇳 `literal`'}
      </AgentResponse>,
    )
    for (const grapheme of ['e\u0301', '👨‍👩‍👧‍👦', '🇨🇳']) {
      expect(html).toContain(`>${grapheme}</span>`)
    }
    expect(html).toMatch(/<code[^>]*>literal<\/code>/u)
  })

  it('continues ink across a live-to-saved remount and animates only appended text afterward', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
    const ink = createAgentInkSession()
    const render = (text: string) =>
      renderToStaticMarkup(<AgentResponse ink={ink}>{text}</AgentResponse>)
    expect(render('**中文**').match(/data-slot="agent-ink"/gu)).toHaveLength(2)
    clock.mockReturnValue(1100)
    expect(render('**中文**')).toContain('animation-delay:-100ms')
    clock.mockReturnValue(1500)
    const appended = render('**中文** 新字')
    expect(appended.match(/data-slot="agent-ink"/gu)).toHaveLength(3)
    expect(appended).toContain('<span>中</span><span>文</span>')
    expect(render('[中文](https://example.com)')).not.toContain('data-slot="agent-ink"')
    expect(render('**中文**\n\n**中文**').match(/data-slot="agent-ink"/gu)).toHaveLength(2)
    // The same content in a new turn receives its own fresh presentation.
    const next = renderToStaticMarkup(
      <AgentResponse streaming ink={createAgentInkSession()}>
        {'**中文**'}
      </AgentResponse>,
    )
    expect(next.match(/data-slot="agent-ink"/gu)).toHaveLength(2)
  })

  it('keeps unfinished code fences readable as tokens arrive', () => {
    const html = renderToStaticMarkup(
      <AgentResponse streaming ink={createAgentInkSession()}>
        {'```ts\nconst word = "methodology"'}
      </AgentResponse>,
    )

    expect(html).toContain('<pre')
    expect(html).toContain('const word = &quot;methodology&quot;')
    expect(html).not.toContain('```ts')
  })

  it('preserves literal Markdown in user messages and clarification answers', () => {
    const html = renderToStaticMarkup(
      <AgentResponse format="text">
        {'# 保留原文\n**学术词汇**\n<script>示例</script>'}
      </AgentResponse>,
    )

    expect(html).toContain('# 保留原文\n**学术词汇**')
    expect(html).toContain('&lt;script&gt;示例&lt;/script&gt;')
    expect(html).not.toContain('<strong')
    expect(html).not.toContain('<h2')
  })

  it('renders ordinary links while rejecting executable URLs, raw HTML and images', () => {
    const html = renderToStaticMarkup(
      <AgentResponse>
        {
          '[参考](https://example.com/words)\n\n[本页](#词表)\n\n[无效](javascript:alert)\n\n<script>alert(1)</script>\n\n<img src="https://example.com/track.png" onerror="alert(2)">\n\n![图片](https://example.com/cover.png)'
        }
      </AgentResponse>,
    )

    expect(html).toContain('href="https://example.com/words"')
    expect(html).toContain('target="_blank" rel="noopener noreferrer"')
    expect(html).toContain('href="#%E8%AF%8D%E8%A1%A8"')
    expect(html).toContain('无效')
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('<img')
    expect(html).not.toMatch(/<[^>]*onerror=/u)
  })
})
