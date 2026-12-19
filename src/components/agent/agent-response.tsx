'use client'

import { cjk } from '@streamdown/cjk'
import { type Components, Streamdown, type StreamdownProps } from 'streamdown'
import {
  AgentInkBlock,
  AgentInkContext,
  AgentInkText,
  type createAgentInkSession,
} from '@/components/agent/agent-ink-reveal'
import { cn } from '@/lib/utils'

const markdownPlugins = { cjk }
const markdownRehypePlugins: StreamdownProps['rehypePlugins'] = []
const markdownRehypeOptions = { allowDangerousHtml: false }
const markdownLinkSafety = { enabled: false }
const disallowedMarkdownElements = ['img']

function markdownUrl(url: string) {
  const value = url.trim()
  const hasControlCharacter = [...value].some((character) => {
    const code = character.charCodeAt(0)
    return code < 32 || code === 127
  })
  if (!value || hasControlCharacter || value.startsWith('//')) return undefined
  const protocol = /^([a-z][a-z0-9+.-]*):/iu.exec(value)?.[1]?.toLowerCase()
  if (protocol && !['http', 'https', 'mailto'].includes(protocol)) return undefined
  return value
}

const markdownComponents: Components = {
  span: ({ node, children }) => {
    const id = String(node?.properties['data-agent-ink'] ?? '')
    return (
      <AgentInkText key={id} id={id}>
        {children}
      </AgentInkText>
    )
  },
  h1: ({ children }) => <h2 className="mt-6 mb-2 text-xl font-semibold leading-8">{children}</h2>,
  h2: ({ children }) => <h3 className="mt-5 mb-2 text-lg font-semibold leading-7">{children}</h3>,
  h3: ({ children }) => <h4 className="mt-4 mb-2 text-base font-semibold">{children}</h4>,
  h4: ({ children }) => <h5 className="mt-4 mb-2 text-base font-semibold">{children}</h5>,
  h5: ({ children }) => <h6 className="mt-4 mb-2 text-base font-semibold">{children}</h6>,
  h6: ({ children }) => <h6 className="mt-4 mb-2 text-base font-semibold">{children}</h6>,
  p: ({ children }) => <p className="whitespace-pre-line">{children}</p>,
  strong: ({ children }) => <strong className="font-bold">{children}</strong>,
  ul: ({ children }) => <ul className="list-disc space-y-1 pl-6">{children}</ul>,
  ol: ({ children, start }) => (
    <ol start={start} className="list-decimal space-y-1 pl-6">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="pl-1 [&>ol]:mt-2 [&>p+p]:mt-2 [&>ul]:mt-2">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="border-l border-border pl-4 text-muted-foreground">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-5 border-border" />,
  a: ({ children, href, title, id }) => {
    if (!href || href === 'streamdown:incomplete-link') return <span>{children}</span>
    const external = /^https?:\/\//iu.test(href)
    return (
      <a
        id={id}
        href={href}
        title={title}
        target={external ? '_blank' : undefined}
        rel={external ? 'noopener noreferrer' : undefined}
        className="text-accent-strong underline underline-offset-4"
      >
        {children}
      </a>
    )
  },
  code: ({ children, className }) => (
    <code className={cn('rounded bg-muted px-1.5 py-0.5 font-mono text-sm', className)}>
      {children}
    </code>
  ),
  pre: ({ children }) => (
    <pre className="max-w-full overflow-x-auto rounded-lg bg-muted p-4 font-mono text-sm leading-6 whitespace-pre [&_code]:rounded-none [&_code]:bg-transparent [&_code]:p-0">
      {children}
    </pre>
  ),
  table: ({ children }) => (
    <section
      className="max-w-full overflow-x-auto rounded-lg border border-border outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      aria-label="回复中的表格"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: The scrollable table region must support keyboard scrolling.
      tabIndex={0}
    >
      <table className="w-full min-w-max border-collapse text-left text-base">{children}</table>
    </section>
  ),
  thead: ({ children }) => <thead className="bg-muted text-sm">{children}</thead>,
  th: ({ children, style }) => (
    <th scope="col" style={style} className="border-b border-border px-4 py-2 font-medium">
      {children}
    </th>
  ),
  td: ({ children, style }) => (
    <td style={style} className="max-w-80 border-b border-border px-4 py-2 wrap-anywhere">
      {children}
    </td>
  ),
  input: ({ checked }) => (
    <input
      type="checkbox"
      checked={checked}
      disabled
      aria-label={checked ? '已完成' : '未完成'}
      className="mr-2 size-4 align-middle accent-accent"
    />
  ),
}

/** Selectively adapted from AICSS TextResponse; see THIRD_PARTY_NOTICES.md. */
export function AgentResponse({
  children,
  format = 'markdown',
  interrupted = false,
  streaming = false,
  ink,
  className,
}: {
  children?: string
  format?: 'text' | 'markdown'
  interrupted?: boolean
  streaming?: boolean
  ink?: ReturnType<typeof createAgentInkSession>
  className?: string
}) {
  // Presentation is opt-in from the turn: transport can still be busy after stop/bypass.
  const inkSession = interrupted ? undefined : ink
  return (
    <div
      data-slot="agent-response"
      data-interrupted={interrupted || undefined}
      className={cn(
        'min-w-0 max-w-[72ch] text-base leading-7 text-foreground wrap-anywhere',
        format === 'text' && 'whitespace-pre-wrap',
        className,
      )}
    >
      {format === 'markdown' ? (
        <AgentInkContext.Provider value={inkSession}>
          <Streamdown
            mode={inkSession || streaming || interrupted ? 'streaming' : 'static'}
            isAnimating={streaming}
            parseIncompleteMarkdown={streaming || interrupted}
            plugins={markdownPlugins}
            components={markdownComponents}
            BlockComponent={AgentInkBlock}
            rehypePlugins={markdownRehypePlugins}
            remarkRehypeOptions={markdownRehypeOptions}
            urlTransform={markdownUrl}
            skipHtml
            disallowedElements={disallowedMarkdownElements}
            controls={false}
            linkSafety={markdownLinkSafety}
            className="space-y-3"
          >
            {children ?? ''}
          </Streamdown>
        </AgentInkContext.Provider>
      ) : (
        children
      )}
      {streaming && format === 'text' ? (
        <span
          aria-hidden="true"
          className="ml-0.5 inline-block h-[1em] w-0.5 animate-pulse bg-current align-middle motion-reduce:animate-none"
        />
      ) : null}
      {interrupted ? (
        <span className="mt-2 block text-sm text-muted-foreground">
          响应已中断，可继续发送消息恢复。
        </span>
      ) : null}
    </div>
  )
}
