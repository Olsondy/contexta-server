'use client'

import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  type ContentScope,
  contentScopeLabel,
  uniqueContentScopes,
} from '@/modules/content/content-scope-presentation'

function ScopeLines({ scope }: { scope: ContentScope }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span className="wrap-anywhere text-foreground">{scope.purposeName}</span>
      {scope.themeName ? (
        <span className="wrap-anywhere text-xs text-muted-foreground">{scope.themeName}</span>
      ) : null}
    </span>
  )
}

/**
 * The "用途 · 主题" cell of the task center. One pair shows its purpose over its theme; several
 * show only their count, which opens the full list. A row's fold or drawer lists only some
 * words, so it cannot stand in for this list. Word pronunciation belongs to no purpose, so its
 * empty scope is left out.
 */
export function ContentScopeCell({ scopes }: { scopes: readonly ContentScope[] }) {
  const unique = uniqueContentScopes(scopes.filter((scope) => scope.purposeName))
  const [first] = unique
  if (!first) return <span className="text-muted-foreground">—</span>
  if (unique.length === 1) return <ScopeLines scope={first} />
  return (
    <Popover>
      <PopoverTrigger
        render={<Button variant="ghost" size="xs" className="-ml-2 tabular-nums" />}
        aria-label={`查看 ${unique.length} 个用途主题：${unique.map(contentScopeLabel).join('，')}`}
      >
        {unique.length} 个用途主题
        <ChevronDown
          aria-hidden="true"
          data-icon="inline-end"
          className="text-muted-foreground transition-transform duration-150 ease-(--ease-out) in-aria-expanded:rotate-180 motion-reduce:transition-none"
        />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-fit max-w-[min(28rem,calc(100vw-2rem))]">
        <ul className="flex flex-col gap-2">
          {unique.map((scope) => (
            <li key={contentScopeLabel(scope)}>
              <ScopeLines scope={scope} />
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}
