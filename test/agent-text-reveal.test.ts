import { describe, expect, it } from 'vitest'
import { createAgentTextReveal } from '@/components/agent/agent-text-reveal'

describe('current reply text presentation', () => {
  it('reveals a complete response gradually and catches up a large burst within 2.5s', () => {
    for (const length of [120, 3000]) {
      const reveal = createAgentTextReveal()
      const text = '字'.repeat(length)
      reveal.update(text)
      expect(reveal.text).toBe('')
      reveal.advance(100)
      expect(reveal.text.length).toBeGreaterThan(0)
      expect(reveal.text.length).toBeLessThan(length)
      reveal.advance(2400)
      expect(reveal.text).toBe(text)
      expect(reveal.pending).toBe(false)
    }
  })

  it('keeps its displayed prefix across more chunks and an identical saved reply', () => {
    const reveal = createAgentTextReveal()
    reveal.update('这是一段还没有展示完的正文。')
    reveal.advance(100)
    const prefix = reveal.text
    const final = '这是一段还没有展示完的正文。后续内容也已经保存。'
    reveal.update(final)
    expect(reveal.text).toBe(prefix)
    reveal.update(final)
    expect(reveal.text).toBe(prefix)
    reveal.advance(1000)
    expect(reveal.text).toBe(final)
  })

  it('never splits combining characters, emoji families, or flags', () => {
    const reveal = createAgentTextReveal()
    reveal.update('e\u0301👨‍👩‍👧‍👦🇨🇳中文')
    reveal.advance(17)
    expect(reveal.text).toBe('e\u0301')
    reveal.advance(17)
    expect(reveal.text).toBe('e\u0301👨‍👩‍👧‍👦')
    reveal.advance(17)
    expect(reveal.text).toBe('e\u0301👨‍👩‍👧‍👦🇨🇳')
  })

  it('flushes on stop/reduced motion and accepts authoritative corrections without replay', () => {
    const reveal = createAgentTextReveal()
    reveal.update('已经收到但尚未全部显示的正文')
    reveal.advance(20)
    reveal.update('已经收到但尚未全部显示的正文', true)
    expect(reveal.pending).toBe(false)
    expect(reveal.text).toBe('已经收到但尚未全部显示的正文')
    reveal.update('最终校正后的正文')
    expect(reveal.text).toBe('最终校正后的正文')
  })
})
