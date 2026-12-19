'use client'

import { createContext, type ReactNode, useContext, useMemo, useState } from 'react'
import { Block, type StreamdownProps } from 'streamdown'

const INK_DURATION_MS = 380
const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' })

/** Owned by the current turn, including the live → saved message handoff. */
export function createAgentInkSession() {
  const arrivals = new Map<string, number>()
  return {
    arrival(key: string, now: number) {
      const first = arrivals.get(key) ?? now
      arrivals.set(key, first)
      return first
    },
  }
}

export const AgentInkContext = createContext<ReturnType<typeof createAgentInkSession> | undefined>(
  undefined,
)

// Only the HAST fields this presentation transform touches; no Markdown source rewriting.
type InkNode = {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: InkNode[]
}

// Streamdown caches processors by plugin name/options, so keep the block in the tuple.
function rehypeAgentInk({ block }: { block: number }) {
  return (tree: InkNode) => {
    let position = 0
    function visit(node: InkNode, literal = false) {
      if (!node.children) return
      // Count code text, but leave it literal and immediately legible.
      const skip = literal || node.tagName === 'pre' || node.tagName === 'code'
      node.children = node.children.flatMap((child) => {
        if (child.type !== 'text' || child.value === undefined) {
          visit(child, skip)
          return [child]
        }
        const start = position
        position += child.value.length
        if (skip || !child.value.trim()) return [child]
        // Visible text offsets survive Markdown adding emphasis/link wrappers.
        return Array.from(segmenter.segment(child.value), ({ segment, index: offset }) => ({
          type: 'element',
          tagName: 'span',
          properties: { 'data-agent-ink': `${block}:${start + offset}:${segment}` },
          children: [{ type: 'text', value: segment }],
        }))
      })
    }
    visit(tree)
  }
}

/** Stable block indices keep completed paragraphs from restarting as text grows. */
export function AgentInkBlock(props: React.ComponentProps<typeof Block>) {
  const session = useContext(AgentInkContext)
  const plugins = useMemo<StreamdownProps['rehypePlugins']>(
    () =>
      session
        ? [...(props.rehypePlugins ?? []), [rehypeAgentInk, { block: props.index }]]
        : props.rehypePlugins,
    [session, props.index, props.rehypePlugins],
  )
  return <Block {...props} rehypePlugins={plugins} />
}

export function AgentInkText({ id, children }: { id: string; children: ReactNode }) {
  const session = useContext(AgentInkContext)
  // Freeze the delay on mount: changing it on every token would fast-forward the animation.
  const [timing] = useState(() => {
    if (!session) return undefined
    const now = Date.now()
    const elapsed = now - session.arrival(id, now)
    return elapsed < INK_DURATION_MS ? { delay: -elapsed } : undefined
  })
  return (
    <span
      data-slot={timing ? 'agent-ink' : undefined}
      style={
        timing
          ? { animationDuration: `${INK_DURATION_MS}ms`, animationDelay: `${timing.delay}ms` }
          : undefined
      }
    >
      {children}
    </span>
  )
}
