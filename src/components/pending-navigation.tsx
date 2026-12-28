'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  type ComponentProps,
  createContext,
  type MouseEvent,
  type ReactNode,
  type TransitionStartFunction,
  useContext,
  useOptimistic,
  useTransition,
} from 'react'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

/*
 * Search-param navigations re-render the same page, so Next keeps the old UI on screen and no
 * loading.tsx appears. These helpers give such navigations immediate feedback: the chosen tab
 * switches at once and the affected panel shows a skeleton or dims until the server responds.
 */

type NavigationScope = { pending: boolean; startNavigation: TransitionStartFunction }

const NavigationScopeContext = createContext<NavigationScope | null>(null)

/** Shares one pending state between controls that refresh the same panel, such as selectors and tabs. */
export function PendingNavigationScope({ children }: { children: ReactNode }) {
  const [pending, startNavigation] = useTransition()
  return (
    <NavigationScopeContext.Provider value={{ pending, startNavigation }}>
      {children}
    </NavigationScopeContext.Provider>
  )
}

type NavigateOptions = {
  replace?: boolean
  /** Optimistic updates to apply together with the navigation. */
  onStart?: () => void
}

/** Router navigation inside a transition, reporting progress through the nearest scope. */
export function usePendingNavigation() {
  const router = useRouter()
  const scope = useContext(NavigationScopeContext)
  const [localPending, startLocal] = useTransition()
  const pending = scope ? scope.pending : localPending
  const startNavigation = scope ? scope.startNavigation : startLocal
  function navigate(href: string, options: NavigateOptions = {}) {
    startNavigation(() => {
      options.onStart?.()
      if (options.replace) router.replace(href, { scroll: false })
      else router.push(href, { scroll: false })
    })
  }
  return { pending, navigate }
}

export function isPlainClick(event: MouseEvent<HTMLAnchorElement>) {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
}

/**
 * URL-backed tabs. `tab` is the tab to show (the target while switching); `switching` is true
 * until the server has rendered it. Links keep their href so modified clicks still open new tabs.
 */
export function usePendingTabs<T extends string>(current: T) {
  const [tab, setTab] = useOptimistic(current)
  const [switching, setSwitching] = useOptimistic(false)
  const { pending, navigate } = usePendingNavigation()
  function select(next: T, href: string, options: { replace?: boolean } = {}) {
    if (next === tab) return
    navigate(href, {
      ...options,
      onStart: () => {
        setTab(next)
        setSwitching(true)
      },
    })
  }
  function linkClick(next: T, href: string) {
    return (event: MouseEvent<HTMLAnchorElement>) => {
      if (!isPlainClick(event)) return
      event.preventDefault()
      select(next, href)
    }
  }
  return { tab, switching, pending, select, linkClick, navigate }
}

const runNow = (action: () => void) => action()

/** Starts a navigation inside the nearest scope, or directly when there is none. */
export function useScopedNavigationStart(): (action: () => void) => void {
  return useContext(NavigationScopeContext)?.startNavigation ?? runNow
}

type PendingLinkProps = ComponentProps<typeof Link> & { href: string }

function ScopedLink({
  startNavigation,
  onClick,
  ...props
}: PendingLinkProps & { startNavigation: TransitionStartFunction }) {
  const router = useRouter()
  return (
    <Link
      {...props}
      onClick={(event) => {
        onClick?.(event)
        if (event.defaultPrevented || !isPlainClick(event)) return
        event.preventDefault()
        startNavigation(() => router.push(props.href, { scroll: props.scroll ?? true }))
      }}
    />
  )
}

/** A link that reports its loading time to the nearest scope; without one it is a plain link. */
export function PendingLink(props: PendingLinkProps) {
  const scope = useContext(NavigationScopeContext)
  return scope ? (
    <ScopedLink {...props} startNavigation={scope.startNavigation} />
  ) : (
    <Link {...props} />
  )
}

/** Dims results and runs a line along their top edge while the nearest scope is loading new ones. */
export function PendingRegion({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  const pending = useContext(NavigationScopeContext)?.pending ?? false
  return (
    <div className="relative min-w-0" aria-busy={pending || undefined}>
      {pending ? (
        <span
          data-slot="pending-bar"
          aria-hidden="true"
          className="absolute inset-x-0 -top-2 z-10 h-0.5 overflow-hidden rounded-full bg-accent-muted"
        />
      ) : null}
      <div
        className={cn(
          'transition-opacity duration-(--duration-normal)',
          pending && 'pointer-events-none opacity-50',
          className,
        )}
      >
        {children}
      </div>
    </div>
  )
}

/** Dims a panel whose content is being replaced by a navigation. */
export function pendingPanelProps(pending: boolean, className?: string) {
  return {
    'aria-busy': pending || undefined,
    className: cn('transition-opacity', pending && 'pointer-events-none opacity-60', className),
  }
}

/** Placeholder for a tab panel whose content has not arrived yet. */
export function PendingPanelSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div role="status" aria-label="正在加载" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Skeleton className="h-8 w-52" />
        <Skeleton className="h-8 w-56" />
      </div>
      <div className="flex flex-col gap-3 rounded-lg border p-4">
        {Array.from({ length: rows }, (_, index) => `row-${index}`).map((key) => (
          <Skeleton key={key} className="h-6 w-full" />
        ))}
      </div>
    </div>
  )
}
